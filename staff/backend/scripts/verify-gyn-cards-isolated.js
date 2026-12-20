// Kesehatan Saya (gyn cards, stage 1) - check on real MariaDB (run on the VPS as root):
//   node scripts/verify-gyn-cards-isolated.js
// Copies table STRUCTURES only (CREATE TABLE ... LIKE dibyaklinik.*) into a unique gyn_cards_qa_*
// database, writes synthetic patients there, calls the real PatientGynCards service, then drops that
// database (also on failure). Never reads or writes data in dibyaklinik. No migration is involved.
// NOT RUN at build time (no MySQL there). The insert column lists were taken from code that already
// inserts into these tables (verify-emergency-card-isolated.js, routes/fertility-calendar.js,
// services/WalkInBooking.js): if an insert fails on a missing NOT NULL column, fix the insert here,
// not the service.
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const req = Module.createRequire(root + '/package.json');
const mysql = req('mysql2/promise');

const PREFIX = 'gyn_cards_qa_';
const qaName = PREFIX + Date.now();
const safeName = () => /^gyn_cards_qa_\d+$/.test(qaName);
if (!safeName()) {
    console.error('FAIL safety: unsafe QA database name ' + qaName);
    process.exit(1);
}
const socket = '/run/mysqld/mysqld.sock';
const TABLES = ['patients', 'pregnancies', 'sunday_clinic_records', 'medical_records', 'sunday_appointments', 'fertility_cycles',
    'surgery_schedules', 'surgery_operation_types'];

process.env.NODE_ENV = 'test';
const { createPatientGynCards } = require('../services/PatientGynCards');

let failed = 0;
let passed = 0;
function check(name, ok, detail = '') {
    if (ok) { passed += 1; console.log('ok   ' + name); }
    else { failed += 1; console.log('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

const two = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
// Negative numbers are days in the future.
function daysAgo(days) {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return ymd(d);
}
const show = (value) => JSON.stringify(value);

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

        // Synthetic data helpers ------------------------------------------------------------------
        let sequence = 9000;
        const patient = (id, name, birth) => pool.query('INSERT INTO patients (id, full_name, birth_date) VALUES (?, ?, ?)', [id, name, birth]);
        const visit = async (patientId, mrId, category, date, location, status = 'finalized') => {
            sequence += 1;
            await pool.query(
                `INSERT INTO sunday_clinic_records (mr_id, mr_category, mr_sequence, patient_id, appointment_id, folder_path, status, visit_location, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [mrId, category, sequence, patientId, sequence, 'qa/' + mrId, status, location, date + ' 10:00:00']);
        };
        // medical_records has UNIQUE (mr_id, record_type): one row per visit and type.
        const record = (patientId, mrId, type, data) => pool.query(
            'INSERT INTO medical_records (patient_id, mr_id, doctor_id, doctor_name, record_type, record_data, version) VALUES (?, ?, ?, ?, ?, ?, ?)',
            [patientId, mrId, null, 'dr. QA', type, JSON.stringify(data), 1]);
        const period = (patientId, date) => pool.query(
            `INSERT INTO fertility_cycles (patient_id, period_start_date, period_end_date, cycle_length, notes, symptoms, flow_intensity, pain_intensity)
             VALUES (?, ?, NULL, 28, NULL, NULL, 'medium', 'none')`, [patientId, date]);
        const booking = (patientId, name, date, status) => pool.query(
            `INSERT INTO sunday_appointments
             (patient_id, patient_name, patient_phone, appointment_date, session, slot_number,
              chief_complaint, consultation_category, status, booking_source, created_by_staff, confirmed_at)
             VALUES (?, ?, NULL, ?, NULL, NULL, 'QA', 'gyn_repro', ?, 'walk_in', 'qa', NOW())`,
            [patientId, name, date, status]);
        // Same column lists as verify-emergency-card-isolated.js (an ended 'external' row, an ongoing 'clinic' row).
        const pregnancy = (patientId, sequenceNo, hpht, status, endedOn) => (status === 'ended'
            ? pool.query(
                `INSERT INTO pregnancies (patient_id, sequence, source, hpht, status, outcome, ended_on, delivery_method, created_by, updated_by)
                 VALUES (?, ?, 'external', ?, 'ended', 'lahir_hidup', ?, 'Normal', 'qa', 'qa')`,
                [patientId, sequenceNo, hpht, endedOn])
            : pool.query(
                `INSERT INTO pregnancies (patient_id, sequence, source, hpht, status, created_by, updated_by)
                 VALUES (?, ?, 'clinic', ?, 'ongoing', 'qa', 'qa')`,
                [patientId, sequenceNo, hpht]));

        const adult = '1992-05-10';
        const env = { GYN_CARDS_LIVE: 'true' };
        const cards = createPatientGynCards({ db: pool, env });
        const cardsOf = (id) => cards.getCards(id);

        // 1. Gate ---------------------------------------------------------------------------------
        check('1a gate off: not available', createPatientGynCards({ db: pool, env: {} }).availability('QAGC-X').available === false);
        check('1b gate not "true": not available', createPatientGynCards({ db: pool, env: { GYN_CARDS_LIVE: '1' } }).availability('QAGC-X').available === false);
        const pilot = createPatientGynCards({ db: pool, env: { GYN_CARDS_LIVE: 'true', GYN_CARDS_PATIENTS: 'QAGC-IN, QAGC-IN2' } });
        check('1c outside the pilot: not available', pilot.availability('QAGC-OUT').available === false);
        check('1d inside the pilot: available (spaces around ids ignored)', pilot.availability('QAGC-IN2').available === true);
        check('1e pilot list empty: everyone', cards.availability('QAGC-ANY').available === true);

        // 2. Ongoing pregnancy ---------------------------------------------------------------------
        await patient('QAGC-PREG', 'QA Hamil', adult);
        await pregnancy('QAGC-PREG', 1, daysAgo(100), 'ongoing', null);
        await visit('QAGC-PREG', 'QAGCD-PREG', 'gyn_repro', daysAgo(20), 'klinik_private');
        await record('QAGC-PREG', 'QAGCD-PREG', 'planning', { kontrol_date: daysAgo(-5) });
        check('2a ongoing pregnancy: {available:false} and nothing else', show(await cardsOf('QAGC-PREG')) === '{"available":false}');

        // 3. Kontrol berikutnya ---------------------------------------------------------------------
        const kontrolPatient = async (id, mr, kontrolDate, visitDaysAgo, extra = {}) => {
            await patient(id, 'QA ' + id, adult);
            await visit(id, mr, 'gyn_repro', daysAgo(visitDaysAgo), 'klinik_private');
            await record(id, mr, 'planning', { kontrol_date: kontrolDate, ...extra });
        };
        await kontrolPatient('QAGC-K1', 'QAGCD-K1', daysAgo(-5), 10);
        await booking('QAGC-K1', 'QA K1', daysAgo(-6), 'cancelled'); // a cancelled booking never counts
        const k1 = (await cardsOf('QAGC-K1')).kontrol;
        check('3a kontrol in 5 days, no booking (a cancelled one ignored): upcoming', k1 && k1.state === 'upcoming' && k1.days === 5 && k1.date === daysAgo(-5) && k1.booking_date === null, show(k1));

        await kontrolPatient('QAGC-K2', 'QAGCD-K2', daysAgo(-5), 10);
        await booking('QAGC-K2', 'QA K2', daysAgo(-4), 'confirmed');
        const k2 = (await cardsOf('QAGC-K2')).kontrol;
        check('3b active booking: booked, with its date', k2 && k2.state === 'booked' && k2.booking_date === daysAgo(-4), show(k2));

        await kontrolPatient('QAGC-K3', 'QAGCD-K3', daysAgo(10), 40);
        const k3 = (await cardsOf('QAGC-K3')).kontrol;
        check('3c kontrol 10 days past, no visit since: overdue 10 days', k3 && k3.state === 'overdue' && k3.days === 10, show(k3));

        await kontrolPatient('QAGC-K3B', 'QAGCD-K3B', daysAgo(10), 40);
        await visit('QAGC-K3B', 'QAGCD-K3B2', 'gyn_repro', daysAgo(3), 'klinik_private', 'draft');
        check('3d overdue, a later Klinik Privat record exists: no card', (await cardsOf('QAGC-K3B')).kontrol === null);

        await kontrolPatient('QAGC-K3C', 'QAGCD-K3C', daysAgo(10), 40);
        await visit('QAGC-K3C', 'QAGCD-K3C2', 'gyn_repro', daysAgo(10), 'klinik_private', 'draft');
        check('3e a record on the kontrol day itself counts as a visit: no card', (await cardsOf('QAGC-K3C')).kontrol === null);

        await kontrolPatient('QAGC-K3D', 'QAGCD-K3D', daysAgo(10), 40);
        await visit('QAGC-K3D', 'QAGCD-K3D2', 'gyn_repro', daysAgo(3), 'rsia_melinda');
        const k3d = (await cardsOf('QAGC-K3D')).kontrol;
        check('3f a later visit at another hospital does not cancel the overdue card', k3d && k3d.state === 'overdue', show(k3d));

        await kontrolPatient('QAGC-K4', 'QAGCD-K4', daysAgo(90), 120);
        const k4 = (await cardsOf('QAGC-K4')).kontrol;
        check('3g kontrol 90 days past: still overdue', k4 && k4.state === 'overdue' && k4.days === 90, show(k4));

        await kontrolPatient('QAGC-K5', 'QAGCD-K5', daysAgo(100), 130);
        check('3h kontrol 100 days past, no visit: no card', (await cardsOf('QAGC-K5')).kontrol === null);

        await kontrolPatient('QAGC-K6', 'QAGCD-K6', daysAgo(-5), 10, { kontrol_interval: 'tidak_perlu' });
        check('3i tidak_perlu: no card', (await cardsOf('QAGC-K6')).kontrol === null);

        await patient('QAGC-K7', 'QA K7', adult);
        await visit('QAGC-K7', 'QAGCD-K7', 'gyn_repro', daysAgo(10), 'rsia_melinda');
        await record('QAGC-K7', 'QAGCD-K7', 'planning', { kontrol_date: daysAgo(-5) });
        check('3j kontrol set at another hospital: no card (Klinik Privat only)', (await cardsOf('QAGC-K7')).kontrol === null);

        await patient('QAGC-NONE', 'QA Kosong', adult);
        const none = await cardsOf('QAGC-NONE');
        check('3k nothing recorded: available, no kontrol, no USG, cycle invitation only',
            none.available === true && none.kontrol === null && none.usg.latest === null && none.usg.history.length === 0
            && none.cycle && none.cycle.source === null && none.cycle.predict === false && none.cycle.can_log === 'page', show(none));

        // 4. Siklus haid ----------------------------------------------------------------------------
        await patient('QAGC-C1', 'QA C1', adult);
        await period('QAGC-C1', daysAgo(40));
        await period('QAGC-C1', daysAgo(12));
        const c1 = (await cardsOf('QAGC-C1')).cycle;
        check('4a two logged dates: patient source, average 28, cycle day 13, next period +28',
            c1 && c1.source === 'patient' && c1.last_period === daysAgo(12) && c1.average_days === 28 && c1.cycle_day === 13
            && c1.next_period === daysAgo(-16) && c1.predict === true && c1.can_log === 'page', show(c1));

        const gynPatient = async (id, mr, anamnesa, birth = adult) => {
            await patient(id, 'QA ' + id, birth);
            await visit(id, mr, 'gyn_repro', daysAgo(20), 'klinik_private');
            await record(id, mr, 'anamnesa', anamnesa);
        };
        await gynPatient('QAGC-C2', 'QAGCD-C2', { hpht: daysAgo(14), siklus_mens: '30' });
        const c2 = (await cardsOf('QAGC-C2')).cycle;
        check('4b clinic HPHT: clinic source with the visit date, cycle day 15, 30-day cycle',
            c2 && c2.source === 'clinic' && c2.source_date === daysAgo(20) && c2.last_period === daysAgo(14) && c2.cycle_day === 15
            && c2.average_days === null && c2.next_period === daysAgo(-16) && c2.predict === true, show(c2));

        await gynPatient('QAGC-C3', 'QAGCD-C3', { hpht: daysAgo(200), siklus_mens: '28' });
        const c3 = (await cardsOf('QAGC-C3')).cycle;
        check('4c clinic HPHT older than 183 days is not used', c3 && c3.source === null && c3.last_period === null && c3.predict === false, show(c3));

        await gynPatient('QAGC-C4', 'QAGCD-C4', { hpht: daysAgo(10), siklus_mens: '28' });
        await period('QAGC-C4', daysAgo(30));
        check('4d clinic HPHT newer than the patient log: clinic wins', (await cardsOf('QAGC-C4')).cycle.source === 'clinic');

        await gynPatient('QAGC-C5', 'QAGCD-C5', { hpht: daysAgo(10), siklus_mens: '28' });
        await period('QAGC-C5', daysAgo(5));
        check('4e patient log newer than the clinic HPHT: patient wins', (await cardsOf('QAGC-C5')).cycle.source === 'patient');

        await gynPatient('QAGC-C6', 'QAGCD-C6', { hpht: daysAgo(14), siklus_mens: '28', metode_kb: 'suntik_3bln' });
        const c6 = (await cardsOf('QAGC-C6')).cycle;
        check('4f suntik 3 bulan: no prediction, no next period, cycle day still shown', c6 && c6.predict === false && c6.next_period === null && c6.cycle_day === 15, show(c6));

        await gynPatient('QAGC-C7', 'QAGCD-C7', { hpht: daysAgo(75), siklus_mens: '28' });
        const c7 = (await cardsOf('QAGC-C7')).cycle;
        check('4g last period 75 days ago: no estimate and no cycle day (a late period gives no date)', c7 && c7.predict === false && c7.next_period === null && c7.cycle_day === null && c7.last_period === daysAgo(75), show(c7));

        await patient('QAGC-C8', 'QA C8 remaja', daysAgo(15 * 365 + 100));
        const c8 = await cardsOf('QAGC-C8');
        check('4h age 15: can_log inline, age group 10_19', c8.cycle && c8.cycle.can_log === 'inline' && c8.age_group === '10_19', show(c8.cycle));

        await patient('QAGC-C9', 'QA C9 menopause', daysAgo(55 * 365 + 100));
        await period('QAGC-C9', daysAgo(400));
        const c9 = await cardsOf('QAGC-C9');
        check('4i age 55, last period over a year ago: no cycle card', c9.cycle === null && c9.age_group === '50_plus', show(c9.cycle));

        await patient('QAGC-C10', 'QA C10 menopause', daysAgo(55 * 365 + 100));
        check('4j age 55, nothing recorded: no cycle card', (await cardsOf('QAGC-C10')).cycle === null);

        await patient('QAGC-C11', 'QA C11 nifas', adult);
        await pregnancy('QAGC-C11', 1, daysAgo(340), 'ended', daysAgo(60));
        const c11 = await cardsOf('QAGC-C11');
        check('4k pregnancy ended 2 months ago, no period logged since: available, no cycle card', c11.available === true && c11.cycle === null, show(c11.cycle));

        await patient('QAGC-C12', 'QA C12 nifas', adult);
        await pregnancy('QAGC-C12', 1, daysAgo(340), 'ended', daysAgo(60));
        await period('QAGC-C12', daysAgo(10));
        const c12 = (await cardsOf('QAGC-C12')).cycle;
        check('4l a period logged after the pregnancy ended brings the cycle card back', c12 && c12.source === 'patient' && c12.last_period === daysAgo(10), show(c12));

        // 5. Hasil USG ginekologi -------------------------------------------------------------------
        const USG = 'QAGC-U1';
        await patient(USG, 'QA U1', adult);
        // Older: another hospital, gyn_special. Newer: Klinik Privat, gyn_repro, with a mass whose echo,
        // septa and dinding are saved. Also an old obstetri visit and a newer draft gyn visit.
        await visit(USG, 'QAGCD-UOB', 'obstetri', daysAgo(500), 'klinik_private');
        await record(USG, 'QAGCD-UOB', 'usg', { kesan: 'KESAN-OBSTETRI', uterus_length: '9', mioma: 'ada' });
        await visit(USG, 'QAGCD-UOLD', 'gyn_special', daysAgo(300), 'rsia_melinda');
        await record(USG, 'QAGCD-UOLD', 'usg', {
            uterus_length: '7', uterus_width: '5', uterus_depth: '4',
            mioma: 'ada', mioma_intramural: true, mioma_size_1: '3', mioma_size_2: '2'
        });
        await visit(USG, 'QAGCD-UNEW', 'gyn_repro', daysAgo(30), 'klinik_private');
        await record(USG, 'QAGCD-UNEW', 'usg', {
            kesan: 'Mioma uteri',
            mioma: 'ada', mioma_intramural: true, mioma_size_1: '4', mioma_size_2: '3',
            ovarium_massa: true, massa_size_1: '3', massa_size_2: '2', massa_kista_sederhana: true,
            echo_anekoik: true, septa: 'tebal', dinding: 'tidak_teratur'
        });
        await record(USG, 'QAGCD-UNEW', 'planning', { kontrol_date: daysAgo(-9) });
        await visit(USG, 'QAGCD-UDRAFT', 'gyn_repro', daysAgo(5), 'klinik_private', 'draft');
        await record(USG, 'QAGCD-UDRAFT', 'usg', { kesan: 'KESAN-DRAFT', uterus_length: '8', mioma: 'ada' });

        const u = await cardsOf(USG);
        const latest = u.usg.latest;
        const older = u.usg.history[0];
        check('5a two gyn USG visits: one latest and one history entry, never merged', latest && older && u.usg.history.length === 1, show(u.usg));
        check('5b newest first, Klinik Privat entry with its own DRD number, date and place',
            latest && latest.mr_id === 'QAGCD-UNEW' && latest.date === daysAgo(30) && latest.location_label === 'Klinik Privat', show(latest));
        check('5c the other-hospital entry keeps its own DRD number, date and place',
            older && older.mr_id === 'QAGCD-UOLD' && older.date === daysAgo(300) && older.location_label === 'RSIA Melinda', show(older));
        const miomaLine = latest && latest.lines.find((l) => l.key === 'mioma');
        check('5d newest mioma line carries "previous" from the older entry',
            miomaLine && /ukuran 4 x 3 cm/.test(miomaLine.value) && miomaLine.previous
            && /ukuran 3 x 2 cm/.test(miomaLine.previous.value) && miomaLine.previous.mr_id === 'QAGCD-UOLD' && miomaLine.previous.date === daysAgo(300), show(miomaLine));
        check('5e the saved mass is shown by size and type only', latest && latest.lines.some((l) => l.key === 'massa' && /3 x 2 cm/.test(l.value) && /Kista sederhana/.test(l.value)), show(latest && latest.lines));
        const usgJson = JSON.stringify(u);
        check('5f echo, septa and dinding appear nowhere in the answer', !/echo|septa|dinding|anekoik|tebal|tidak_teratur/i.test(usgJson), usgJson);
        check('5g a draft visit and an obstetri visit USG are not entries', !/KESAN-DRAFT|KESAN-OBSTETRI|QAGCD-UDRAFT|QAGCD-UOB/.test(usgJson), usgJson);
        check('5h the kontrol card reads the newest finalized Klinik Privat visit (draft ignored)', u.kontrol && u.kontrol.state === 'upcoming' && u.kontrol.days === 9, show(u.kontrol));

        // 6. A second patient sharing an mr_id never sees the first one's data ----------------------
        // sunday_clinic_records.mr_id is not unique across patients; medical_records is filtered by patient_id.
        try {
            await patient('QAGC-LEAK', 'QA Bocor', adult);
            await visit('QAGC-LEAK', 'QAGCD-UNEW', 'gyn_repro', daysAgo(2), 'klinik_private');
            await visit('QAGC-LEAK', 'QAGCD-UOLD', 'gyn_special', daysAgo(1), 'rsia_melinda');
            const leak = await cardsOf('QAGC-LEAK');
            const leakJson = JSON.stringify(leak);
            check('6a shared mr_id: no USG entry from the other patient', leak.usg.latest === null && leak.usg.history.length === 0, leakJson);
            check('6b shared mr_id: no kontrol from the other patient', leak.kontrol === null, leakJson);
            check('6c shared mr_id: nothing of the other patient in the answer', !/QAGCD-U|Mioma|ukuran/.test(leakJson), leakJson);
        } catch (error) {
            if (error && (error.code === 'ER_DUP_ENTRY' || /duplicate entry/i.test(String(error.message)))) {
                console.log('skipped: mr_id is unique here (6a, 6b, 6c)');
            } else {
                throw error;
            }
        }
        const usgAgain = await cardsOf(USG);
        check('6d the first patient is unchanged by the second one', JSON.stringify(usgAgain.usg) === JSON.stringify(u.usg));
        // 7. Kontrol after a pregnancy ended or an operation (20 Dec 2026) -------------------------------
        await patient('QAGC-E1', 'QA E1 pasca salin', adult);
        await pregnancy('QAGC-E1', 1, daysAgo(300), 'ended', daysAgo(20));
        const e1 = (await cardsOf('QAGC-E1')).kontrol;
        check('7a live birth 20 days ago, no visit since: pasca salin, due on day 42',
            e1 && e1.reason === 'pasca_salin' && e1.state === 'upcoming' && e1.date === daysAgo(-22), show(e1));

        await patient('QAGC-E2', 'QA E2 hari ke-5', adult);
        await pregnancy('QAGC-E2', 1, daysAgo(300), 'ended', daysAgo(5));
        check('7b day 5 after the end: no card yet', (await cardsOf('QAGC-E2')).kontrol === null);

        await patient('QAGC-E3', 'QA E3 sudah kontrol', adult);
        await pregnancy('QAGC-E3', 1, daysAgo(300), 'ended', daysAgo(20));
        await visit('QAGC-E3', 'QAGCD-E3', 'obstetri', daysAgo(10), 'rsia_melinda', 'draft');
        check('7c a record of any hospital from day 3: no card', (await cardsOf('QAGC-E3')).kontrol === null);

        const [opType] = await pool.query("INSERT INTO surgery_operation_types (code, name, name_id) VALUES ('QAGC', 'QA op', 'QA op')");
        const surgery = (patientId, date, status) => pool.query(
            `INSERT INTO surgery_schedules (patient_name, patient_id, mr_id, diagnosis, operation_type_id, operation_type_other, location, surgery_date, status, created_by)
             VALUES ('QA', ?, NULL, 'qa', ?, 'QA op', 'rsia_melinda', ?, ?, 'qa')`,
            [patientId, opType.insertId, date, status]);
        await patient('QAGC-E4', 'QA E4 pasca operasi', adult);
        await surgery('QAGC-E4', daysAgo(9), 'completed');
        const e4 = (await cardsOf('QAGC-E4')).kontrol;
        check('7d completed operation 9 days ago: pasca operasi, due on day 14',
            e4 && e4.reason === 'pasca_operasi' && e4.state === 'upcoming' && e4.date === daysAgo(-5), show(e4));

        await patient('QAGC-E5', 'QA E5 belum selesai', adult);
        await surgery('QAGC-E5', daysAgo(9), 'confirmed');
        check('7e an operation not marked completed: no card', (await cardsOf('QAGC-E5')).kontrol === null);

        await patient('QAGC-E6', 'QA E6 operasi pasien lain', adult);
        check('7f the operation of another patient gives no card', (await cardsOf('QAGC-E6')).kontrol === null);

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
