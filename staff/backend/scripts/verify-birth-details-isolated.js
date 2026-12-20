// Wajib Lapor Persalinan (patient completes birth details of ended pregnancies + daily push) - check on real
// MariaDB (run on the VPS as root):
//   node scripts/verify-birth-details-isolated.js
// Copies table STRUCTURES only (CREATE TABLE ... LIKE dibyaklinik.*) into a unique birth_details_qa_* database,
// runs migrations/20261220_pregnancy_birth_details_report.sql there TWICE (must be idempotent), writes synthetic
// patients and pregnancies, calls the real PatientPregnancyReportService (status / submit kind 'complete' /
// reopen) and PregnancyReportPushJob, then drops that database (also on failure). Never reads or writes data in
// dibyaklinik. Only db.js, realtime-sync.js and pushNotificationService.js are replaced (db.js by the scratch
// pool); the push sender is a stub that records calls and never sends.
// birth_congratulations and pregnancy_outcomes are deliberately NOT copied: if the code touched them, the
// query would fail with "table doesn't exist" and the check would fail.
// The migration uses DELIMITER (mysql CLI syntax); it is split here into statements and sent one by one.
// NOT RUN at build time (no MySQL there).
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const req = Module.createRequire(root + '/package.json');
const mysql = req('mysql2/promise');

const PREFIX = 'birth_details_qa_';
const qaName = PREFIX + Date.now();
const safeName = () => /^birth_details_qa_\d+$/.test(qaName);
if (!safeName()) {
    console.error('FAIL safety: unsafe QA database name ' + qaName);
    process.exit(1);
}
const socket = '/run/mysqld/mysqld.sock';
const TABLES = [
    'patients', 'pregnancies', 'patient_notifications',
    // Read by status() for an ongoing row before its HPL (SC check) and by submit() for the old question.
    'surgery_schedules', 'surgery_operation_types', 'sunday_appointments', 'patient_pre_anamnesa'
];
const MIGRATION = path.join(root, 'migrations/20261220_pregnancy_birth_details_report.sql');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET ||= 'birth-details-qa-only';

let failed = 0;
let passed = 0;
function check(name, ok, detail = '') {
    if (ok) { passed += 1; console.log('ok   ' + name); }
    else { failed += 1; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}
async function rejects(promise, status) {
    try {
        await promise;
        return 'no error';
    } catch (error) {
        return error && error.status === status ? true : `status ${error && error.status} (${error && error.message})`;
    }
}

const two = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
// Negative numbers are days in the future. Local calendar days (server is WIB), never toISOString.
function daysAgo(days) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    d.setDate(d.getDate() - days);
    return ymd(d);
}
const show = (value) => JSON.stringify(value);
const dateOf = (value) => (value instanceof Date ? ymd(value) : (value ? String(value).slice(0, 10) : null));

/** Split a migration that uses `DELIMITER $$` blocks into plain statements. */
function splitMigration(sql) {
    const statements = [];
    let delimiter = ';';
    let buffer = [];
    for (const line of sql.split(/\r?\n/)) {
        const switchTo = /^\s*DELIMITER\s+(\S+)\s*$/i.exec(line);
        if (switchTo) {
            delimiter = switchTo[1];
            continue;
        }
        buffer.push(line);
        const text = buffer.join('\n').trimEnd();
        if (text.endsWith(delimiter)) {
            const statement = text.slice(0, -delimiter.length).trim();
            const meaningful = statement.split('\n').filter((l) => !/^\s*(--.*)?$/.test(l)).join('\n').trim();
            if (meaningful) statements.push(statement);
            buffer = [];
        }
    }
    const rest = buffer.join('\n').split('\n').filter((l) => !/^\s*(--.*)?$/.test(l)).join('\n').trim();
    if (rest) statements.push(rest);
    return statements;
}

async function main() {
    let admin = null;
    let pool = null;
    let created = false;
    try {
        admin = await mysql.createConnection({ user: 'root', socketPath: socket, multipleStatements: true });
        await admin.query('CREATE DATABASE `' + qaName + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
        created = true;
        for (const table of TABLES) {
            await admin.query(`CREATE TABLE \`${qaName}\`.\`${table}\` LIKE dibyaklinik.\`${table}\``);
        }
        pool = mysql.createPool({
            user: 'root', socketPath: socket, database: qaName, timezone: '+07:00',
            connectionLimit: 6
        });
        const [[current]] = await pool.query('SELECT DATABASE() AS name');
        if (current.name !== qaName) throw new Error('not the scratch database');

        // 0. Migration, twice ------------------------------------------------------------------------
        const statements = splitMigration(fs.readFileSync(MIGRATION, 'utf8'));
        let migrationError = null;
        try {
            for (let round = 0; round < 2; round += 1) {
                for (const statement of statements) await pool.query(statement);
            }
        } catch (error) {
            migrationError = error.message;
        }
        check('0a migration runs twice without error (' + statements.length + ' statements)', migrationError === null, migrationError || '');
        const [cols] = await pool.query(
            `SELECT COLUMN_NAME AS name, DATA_TYPE AS type FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'pregnancies' AND COLUMN_NAME IN ('patient_birth_report', 'patient_birth_report_at')
              ORDER BY COLUMN_NAME`, [qaName]);
        check('0b pregnancies has patient_birth_report and patient_birth_report_at (once each)',
            show(cols.map((c) => c.name)) === show(['patient_birth_report', 'patient_birth_report_at'])
            && /datetime/i.test(cols[1].type), show(cols));
        const [pushTable] = await pool.query(
            `SELECT INDEX_NAME AS name, NON_UNIQUE AS nonUnique FROM information_schema.STATISTICS
              WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'pregnancy_report_pushes' AND INDEX_NAME = 'uq_prp_preg_cycle'`, [qaName]);
        check('0c pregnancy_report_pushes exists with unique key (pregnancy_id, cycle_key)',
            pushTable.length === 2 && pushTable.every((r) => Number(r.nonUnique) === 0), show(pushTable));
        const [procs] = await pool.query(
            `SELECT ROUTINE_NAME FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ?`, [qaName]);
        check('0d helper procedure dropped again', procs.length === 0, show(procs));

        // Only now load code that requires db.js: it gets the scratch pool.
        const pushes = [];
        const pushStub = {
            async sendToPatient(patientId, title, body, data) {
                pushes.push({ patientId: String(patientId), title, body, data });
                return { success: true };
            }
        };
        const stub = (rel, exports) => {
            const id = req.resolve('./' + rel);
            require.cache[id] = { id, filename: id, loaded: true, exports };
        };
        stub('db.js', pool);
        stub('realtime-sync.js', { broadcast() {}, broadcastBookingUpdate() {} });
        stub('services/pushNotificationService.js', pushStub);
        const { createPatientPregnancyReportService } = req('./services/PatientPregnancyReportService');
        const { createPregnancyReportPushJob, TITLE, LINK } = req('./services/PregnancyReportPushJob');
        const rules = req('./services/PatientBirthDetailsRules');
        const { ROLE_NAMES } = req('./constants/roles');

        const quiet = { info() {}, warn() {}, error() {} };
        const GATE_ON = { BIRTH_DETAILS_PROMPT_LIVE: 'true' };
        const service = (env = GATE_ON) => createPatientPregnancyReportService({ db: pool, env, logger: quiet });
        const svc = service();

        // Synthetic data helpers ---------------------------------------------------------------------
        const patientIds = [];
        const patient = async (id) => {
            patientIds.push(id);
            await pool.query('INSERT INTO patients (id, full_name, birth_date) VALUES (?, ?, ?)', [id, 'QA ' + id, '1992-04-12']);
        };
        const preg = async (patientId, sequence, fields) => {
            const [res] = await pool.query('INSERT INTO pregnancies SET ?', [{
                patient_id: patientId, sequence, source: 'clinic', status: 'ended', ...fields
            }]);
            return res.insertId;
        };
        const rowOf = async (id) => {
            const [rows] = await pool.query('SELECT * FROM pregnancies WHERE id = ?', [id]);
            return rows[0] || null;
        };
        const reportOf = (row) => {
            const value = row && row.patient_birth_report;
            if (value === null || value === undefined) return null;
            return typeof value === 'string' ? JSON.parse(value) : value;
        };
        const pregnancyCount = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM pregnancies'))[0][0].n);
        const complete = (patientId, pregnancyId, body) => svc.submit(patientId, { kind: 'complete', pregnancy_id: pregnancyId, ...body });

        // 1. Two eligible pregnancies: unknown outcome (newest) and a birth without place/method ----------
        const P1 = 'QABD01';
        await patient(P1);
        const p1Old = await preg(P1, 1, { outcome: 'lahir_hidup', hpht: daysAgo(670), ended_on: daysAgo(400), ended_by_patient: 0 });
        const p1New = await preg(P1, 2, { outcome: 'unknown', hpht: daysAgo(300), ended_by_patient: 0 });
        const totalBefore = await pregnancyCount();

        const s1 = await svc.status(P1);
        check('1a status asks the newest eligible pregnancy (unknown outcome), kind complete',
            s1.ask === true && s1.kind === 'complete' && String(s1.pregnancy_id) === String(p1New) && s1.reason === null, show(s1));
        check('1b need: outcome, date, place and method all asked; known date empty, hpht from the row',
            show(s1.need) === show({ outcome: true, ended_on: true, place: true, method: true })
            && s1.known.ended_on === null && s1.known.hpht === daysAgo(300), show(s1));
        check('1c status never carries a stored outcome or the report itself',
            !/lahir_hidup|unknown|abortus|lahir_mati|ektopik|patient_birth_report/.test(show(s1)), show(s1));
        check('1d label names the expected birth month', /^Kehamilan dengan perkiraan lahir \S+ \d{4}$/.test(s1.label), s1.label);

        const r1 = await complete(P1, p1New, { answer: 'lahir', ended_on: daysAgo(25), place: 'RS QA', delivery: 'sc' });
        const p1NewRow = await rowOf(p1New);
        check('1e submit returns { completed: true } only', show(r1) === show({ completed: true }), show(r1));
        check('1f row stays ended, outcome lahir_hidup, date / place / SC filled, patient indication, term aterm, GA 39',
            p1NewRow.status === 'ended' && p1NewRow.outcome === 'lahir_hidup' && dateOf(p1NewRow.ended_on) === daysAgo(25)
            && p1NewRow.delivery_place === 'RS QA' && p1NewRow.delivery_method === 'SC (Caesar)'
            && p1NewRow.delivery_indication === rules.PATIENT_INDICATION && p1NewRow.term === 'aterm'
            && Number(p1NewRow.ga_weeks_at_end) === 39, show(p1NewRow));
        const rep1 = reportOf(p1NewRow);
        check('1g needs_review 1, reason "Dilengkapi pasien", report saved with its time, ended_by_patient untouched',
            Number(p1NewRow.needs_review) === 1 && p1NewRow.review_reason === 'Dilengkapi pasien'
            && p1NewRow.patient_birth_report_at && rep1 && rep1.answer === 'lahir' && rep1.delivery === 'sc'
            && Number(p1NewRow.ended_by_patient) === 0 && p1NewRow.updated_by === 'patient:' + P1, show({ rep1, by: p1NewRow.updated_by }));
        check('1h sending the same answer again: 409 with the stale message',
            (await rejects(complete(P1, p1New, { answer: 'lahir', ended_on: daysAgo(25), place: 'RS lain', delivery: 'normal' }), 409)) === true
            && (await rowOf(p1New)).delivery_place === 'RS QA');

        const s1b = await svc.status(P1);
        check('1i after the answer, the older eligible pregnancy is asked next (place and method only)',
            s1b.ask === true && s1b.kind === 'complete' && String(s1b.pregnancy_id) === String(p1Old)
            && show(s1b.need) === show({ outcome: false, ended_on: false, place: true, method: true })
            && s1b.known.ended_on === daysAgo(400), show(s1b));
        await complete(P1, p1Old, { answer: 'keguguran', place: 'Bidan QA', delivery: 'normal' });
        const p1OldRow = await rowOf(p1Old);
        check('1j known birth (a stray answer is ignored): place + "Spt B (Spontan)" filled, no indication, outcome and date unchanged',
            p1OldRow.delivery_place === 'Bidan QA' && p1OldRow.delivery_method === 'Spt B (Spontan)'
            && p1OldRow.delivery_indication === null && p1OldRow.outcome === 'lahir_hidup'
            && dateOf(p1OldRow.ended_on) === daysAgo(400) && p1OldRow.review_reason === 'Dilengkapi pasien', show(p1OldRow));
        const s1c = await svc.status(P1);
        check('1k nothing left to ask', s1c.ask === false && s1c.kind === null, show(s1c));
        check('1l no pregnancy row was inserted', (await pregnancyCount()) === totalBefore);

        // 2. Staff fill a column between status and the patient's answer -------------------------------
        const P2 = 'QABD02';
        await patient(P2);
        const p2 = await preg(P2, 1, { outcome: 'lahir_hidup', hpht: daysAgo(350), ended_on: daysAgo(70) });
        check('2a setup: asked for place and method', show((await svc.status(P2)).need) === show({ outcome: false, ended_on: false, place: true, method: true }));
        await pool.query(`UPDATE pregnancies SET delivery_place = 'RS Staf', delivery_indication = 'Kala II lama', updated_by = 'staff-qa' WHERE id = ?`, [p2]);
        await complete(P2, p2, { place: 'RS Pasien', delivery: 'vakum' });
        const p2Row = await rowOf(p2);
        check('2b staff place and staff indication kept; only the empty method is filled ("Vakum")',
            p2Row.delivery_place === 'RS Staf' && p2Row.delivery_indication === 'Kala II lama' && p2Row.delivery_method === 'Vakum', show(p2Row));
        check('2c report lists only what the patient filled', show(reportOf(p2Row).filled) === show(['delivery_method']), show(reportOf(p2Row)));

        const P3 = 'QABD03';
        await patient(P3);
        const p3 = await preg(P3, 1, { outcome: 'lahir_hidup', hpht: daysAgo(350), ended_on: daysAgo(70) });
        check('3a setup: asked', (await svc.status(P3)).ask === true);
        await pool.query(`UPDATE pregnancies SET delivery_place = 'RS Staf', delivery_method = 'Spt B (Spontan)' WHERE id = ?`, [p3]);
        check('3b staff completed everything first: 409 and nothing written',
            (await rejects(complete(P3, p3, { place: 'RS Pasien', delivery: 'sc' }), 409)) === true
            && (await rowOf(p3)).patient_birth_report_at === null && (await rowOf(p3)).delivery_method === 'Spt B (Spontan)');

        // 4. Mismatch: "born" for a date at 14 weeks ----------------------------------------------------
        const P4 = 'QABD04';
        await patient(P4);
        const p4 = await preg(P4, 1, { outcome: 'unknown', hpht: daysAgo(130), ended_on: daysAgo(30) });
        const s4 = await svc.status(P4);
        check('4a known date: date not asked, outcome asked', s4.need.ended_on === false && s4.need.outcome === true, show(s4));
        await complete(P4, p4, { answer: 'lahir', place: 'RS QA', delivery: 'normal' });
        const p4Row = await rowOf(p4);
        check('4b mismatch: outcome stays unknown, reason "Jawaban pasien tidak cocok dengan tanggal", place/method kept, not asked again',
            p4Row.outcome === 'unknown' && p4Row.review_reason === 'Jawaban pasien tidak cocok dengan tanggal'
            && Number(p4Row.needs_review) === 1 && p4Row.delivery_place === 'RS QA' && p4Row.delivery_method === 'Spt B (Spontan)'
            && (await svc.status(P4)).ask === false, show(p4Row));

        // 5. Loss answer ---------------------------------------------------------------------------------
        const P5 = 'QABD05';
        await patient(P5);
        const p5 = await preg(P5, 1, { outcome: 'unknown', hpht: daysAgo(100) });
        await complete(P5, p5, { answer: 'keguguran', ended_on: daysAgo(40), place: '' });
        const p5Row = await rowOf(p5);
        check('5a keguguran at 8 weeks: outcome abortus, date filled, no method, reason "Dilengkapi pasien"',
            p5Row.outcome === 'abortus' && dateOf(p5Row.ended_on) === daysAgo(40) && p5Row.delivery_method === null
            && Number(p5Row.ga_weeks_at_end) === 8 && p5Row.review_reason === 'Dilengkapi pasien', show(p5Row));

        // 6. Not asked ----------------------------------------------------------------------------------
        const P6 = 'QABD06';
        await patient(P6);
        await preg(P6, 1, { outcome: 'lahir_hidup', hpht: daysAgo(1080), ended_on: daysAgo(800) });
        check('6a birth outside the 2-year window: not asked', (await svc.status(P6)).ask === false);
        const P6B = 'QABD06B';
        await patient(P6B);
        const p6b = await preg(P6B, 1, { outcome: 'lahir_hidup', hpht: daysAgo(980), ended_on: daysAgo(700) });
        check('6b birth 700 days ago (inside the window): asked', String((await svc.status(P6B)).pregnancy_id) === String(p6b));
        const P6C = 'QABD06C';
        await patient(P6C);
        await preg(P6C, 1, { outcome: 'lahir_hidup', hpht: daysAgo(350), ended_on: daysAgo(70), delivery_place: 'RS', delivery_method: 'SC (Caesar)' });
        await preg(P6C, 2, { outcome: 'abortus', hpht: daysAgo(120), ended_on: daysAgo(60) });
        check('6c complete birth + a loss without place: not asked', (await svc.status(P6C)).ask === false);
        const P6D = 'QABD06D';
        await patient(P6D);
        await preg(P6D, 1, { outcome: 'unknown', hpht: daysAgo(300), patient_birth_report_at: daysAgo(3) + ' 10:00:00' });
        check('6d already answered (report time set): not asked', (await svc.status(P6D)).ask === false);

        // 7. Ongoing question first; gate off; pilot list ----------------------------------------------
        const P7 = 'QABD07';
        await patient(P7);
        const p7Ended = await preg(P7, 1, { outcome: 'unknown', hpht: daysAgo(700) });
        const p7Ongoing = await preg(P7, 2, { status: 'ongoing', hpht: daysAgo(290) });
        const s7 = await svc.status(P7);
        check('7a ongoing pregnancy past HPL is asked first (kind ongoing, old shape + kind)',
            s7.ask === true && s7.kind === 'ongoing' && s7.reason === 'hpl' && s7.hpht === daysAgo(290) && s7.pregnancy_id === undefined, show(s7));
        check('7b answering the ended pregnancy meanwhile: 409',
            (await rejects(complete(P7, p7Ended, { answer: 'lahir', ended_on: daysAgo(400), place: 'RS', delivery: 'normal' }), 409)) === true);

        const off = service({});
        const sOff = await off.status(P6B);
        check('7c gate off: group 2 asks nothing', sOff.ask === false && sOff.kind === null, show(sOff));
        check('7d gate off: submit refused with 409',
            (await rejects(off.submit(P6B, { kind: 'complete', pregnancy_id: p6b, place: 'RS', delivery: 'normal' }), 409)) === true);
        check('7e gate off: the ongoing question still works', (await off.status(P7)).kind === 'ongoing');
        const pilot = service({ BIRTH_DETAILS_PROMPT_LIVE: 'true', BIRTH_DETAILS_PROMPT_PATIENTS: ' QABD99 , QABD06B ' });
        check('7f pilot list: listed patient asked', (await pilot.status(P6B)).ask === true);

        // 8. Double submit from two tabs at the same moment ---------------------------------------------
        const P8 = 'QABD08';
        await patient(P8);
        const p8 = await preg(P8, 1, { outcome: 'lahir_hidup', hpht: daysAgo(330), ended_on: daysAgo(50) });
        check('8a pilot list without her: not asked; open gate: asked',
            (await pilot.status(P8)).ask === false && (await svc.status(P8)).ask === true);
        const both = await Promise.allSettled([
            complete(P8, p8, { place: 'Tab satu', delivery: 'normal' }),
            complete(P8, p8, { place: 'Tab dua', delivery: 'sc' })
        ]);
        const ok8 = both.filter((r) => r.status === 'fulfilled');
        const bad8 = both.filter((r) => r.status === 'rejected');
        const p8Row = await rowOf(p8);
        check('8b two submits at once: one writes, the other gets 409',
            ok8.length === 1 && bad8.length === 1 && bad8[0].reason && bad8[0].reason.status === 409
            && ['Tab satu', 'Tab dua'].includes(p8Row.delivery_place), show(both.map((r) => r.status === 'fulfilled' ? r.value : r.reason.status)));

        // 9. Reopen clears the report columns ----------------------------------------------------------
        const P9 = 'QABD09';
        await patient(P9);
        const p9 = await preg(P9, 1, { outcome: 'lahir_hidup', hpht: daysAgo(295), ended_on: daysAgo(10), ended_by_patient: 1, delivery_place: 'Rumah' });
        await complete(P9, p9, { delivery: 'forceps' });
        const p9Before = await rowOf(p9);
        check('9a setup: patient-closed birth completed (Forceps + patient indication)',
            p9Before.delivery_method === 'Forceps' && p9Before.delivery_indication === rules.PATIENT_INDICATION && p9Before.patient_birth_report_at !== null, show(p9Before));
        const nurse = { id: 'qa-bidan', role: ROLE_NAMES.BIDAN };
        await svc.reopen(P9, p9, nurse);
        const p9After = await rowOf(p9);
        check('9b reopen: ongoing again, report and report time cleared with the other end columns',
            p9After.status === 'ongoing' && p9After.patient_birth_report === null && p9After.patient_birth_report_at === null
            && p9After.delivery_method === null && p9After.delivery_place === null && p9After.outcome === null
            && Number(p9After.ended_by_patient) === 0 && dateOf(p9After.report_snoozed_until) !== null, show(p9After));

        // 10. Daily push job --------------------------------------------------------------------------
        // Expected = exactly the patients the portal asks right now (status() with the same gates).
        const expectAsk = async (env) => {
            const s = service(env);
            const out = [];
            for (const id of patientIds) {
                const st = await s.status(id);
                if (st.ask) out.push({ id, kind: st.kind });
            }
            return out;
        };
        const notes = async () => {
            const [rows] = await pool.query('SELECT patient_id, type, title, message, link, popup_on_open FROM patient_notifications ORDER BY id');
            return rows;
        };
        const claims = async () => {
            const [rows] = await pool.query('SELECT pregnancy_id, patient_id, cycle_key, sent_at FROM pregnancy_report_pushes ORDER BY id');
            return rows;
        };
        const job = (env) => createPregnancyReportPushJob({ db: pool, env, push: pushStub, logger: quiet });

        const offRun = await job({ BIRTH_DETAILS_PROMPT_LIVE: 'true' }).run();
        check('10a push gate off: nothing claimed, nothing sent', offRun.skipped === 'off' && (await claims()).length === 0 && pushes.length === 0, show(offRun));

        const group1 = await expectAsk({});
        const runA = await job({ PREGNANCY_REPORT_PUSH_LIVE: 'true' }).run();
        const claimsA = await claims();
        check('10b push on, birth details gate off: only group 1 pushed (P7, cycle "first")',
            show(group1) === show([{ id: P7, kind: 'ongoing' }]) && runA.sent === 1 && claimsA.length === 1
            && String(claimsA[0].pregnancy_id) === String(p7Ongoing) && claimsA[0].cycle_key === 'first' && claimsA[0].sent_at !== null,
            show({ group1, runA, claimsA }));

        const FULL = { PREGNANCY_REPORT_PUSH_LIVE: 'true', BIRTH_DETAILS_PROMPT_LIVE: 'true' };
        const asked = await expectAsk(GATE_ON);
        const group2 = asked.filter((a) => a.kind === 'complete');
        const runB = await job(FULL).run();
        const claimsB = await claims();
        check('10c group-2 SQL runs on the real engine and pushes every patient asked to complete (once each)',
            group2.length >= 1 && runB.errors === 0 && runB.sent === group2.length && runB.already === 1
            && claimsB.length === 1 + group2.length
            && claimsB.filter((c) => c.cycle_key === 'complete').map((c) => c.patient_id).sort().join() === group2.map((a) => a.id).sort().join(),
            show({ group2, runB, claimsB }));
        check('10d P6 (outside the window) is not pushed', !claimsB.some((c) => c.patient_id === P6));

        const runC = await job(FULL).run();
        check('10e second run the same day: no new claim, nothing sent',
            runC.sent === 0 && runC.claimed === 0 && (await claims()).length === claimsB.length, show(runC));
        await Promise.all([job(FULL).run(), job(FULL).run()]);
        check('10f two processes at once: still one claim per pregnancy + cycle', (await claims()).length === claimsB.length);

        const n = await notes();
        check('10g one bell per claim: type system, fixed title, empty message, Beranda link, no pop up',
            n.length === claimsB.length && n.every((x) => x.type === 'system' && x.title === TITLE && x.message === ''
                && x.link === LINK && !Number(x.popup_on_open)), show(n));
        check('10h one stub push per claim, body = title, never sent for real',
            pushes.length === claimsB.length && pushes.every((p) => p.title === 'Mohon lengkapi data persalinan Ibu' && p.body === p.title), show(pushes));
    } catch (error) {
        failed += 1;
        console.log('FAIL unexpected error :: ' + (error && error.stack || error));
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
