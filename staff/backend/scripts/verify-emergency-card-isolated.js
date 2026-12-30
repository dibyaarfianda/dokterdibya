// Kartu Darurat - explicit opt-in check on real MariaDB (run on the VPS as root):
//   node scripts/verify-emergency-card-isolated.js
// Copies table STRUCTURES only (CREATE TABLE ... LIKE dibyaklinik.*) into a unique emergency_card_qa_*
// database, runs both emergency card migrations twice inside it, writes synthetic patients
// there, calls the real card and link services, then drops that database (also on failure).
// Never reads or writes data in dibyaklinik.
// NOT RUN at build time (no MySQL there). The insert column lists for billing items and intake
// submissions were written from the code that uses those tables, not from the real schema: if an
// insert fails on a missing NOT NULL column, fix the insert here, not the service.
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const req = Module.createRequire(root + '/package.json');
const mysql = req('mysql2/promise');

const PREFIX = 'emergency_card_qa_';
const qaName = PREFIX + Date.now();
const safeName = () => /^emergency_card_qa_\d+$/.test(qaName);
if (!safeName()) {
    console.error('FAIL safety: unsafe QA database name ' + qaName);
    process.exit(1);
}
const socket = '/run/mysqld/mysqld.sock';
const TABLES = ['patients', 'pregnancies', 'sunday_clinic_records', 'medical_records', 'surgery_schedules', 'surgery_operation_types', 'sunday_appointments',
    'sunday_clinic_billings', 'sunday_clinic_billing_items', 'patient_intake_submissions', 'patient_identities'];

process.env.NODE_ENV = 'test';
const { createEmergencyCard } = require('../services/EmergencyCard');
const { createEmergencyCardLinks } = require('../services/EmergencyCardLinks');

let failed = 0;
let passed = 0;
function check(name, ok, detail = '') {
    if (ok) { passed += 1; console.log('ok   ' + name); }
    else { failed += 1; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

const two = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
function daysAgo(days) {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return ymd(d);
}

async function main() {
    let admin = null;
    let pool = null;
    let created = false;
    try {
        admin = await mysql.createConnection({ user: 'root', socketPath: socket, multipleStatements: true });
        await admin.query('CREATE DATABASE `' + qaName + '`');
        created = true;
        for (const table of TABLES) {
            await admin.query(`CREATE TABLE \`${qaName}\`.\`${table}\` LIKE dibyaklinik.\`${table}\``);
        }
        pool = mysql.createPool({ user: 'root', socketPath: socket, database: qaName, timezone: '+07:00', connectionLimit: 5 });
        const [[current]] = await pool.query('SELECT DATABASE() AS name');
        if (current.name !== qaName) throw new Error('not the scratch database');

        const migration = ['20261218_emergency_card_links.sql', '20261229_emergency_card_timelines.sql']
            .map((file) => fs.readFileSync(path.join(root, 'migrations', file), 'utf8')).join('\n');
        const migrate = await mysql.createConnection({ user: 'root', socketPath: socket, database: qaName, multipleStatements: true });
        try {
            await migrate.query(migration);
            await migrate.query(migration);
            check('1 migration runs twice', true);
        } finally {
            await migrate.end();
        }

        // Synthetic data ------------------------------------------------------------------------
        let sequence = 9000;
        const visit = async (patientId, mrId, category, date, location, status = 'finalized') => {
            sequence += 1;
            await pool.query(
                `INSERT INTO sunday_clinic_records (mr_id, mr_category, mr_sequence, patient_id, appointment_id, folder_path, status, visit_location, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [mrId, category, sequence, patientId, sequence, 'qa/' + mrId, status, location, date + ' 10:00:00']);
        };
        const record = (patientId, mrId, type, data, version = 1) => pool.query(
            'INSERT INTO medical_records (patient_id, mr_id, doctor_id, doctor_name, record_type, record_data, version) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [patientId, mrId, null, 'dr. QA', type, JSON.stringify(data), version]);

        const PREGNANT = 'QAEC1';
        const GYN = 'QAEC2';
        const HOSPITAL_ONLY = 'QAEC3';
        await pool.query('INSERT INTO patients (id, full_name, birth_date) VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?)',
            [PREGNANT, 'QA Hamil', '1996-03-14', GYN, 'QA Gyn', '1994-09-02', HOSPITAL_ONLY, 'QA Rumah Sakit', '1990-01-01']);

        // Pregnant, 30 weeks today; one earlier caesarean pregnancy.
        const hpht = daysAgo(210);
        await pool.query(
            `INSERT INTO pregnancies (patient_id, sequence, source, hpht, status, outcome, ended_on, delivery_method, created_by, updated_by)
             VALUES (?, 1, 'external', ?, 'ended', 'lahir_hidup', ?, 'SC (Caesar)', 'qa', 'qa')`,
            [PREGNANT, daysAgo(1100), daysAgo(830)]);
        await pool.query(
            `INSERT INTO pregnancies (patient_id, sequence, source, hpht, status, created_by, updated_by)
             VALUES (?, 2, 'clinic', ?, 'ongoing', 'qa', 'qa')`, [PREGNANT, hpht]);
        await visit(PREGNANT, 'QADRD1', 'obstetri', daysAgo(6), 'klinik_private');
        // medical_records has UNIQUE (mr_id, record_type): one anamnesa row per visit.
        await record(PREGNANT, 'QADRD1', 'anamnesa', { alergi_obat: 'Amoksisilin, ruam kulit', golongan_darah: 'O', hpht, detail_riwayat_penyakit: 'Asma' }, 2);
        await record(PREGNANT, 'QADRD1', 'physical_exam', { tekanan_darah: '118/76', berat_badan: '64' });
        // A hospital visit and a draft visit, both newer: neither may reach the card.
        await visit(PREGNANT, 'QADRD2', 'obstetri', daysAgo(2), 'rsia_melinda');
        await record(PREGNANT, 'QADRD2', 'anamnesa', { alergi_obat: 'DATA RUMAH SAKIT' });
        await record(PREGNANT, 'QADRD2', 'physical_exam', { tekanan_darah: '199/99', berat_badan: '99' });
        await visit(PREGNANT, 'QADRD3', 'obstetri', daysAgo(1), 'klinik_private', 'draft');
        await record(PREGNANT, 'QADRD3', 'anamnesa', { alergi_obat: 'DATA DRAFT' });

        // Gyn patient: allergy field holds '-', a past confirmed operation, an old blood pressure.
        await visit(GYN, 'QADRD4', 'gyn_special', daysAgo(250), 'klinik_private');
        await record(GYN, 'QADRD4', 'anamnesa', { alergi_obat: '-' });
        await record(GYN, 'QADRD4', 'physical_exam', { tekanan_darah: '110/70' });
        // operation_type_id is NOT NULL: one synthetic type row serves every schedule row here.
        const [type] = await pool.query("INSERT INTO surgery_operation_types (code, name, name_id) VALUES ('QA', 'QA operation', 'Operasi QA')");
        const schedule = (name, date, status) => pool.query(
            `INSERT INTO surgery_schedules (patient_name, patient_id, mr_id, diagnosis, operation_type_id, operation_type_other, location, surgery_date, status, created_by)
             VALUES ('QA Gyn', ?, 'QADRD4', 'kista', ?, ?, 'rsia_melinda', ?, ?, 'qa')`,
            [GYN, type.insertId, name, date, status]);
        await schedule('Miomektomi', daysAgo(400), 'completed');
        await schedule('Laparoskopi kistektomi', daysAgo(120), 'confirmed');
        await schedule('Operasi yang belum terjadi', daysAgo(-20), 'confirmed');
        await schedule('Operasi yang dibatalkan', daysAgo(60), 'cancelled');

        // Medicines prescribed through billing, and the blood group the patient wrote on the intake form.
        const [bill] = await pool.query(
            `INSERT INTO sunday_clinic_billings (mr_id, patient_id, subtotal, total, status, billing_data, created_at, updated_at)
             VALUES ('QADRD4', ?, 0, 0, 'draft', '{}', NOW(), NOW())`, [GYN]);
        await pool.query(
            `INSERT INTO sunday_clinic_billing_items (billing_id, item_type, item_code, item_name, quantity, price, total, item_data)
             VALUES (?, 'obat', 'QA', 'Letrozole 2,5 mg', 5, 0, 0, ?)`, [bill.insertId, JSON.stringify({ caraPakai: '1x1' })]);
        await pool.query(
            `INSERT INTO patient_intake_submissions (submission_id, quick_id, patient_id, full_name, phone, status, payload)
             VALUES ('qa-ec-1', 'QAEC', ?, 'QA Gyn', '0800000000', 'verified', ?)`,
            [GYN, JSON.stringify({ blood_type: 'O', rhesus: 'positive' })]);

        await visit(HOSPITAL_ONLY, 'QADRD5', 'obstetri', daysAgo(3), 'rsud_gambiran');
        await record(HOSPITAL_ONLY, 'QADRD5', 'anamnesa', { alergi_obat: 'DATA RUMAH SAKIT' });

        // Card content --------------------------------------------------------------------------
        const env = { EMERGENCY_CARD_LIVE: 'true' };
        const cards = createEmergencyCard({ db: pool, env, reviewAccounts: { isActiveReviewPatient: async () => false } });
        const all = (card) => JSON.stringify(card);
        const lineOf = (card, key) => [...card.warnings, ...card.fields].find((l) => l.key === key);

        const pregnantCard = await cards.getCard(PREGNANT);
        check('2a pregnant: headline is the gestational age today', /^30 minggu/.test(String(pregnantCard.headline.big)), all(pregnantCard.headline));
        check('2b pregnant: allergy from the Klinik Privat anamnesa', lineOf(pregnantCard, 'drug_allergy').value === 'Amoksisilin, ruam kulit');
        check('2c pregnant: earlier caesarean is in the operations line', /SC/.test(lineOf(pregnantCard, 'operations').value), lineOf(pregnantCard, 'operations').value);
        check('2d pregnant: blood pressure and weight of the private visit', /118\/76/.test(lineOf(pregnantCard, 'blood_pressure').value) && /64/.test(lineOf(pregnantCard, 'weight').value));
        check('2e pregnant: disease history from the anamnesa', !!lineOf(pregnantCard, 'history') && /Asma/.test(lineOf(pregnantCard, 'history').value));
        check('2f hospital and draft visits are ignored', !/DATA RUMAH SAKIT|DATA DRAFT|199\/99/.test(all(pregnantCard)));
        check('2g footer is the private visit date', pregnantCard.footer && pregnantCard.footer.visit_date === daysAgo(6), all(pregnantCard.footer));

        const gynCard = await cards.getCard(GYN);
        const allergy = lineOf(gynCard, 'drug_allergy');
        check('3a gyn: "-" is "Belum tercatat", never "Tidak ada"', allergy.empty && allergy.value === 'Belum tercatat' && /Tanyakan/.test(allergy.source || ''), all(allergy));
        const operations = lineOf(gynCard, 'operations');
        check('3b gyn: a completed operation is listed', /Miomektomi, /.test(operations.value) && !/Miomektomi[^;]*belum ditandai/.test(operations.value), all(operations));
        check('3b2 gyn: a past confirmed operation carries the doubt mark', /Laparoskopi kistektomi[^;]*\(belum ditandai selesai\)/.test(operations.value) && /Menurut jadwal operasi/.test(operations.source || ''), all(operations));
        check('3c gyn: future and cancelled operations are not listed', !/belum terjadi|dibatalkan/.test(all(gynCard)));
        check('3g gyn: medicines prescribed through billing are listed', !!lineOf(gynCard, 'medicines') && /Letrozole 2,5 mg \(1x1\)/.test(lineOf(gynCard, 'medicines').value), all(lineOf(gynCard, 'medicines')));
        check('3h gyn: blood group from the intake form, named as told by the patient', /^O, rhesus positif$/.test(lineOf(gynCard, 'blood_group').value) && /Menurut pasien/.test(lineOf(gynCard, 'blood_group').source || ''), all(lineOf(gynCard, 'blood_group')));
        check('3d gyn: blood pressure older than 6 months is marked old', lineOf(gynCard, 'blood_pressure').old === true);
        check('3e gyn: allergy and operations are never marked old', allergy.old === false && operations.old === false);
        check('3f gyn: not pregnant', /^Tidak ada kehamilan berjalan yang tercatat di klinik/.test(gynCard.headline.state));

        const hospitalCard = await cards.getCard(HOSPITAL_ONLY);
        check('4a hospital-only patient: card exists, nothing from the hospital visit', hospitalCard && !/DATA RUMAH SAKIT/.test(all(hospitalCard)) && hospitalCard.footer === null);
        check('4b unknown patient: no card', (await cards.getCard('QA-TIDAK-ADA')) === null);
        check('4c gate off: not available', createEmergencyCard({ db: pool, env: {} }).availability(PREGNANT).available === false);
        const pilot = createEmergencyCard({ db: pool, env: { EMERGENCY_CARD_LIVE: 'true', EMERGENCY_CARD_PATIENTS: PREGNANT } });
        check('4d pilot list: only listed patients', pilot.availability(PREGNANT).available === true && pilot.availability(GYN).available === false);

        // Chronology: real table, invented AI answers (nothing leaves this machine) ----------------
        const { createEmergencyTimeline } = require('../services/EmergencyTimeline');
        const openEnv = { EMERGENCY_CARD_LIVE: 'true', EMERGENCY_TIMELINE_LIVE: 'true', EMERGENCY_TIMELINE_AI_LIVE: 'true' };
        const asked = [];
        const CHOICE = { kunjungan: [{ id: 'K1', pilih: ['K1.1'] }], kondisi: ['K1.1'] };
        let answer = CHOICE;
        let aiClock = new Date();
        const ai = { isEnabled: () => true, model: () => 'qa', summarize: async (input) => { asked.push(input); if (!answer) throw new Error('qa down'); return answer; } };
        const quiet = { info() {}, warn() {}, error() {} };
        const withTimeline = (env) => createEmergencyCard({ db: pool, env, reviewAccounts: { isActiveReviewPatient: async () => false },
            timeline: createEmergencyTimeline({ db: pool, env, ai, logger: quiet, now: () => aiClock }) });
        const timed = withTimeline(openEnv);
        check('6a gate off: no chronology, nothing asked', pregnantCard.timeline === undefined && asked.length === 0);
        check('6b first run makes and stores a summary', (await timed.refreshTimeline(PREGNANT)) === 'ready');
        const shown = (await timed.getCard(PREGNANT)).timeline;
        check('6c the card shows it, private finalized visit only', shown && shown.visits.length === 1 && shown.visits[0].date === daysAgo(6)
            && /asma/i.test(String(shown.visits[0].text)), all(shown));
        check('6d the AI got no name, number, hospital or draft text', asked.length > 0 && !/QA Hamil|QAEC1|QADRD|DATA RUMAH SAKIT|DATA DRAFT|1996/.test(asked.join(' ')));
        const askedBefore = asked.length;
        check('6e same facts: no second call', (await timed.refreshTimeline(PREGNANT)) === 'taken' && asked.length === askedBefore);
        await pool.query("UPDATE medical_records SET record_data = ? WHERE mr_id = 'QADRD1' AND record_type = 'physical_exam'",
            [JSON.stringify({ tekanan_darah: '150/95', berat_badan: '64' })]);
        answer = null;
        check('6f changed facts and a failing AI: failed, old text gone, the card still shown',
            (await timed.refreshTimeline(PREGNANT)) === 'failed' && (await timed.getCard(PREGNANT)).timeline.ai === false);
        check('6g no retry within 30 minutes', (await timed.refreshTimeline(PREGNANT)) === 'taken');
        answer = CHOICE;
        aiClock = new Date(aiClock.getTime() + 31 * 60000);
        const both = await Promise.all([timed.refreshTimeline(PREGNANT), timed.refreshTimeline(PREGNANT)]);
        check('6h after 30 minutes one of two workers makes it', both.sort().join() === 'ready,taken', both.join());
        const refused = withTimeline({ ...openEnv, EMERGENCY_TIMELINE_AI_OPT_OUT: PREGNANT });
        check('6i a patient who refuses the AI: nothing sent, no AI text shown', (await refused.refreshTimeline(PREGNANT)) === 'off'
            && (await refused.getCard(PREGNANT)).timeline.ai === false);
        const gynTimeline = (await timed.getCard(GYN)).timeline;
        check('6j medicines from billing are in the chronology facts', gynTimeline && gynTimeline.visits.length === 1 && /Letrozole/.test(JSON.stringify(gynTimeline)), all(gynTimeline));
        await new Promise((resolve) => setTimeout(resolve, 500));

        // The script that fills old patients and writes the doctor's review report.
        const { build, parseArgs } = require('./build-emergency-timelines');
        const folder = fs.mkdtempSync(path.join(require('os').tmpdir(), 'emergency-review-'));
        try {
            const out = path.join(folder, 'tinjauan.html');
            const lines = [];
            const print = (line) => lines.push(line);
            const before = asked.length;
            await build({ db: pool, args: parseArgs([]), baseEnv: {}, ai, print });
            check('7a script without --send: counts only', asked.length === before && lines[0] === 'Patients: 2, visits: 2', lines.join(' | '));
            await pool.query('DELETE FROM emergency_card_timelines');
            await build({ db: pool, args: parseArgs(['--send', '--review', '5', '--out', out]), baseEnv: { EMERGENCY_TIMELINE_AI_OPT_OUT: GYN }, ai, print });
            const html = fs.readFileSync(out, 'utf8');
            check('7b review report: record beside card, no names or numbers, the patient who refused is not in it',
                /Asma/.test(html) && /Kunjungan terakhir/.test(html) && !/QA Hamil|QAEC|QADRD|Pasien 2/.test(html), html.slice(-600));
            check('7c report and key are readable by the owner only', [out, `${out}.kunci.txt`].every((file) => (fs.statSync(file).mode & 0o777) === 0o600));
            const second = path.join(folder, 'kedua.html');
            fs.writeFileSync(path.join(folder, 'dua.txt'), `Pasien 1: ${PREGNANT}\nPasien 2: ${GYN}\n`);
            await pool.query('DELETE FROM emergency_card_timelines');
            await build({ db: pool, args: parseArgs(['--send', '--again', path.join(folder, 'dua.txt'), '--out', second]), baseEnv: { EMERGENCY_TIMELINE_AI_OPT_OUT: GYN }, ai, print });
            check('7d a second review takes the patients of the key file, never one who refused',
                fs.readFileSync(`${second}.kunci.txt`, 'utf8') === `Pasien 1: ${PREGNANT}\n`);
        } finally {
            fs.rmSync(folder, { recursive: true, force: true });
        }

        // Links ---------------------------------------------------------------------------------
        let clock = new Date();
        const links = createEmergencyCardLinks({ db: pool, now: () => clock });
        const first = await links.create(PREGNANT);
        const [stored] = await pool.query('SELECT * FROM emergency_card_links WHERE patient_id = ?', [PREGNANT]);
        check('5a only the hash is stored', stored.length === 1 && /^[0-9a-f]{64}$/.test(stored[0].token_hash)
            && !JSON.stringify(stored).includes(first.token));
        check('5b link is valid for 6 hours', Math.round((new Date(first.expires_at) - clock) / 3600000) === 6);
        const opened = await links.open(first.token);
        check('5c open returns the patient and counts', opened && opened.patient_id === PREGNANT && (await links.current(PREGNANT)).open_count === 1);
        check('5d a wrong code opens nothing', (await links.open('x'.repeat(43))) === null && (await links.open('')) === null);

        const second = await links.create(PREGNANT);
        check('5e a second link ends the first', (await links.open(first.token)) === null && (await links.open(second.token)) !== null);
        const other = await links.create(GYN);
        check('5f links of two patients do not touch each other', (await links.open(second.token)).patient_id === PREGNANT
            && (await links.open(other.token)).patient_id === GYN);

        clock = new Date(clock.getTime() + 6 * 3600 * 1000 + 1000);
        check('5g an expired link opens nothing', (await links.open(second.token)) === null && (await links.current(PREGNANT)) === null);
        clock = new Date();
        const third = await links.create(PREGNANT);
        await links.revoke(PREGNANT);
        check('5h a revoked link opens nothing', (await links.open(third.token)) === null && (await links.current(PREGNANT)) === null);
    } catch (error) {
        failed += 1;
        console.log('FAIL unexpected error :: ' + (error && error.message || error));
    } finally {
        try { if (pool) await pool.end(); } catch (_e) { /* dropping anyway */ }
        try {
            if (created && safeName()) {
                await admin.query('DROP DATABASE IF EXISTS `' + qaName + '`');
                console.log('Isolated QA database removed: ' + qaName);
            }
        } catch (error) {
            failed += 1;
            console.log('FAIL cleanup :: ' + (error && error.message || error));
        }
        try { if (admin) await admin.end(); } catch (_e) { /* exiting */ }
    }
    return failed;
}

main().then((count) => {
    console.log(count ? `${count} check(s) FAILED, ${passed} passed` : `All ${passed} checks passed`);
    process.exit(count ? 1 : 0);
});
