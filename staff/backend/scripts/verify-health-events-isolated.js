// Kesehatan Saya stage 2 (screening, KB, HPV doses) - check on real MariaDB (run on the VPS as root):
//   node scripts/verify-health-events-isolated.js
// Copies table STRUCTURES only (CREATE TABLE ... LIKE dibyaklinik.*) into a unique health_events_qa_*
// database, runs migrations/20261219_patient_health_events.sql there TWICE (must be idempotent), writes
// synthetic patients, calls the real PatientHealthEvents service, PatientGynCards.getCards, the resume
// loader loadVisitHealthEvents (routes/medical-records.js) and HealthReminderJob, then drops that database
// (also on failure). Never reads or writes data in dibyaklinik. Only db.js and realtime-sync.js are
// replaced (db.js by the scratch pool); push notifications are a stub.
// NOT RUN at build time (no MySQL there). Insert column lists come from code that already inserts into
// these tables (verify-gyn-cards-isolated.js, verify-emergency-card-isolated.js, services/sunday-clinic/
// billing.js + shared.js): if an insert fails on a missing NOT NULL column, fix the insert here, not the service.
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const req = Module.createRequire(root + '/package.json');
const mysql = req('mysql2/promise');

const PREFIX = 'health_events_qa_';
const qaName = PREFIX + Date.now();
const safeName = () => /^health_events_qa_\d+$/.test(qaName);
if (!safeName()) {
    console.error('FAIL safety: unsafe QA database name ' + qaName);
    process.exit(1);
}
const socket = '/run/mysqld/mysqld.sock';
const TABLES = [
    'patients', 'pregnancies', 'sunday_clinic_records', 'medical_records', 'sunday_appointments', 'fertility_cycles',
    'sunday_clinic_billings', 'sunday_clinic_billing_items',
    'sunday_clinic_additional_billings', 'sunday_clinic_additional_billing_items',
    'patient_notifications', 'surgery_schedules'
];
const MIGRATION = path.join(root, 'migrations/20261219_patient_health_events.sql');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET ||= 'health-events-qa-only';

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
// Negative numbers are days in the future.
function daysAgo(days, from = new Date()) {
    const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
    d.setDate(d.getDate() - days);
    return ymd(d);
}
function monthsAgo(months, plusDays = 0) {
    const d = new Date();
    const x = new Date(d.getFullYear(), d.getMonth() - months, d.getDate() + plusDays);
    return ymd(x);
}
const show = (value) => JSON.stringify(value);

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
            connectionLimit: 6, multipleStatements: true
        });
        const [[current]] = await pool.query('SELECT DATABASE() AS name');
        if (current.name !== qaName) throw new Error('not the scratch database');

        // 0. Migration, twice ------------------------------------------------------------------------
        const sql = fs.readFileSync(MIGRATION, 'utf8');
        let migrationError = null;
        try {
            await pool.query(sql);
            await pool.query(sql);
        } catch (error) {
            migrationError = error.message;
        }
        check('0a migration runs twice without error', migrationError === null, migrationError || '');
        const [tables] = await pool.query(
            `SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME LIKE 'patient_health_%' ORDER BY TABLE_NAME`,
            [qaName]);
        check('0b three tables exist', show(tables.map((t) => t.name)) === show(['patient_health_bill_dismissals', 'patient_health_events', 'patient_health_reminders']), show(tables));

        // Only now load code that requires db.js: it gets the scratch pool.
        const stub = (rel, exports) => {
            const id = req.resolve('./' + rel);
            require.cache[id] = { id, filename: id, loaded: true, exports };
        };
        stub('db.js', pool);
        stub('realtime-sync.js', { broadcast() {}, broadcastBookingUpdate() {} });
        const { createPatientHealthEvents } = req('./services/PatientHealthEvents');
        const { createPatientGynCards } = req('./services/PatientGynCards');
        const { createHealthReminderJob } = req('./services/HealthReminderJob');
        const rules = req('./services/PatientHealthEventRules');
        const { loadVisitHealthEvents } = req('./routes/medical-records');

        const events = createPatientHealthEvents({ db: pool });
        const env = { GYN_CARDS_LIVE: 'true' };
        const cards = createPatientGynCards({ db: pool, env, events });

        // Synthetic data helpers ---------------------------------------------------------------------
        const adult = '1990-03-10';
        const patient = (id, birth = adult) => pool.query('INSERT INTO patients (id, full_name, birth_date) VALUES (?, ?, ?)', [id, 'QA ' + id, birth]);
        const staffAdd = (patientId, input, mrId = null) => events.create(patientId, input, { source: 'staff', actorId: 'qa-staff', mrId });
        const patientAdd = (patientId, input) => events.create(patientId, input, { source: 'patient', actorId: patientId });
        const rowOf = async (id) => {
            const [rows] = await pool.query('SELECT * FROM patient_health_events WHERE id = ?', [id]);
            return rows[0] || null;
        };
        const live = async (patientId) => {
            const [rows] = await pool.query('SELECT COUNT(*) AS n FROM patient_health_events WHERE patient_id = ? AND voided_at IS NULL', [patientId]);
            return Number(rows[0].n);
        };

        // 1. Create, update, void -------------------------------------------------------------------
        const P1 = 'QAHE01';
        await patient(P1);
        const s1 = await staffAdd(P1, { kind: 'skrining_serviks', event_date: daysAgo(40), detail: { method: 'pap', result: 'normal', note: 'NOTE-SECRET' } }, 'QAHEV01');
        const s1Row = await rowOf(s1.id);
        check('1a staff row: day date, mr_id kept, place null, created_by set',
            s1.event_date === daysAgo(40) && s1.date_precision === 'day' && s1.mr_id === 'QAHEV01' && s1.place === null
            && s1Row.created_by === 'qa-staff' && s1.detail.note === 'NOTE-SECRET', show(s1));
        const p1 = await patientAdd(P1, { kind: 'hpv_dosis', event_month: daysAgo(400).slice(0, 7), place: 'Puskesmas QA', detail: { dose_no: 1, planned_doses: 3 } });
        check('1b patient row: month-only stored as the 1st, precision month, no mr_id, place kept',
            p1.event_date === daysAgo(400).slice(0, 7) + '-01' && p1.date_precision === 'month' && p1.mr_id === null && p1.place === 'Puskesmas QA' && p1.source === 'patient', show(p1));
        check('1c future date refused (400)', (await rejects(staffAdd(P1, { kind: 'kb_kontrol', event_date: daysAgo(-3), detail: {} }), 400)) === true);
        check('1d patient cannot record kolposkopi (400)',
            (await rejects(patientAdd(P1, { kind: 'skrining_serviks', event_date: daysAgo(5), detail: { method: 'kolposkopi', result: 'normal' } }), 400)) === true);

        const updated = await events.update(p1.id, P1, { kind: 'hpv_dosis', event_month: daysAgo(380).slice(0, 7), place: 'RS QA', detail: { dose_no: 1, planned_doses: 2 } }, { source: 'patient', actorId: P1 });
        check('1e patient edits own row', updated.event_date === daysAgo(380).slice(0, 7) + '-01' && updated.place === 'RS QA' && updated.detail.planned_doses === 2, show(updated));

        const before = show(await rowOf(s1.id));
        const rf3Update = await rejects(events.update(s1.id, P1, { kind: 'skrining_serviks', event_date: daysAgo(1), detail: { method: 'iva', result: 'normal' } }, { source: 'patient', actorId: P1 }), 404);
        const rf3Void = await rejects(events.voidEvent(s1.id, P1, { source: 'patient', actorId: P1 }), 404);
        check('1f RF3 patient route on a staff row id: 404 on edit and void, row unchanged',
            rf3Update === true && rf3Void === true && show(await rowOf(s1.id)) === before, `${rf3Update} / ${rf3Void}`);
        const P1B = 'QAHE01B';
        await patient(P1B);
        check('1g another patient cannot edit this row (404)',
            (await rejects(events.update(p1.id, P1B, { kind: 'hpv_dosis', event_month: daysAgo(380).slice(0, 7), detail: { dose_no: 1, planned_doses: 2 } }, { source: 'patient', actorId: P1B }), 404)) === true);

        const p1b = await patientAdd(P1, { kind: 'kb_kontrol', event_date: daysAgo(10), detail: {} });
        await events.voidEvent(p1b.id, P1, { source: 'patient', actorId: P1, reason: '  dihapus pasien  ' });
        const voided = await rowOf(p1b.id);
        check('1h patient voids own row: voided_at, voided_by, trimmed reason', voided.voided_at && voided.voided_by === P1 && voided.void_reason === 'dihapus pasien', show(voided));
        check('1i voiding again: 409', (await rejects(events.voidEvent(p1b.id, P1, { source: 'patient', actorId: P1 }), 409)) === true);
        const listed = await events.listForPatient(P1);
        check('1j list: live rows only, newest first, detail parsed, date text',
            listed.length === 2 && listed[0].id === s1.id && typeof listed[0].detail === 'object' && /^\d{4}-\d{2}-\d{2}$/.test(listed[0].event_date), show(listed));

        // 2. Confirm (one transaction) ---------------------------------------------------------------
        const P2 = 'QAHE02';
        await patient(P2);
        const pc = await patientAdd(P2, { kind: 'skrining_serviks', event_date: daysAgo(30), place: 'Klinik lain', detail: { method: 'iva', result: 'tidak_tahu' } });
        check('2a confirm a tidak_tahu row without a result: 400', (await rejects(events.confirm(pc.id, P2, {}, { actorId: 'qa-dokter', mrId: 'QAHEV02' }), 400)) === true);
        check('2b failed confirm leaves the patient row live and adds nothing (rolled back)',
            (await live(P2)) === 1 && !(await rowOf(pc.id)).voided_at);
        const confirmed = await events.confirm(pc.id, P2, { detail: { result: 'normal' } }, { actorId: 'qa-dokter', mrId: 'QAHEV02' });
        const pcAfter = await rowOf(pc.id);
        check('2c confirm: new staff row with the visit mr_id and the picked result',
            confirmed.source === 'staff' && confirmed.mr_id === 'QAHEV02' && confirmed.detail.method === 'iva' && confirmed.detail.result === 'normal'
            && confirmed.event_date === daysAgo(30) && confirmed.place === null, show(confirmed));
        check('2d confirm: patient row voided with "Dikonfirmasi klinik"', pcAfter.voided_at && pcAfter.void_reason === 'Dikonfirmasi klinik' && pcAfter.voided_by === 'qa-dokter', show(pcAfter));
        check('2e confirm again: 404', (await rejects(events.confirm(pc.id, P2, { detail: { result: 'normal' } }, { actorId: 'qa-dokter' }), 404)) === true);
        check('2f confirm a staff row: 404', (await rejects(events.confirm(confirmed.id, P2, {}, { actorId: 'qa-dokter' }), 404)) === true);
        check('2g one live row after confirm', (await live(P2)) === 1);

        // 3. Bill suggestions ------------------------------------------------------------------------
        const P3 = 'QAHE03';
        await patient(P3);
        const D1 = daysAgo(20);
        const D2 = daysAgo(8);
        const [mainBill] = await pool.query(
            `INSERT INTO sunday_clinic_billings (mr_id, patient_id, subtotal, total, status, billing_data, accounting_date, created_at, updated_at)
             VALUES ('QAHEB1', ?, 0, 0, 'paid', '{}', ?, NOW(), NOW())`, [P3, D1]);
        const mainItem = async (billId, name) => {
            const [res] = await pool.query(
                `INSERT INTO sunday_clinic_billing_items (billing_id, item_type, item_code, item_name, quantity, price, total, item_data)
                 VALUES (?, 'tindakan', 'QA', ?, 1, 0, 0, '{}')`, [billId, name]);
            return res.insertId;
        };
        const iPasang = await mainItem(mainBill.insertId, 'Pasang IUD');
        const iPap = await mainItem(mainBill.insertId, 'Pap Smear');
        await mainItem(mainBill.insertId, 'Injeksi KB 3 bulan');
        await mainItem(mainBill.insertId, 'Konsultasi Dokter');
        const [draftBill] = await pool.query(
            `INSERT INTO sunday_clinic_billings (mr_id, patient_id, subtotal, total, status, billing_data, created_at, updated_at)
             VALUES ('QAHEB0', ?, 0, 0, 'draft', '{}', NOW(), NOW())`, [P3]);
        await mainItem(draftBill.insertId, 'IVA');
        const [addBill] = await pool.query(
            `INSERT INTO sunday_clinic_additional_billings
             (parent_billing_id, mr_id, patient_id, sequence_number, reference_number, subtotal, total, status, created_by, last_modified_by, last_modified_at, metadata, created_at)
             VALUES (?, 'QAHEB2', ?, 1, 'QAHEB2-T01', 0, 0, 'confirmed', 'qa', 'qa', NOW(), '{}', ?)`,
            [mainBill.insertId, P3, D2 + ' 10:00:00']);
        const [addItemRes] = await pool.query(
            `INSERT INTO sunday_clinic_additional_billing_items (additional_billing_id, item_type, item_code, item_name, quantity, price, total, item_data)
             VALUES (?, 'tindakan', 'QA', 'Lepas Pasang IUD', 1, 0, 0, '{}')`, [addBill.insertId]);
        const iLepasPasang = addItemRes.insertId;
        // Another patient's bill with a matching name never shows up.
        const P3X = 'QAHE03X';
        await patient(P3X);
        const [otherBill] = await pool.query(
            `INSERT INTO sunday_clinic_billings (mr_id, patient_id, subtotal, total, status, billing_data, created_at, updated_at)
             VALUES ('QAHEBX', ?, 0, 0, 'paid', '{}', NOW(), NOW())`, [P3X]);
        const iOther = await mainItem(otherBill.insertId, 'Pasang Implan');

        const sug1 = await events.billSuggestions(P3);
        const byItem = (list, table, id) => list.filter((s) => s.item_table === table && s.item_id === id);
        const pasangS = byItem(sug1, 'main', iPasang)[0];
        const papS = byItem(sug1, 'main', iPap)[0];
        const lpS = byItem(sug1, 'additional', iLepasPasang);
        check('3a three suggestions (Pasang IUD, Pap Smear, Lepas Pasang IUD); Injeksi KB, Konsultasi and the draft bill none',
            sug1.length === 3 && pasangS && papS && lpS.length === 1, show(sug1));
        check('3b main bill: date = accounting_date, mr_id = the bill visit',
            pasangS && pasangS.date === D1 && pasangS.mr_id === 'QAHEB1' && pasangS.suggestion.kind === 'kb_pasang' && pasangS.suggestion.detail.device_family === 'iud', show(pasangS));
        check('3c additional bill: date = DATE(created_at) when no accounting_date, mr_id = its visit',
            lpS[0] && lpS[0].date === D2 && lpS[0].mr_id === 'QAHEB2', show(lpS));
        check('3d RF4 Lepas Pasang IUD is one kb_lepas (replaced) suggestion with a kb_pasang "also", never a separate Pasang',
            lpS[0] && lpS[0].suggestion.kind === 'kb_lepas' && lpS[0].suggestion.detail.replaced === true
            && lpS[0].suggestion.also && lpS[0].suggestion.also.kind === 'kb_pasang', show(lpS));
        check('3e newest bill first', sug1[0].date === D2, show(sug1.map((s) => s.date)));
        check('3f another patient\'s bill is never suggested', !sug1.some((s) => s.mr_id === 'QAHEBX'), show(sug1));

        // A patient entry on the same day does not count; staff rows within +-1 day do.
        await patientAdd(P3, { kind: 'kb_pasang', event_date: D1, detail: { device: 'iud_tembaga' } });
        check('3g a patient entry on the bill day does not remove the suggestion', byItem(await events.billSuggestions(P3), 'main', iPasang).length === 1);
        await staffAdd(P3, { kind: 'kb_pasang', event_date: daysAgo(19), detail: { device: 'iud_tembaga' } }, 'QAHEB1');
        await staffAdd(P3, { kind: 'kb_lepas', event_date: daysAgo(9), detail: { replaced: true } }, 'QAHEB2');
        await staffAdd(P3, { kind: 'skrining_serviks', event_date: daysAgo(18), detail: { method: 'pap', result: 'belum_keluar' } }, 'QAHEB1');
        const sug2 = await events.billSuggestions(P3);
        check('3h staff rows 1 day after / before the bill satisfy Pasang and Lepas Pasang; 2 days after does not satisfy Pap',
            sug2.length === 1 && sug2[0].item_id === iPap && sug2[0].item_table === 'main', show(sug2));
        await events.dismiss(P3, 'main', iPap, 'qa-staff');
        await events.dismiss(P3, 'main', iPap, 'qa-staff');
        const [dis] = await pool.query('SELECT COUNT(*) AS n FROM patient_health_bill_dismissals WHERE patient_id = ?', [P3]);
        check('3i dismiss hides it; dismissing twice keeps one row', (await events.billSuggestions(P3)).length === 0 && Number(dis[0].n) === 1, show(dis));
        check('3j dismissing another patient\'s item: 404', (await rejects(events.dismiss(P3, 'main', iOther, 'qa-staff'), 404)) === true);
        check('3k dismissing with an unknown table: 404', (await rejects(events.dismiss(P3, 'other', iPap, 'qa-staff'), 404)) === true);

        // 4. Cards through PatientGynCards.getCards --------------------------------------------------
        const P4 = 'QAHE04';
        await patient(P4);
        // RF1: a month-only patient entry and a staff entry 3 weeks after its 1st are one event, staff shown.
        const base = daysAgo(90).slice(0, 7);
        const staffDay = `${base}-22`;
        await patientAdd(P4, { kind: 'skrining_serviks', event_month: base, detail: { method: 'pap', result: 'tidak_tahu' } });
        await staffAdd(P4, { kind: 'skrining_serviks', event_date: staffDay, detail: { method: 'pap', result: 'normal', note: 'NOTE-SECRET' } }, 'QAHEV04');
        // RF2: IUD removed and a new IUD fitted on the same day.
        await staffAdd(P4, { kind: 'kb_pasang', event_date: daysAgo(800), detail: { device: 'iud_tembaga' } }, 'QAHEV04A');
        await staffAdd(P4, { kind: 'kb_lepas', event_date: daysAgo(30), detail: { replaced: true } }, 'QAHEV04B');
        await staffAdd(P4, { kind: 'kb_pasang', event_date: daysAgo(30), detail: { device: 'iud_hormonal_52' } }, 'QAHEV04B');
        await patientAdd(P4, { kind: 'hpv_dosis', event_date: daysAgo(200), detail: { dose_no: 1, planned_doses: 3 } });
        const c4 = await cards.getCards(P4);
        check('4a cards answer carries screening, kb and hpv', c4.available === true && c4.screening && c4.kb && c4.hpv, show(c4));
        check('4b RF1 month-only patient entry + staff 3 weeks later: one event, the staff one',
            c4.screening && c4.screening.latest && c4.screening.latest.source === 'staff' && c4.screening.latest.date === staffDay
            && c4.screening.latest.result === 'normal', show(c4.screening));
        check('4c RF2 Lepas Pasang on one day: the new device is current, not "dilepas"',
            c4.kb && c4.kb.device && c4.kb.device.device === 'iud_hormonal_52' && c4.kb.removed === null, show(c4.kb));
        check('4d schedule approved (20 Dec 2026): screening next, IUD check and life ahead, HPV dose 2 overdue',
            c4.screening.next && c4.screening.next.state === 'upcoming'
            && c4.kb.check && c4.kb.check.state === 'upcoming' && c4.kb.life && c4.kb.life.state === 'upcoming'
            && c4.hpv.next && c4.hpv.next.dose_no === 2 && c4.hpv.next.state === 'overdue',
            show([c4.screening.next, c4.kb.check, c4.kb.life, c4.hpv.next]));
        check('4e HPV dose listed with its planned doses', c4.hpv.doses.length === 1 && c4.hpv.doses[0].dose_no === 1 && c4.hpv.planned === 3, show(c4.hpv));
        check('4f staff note never in the cards answer', !/NOTE-SECRET|"note"/.test(JSON.stringify(c4)), JSON.stringify(c4));
        const P4E = 'QAHE04E';
        await patient(P4E, daysAgo(40 * 365));
        const c4e = await cards.getCards(P4E);
        check('4g age 40 with nothing recorded: empty screening invitation, no KB card, no HPV card',
            c4e.screening && c4e.screening.empty === true && c4e.kb === null && c4e.hpv === null, show([c4e.screening, c4e.kb, c4e.hpv]));
        const P4P = 'QAHE04P';
        await patient(P4P);
        await pool.query(
            `INSERT INTO pregnancies (patient_id, sequence, source, hpht, status, created_by, updated_by)
             VALUES (?, 1, 'clinic', ?, 'ongoing', 'qa', 'qa')`, [P4P, daysAgo(100)]);
        await staffAdd(P4P, { kind: 'kb_kontrol', event_date: daysAgo(400), detail: {} });
        check('4h ongoing pregnancy: {available:false} only', show(await cards.getCards(P4P)) === '{"available":false}');

        // 5. Resume loader: only this visit's live rows of this patient ------------------------------
        const P5 = 'QAHE05';
        const P5X = 'QAHE05X';
        await patient(P5);
        await patient(P5X);
        const r1 = await staffAdd(P5, { kind: 'hpv_dosis', event_date: daysAgo(3), detail: { dose_no: 2, planned_doses: 3 } }, 'QAHEV05');
        const r2 = await staffAdd(P5, { kind: 'skrining_serviks', event_date: daysAgo(5), detail: { method: 'pap', result: 'normal' } }, 'QAHEV05');
        const r3 = await staffAdd(P5, { kind: 'kb_kontrol', event_date: daysAgo(4), detail: {} }, 'QAHEV05');
        await events.voidEvent(r3.id, P5, { source: 'staff', actorId: 'qa-dokter', reason: 'salah' });
        await staffAdd(P5, { kind: 'kb_kontrol', event_date: daysAgo(60), detail: {} }, 'QAHEV05OLD');
        await patientAdd(P5, { kind: 'kb_kontrol', event_date: daysAgo(3), detail: {} });
        await staffAdd(P5X, { kind: 'kb_kontrol', event_date: daysAgo(3), detail: {} }, 'QAHEV05');
        const visitRows = await loadVisitHealthEvents(P5, 'qahev05');
        check('5a resume loader: this patient, this visit, live rows only, oldest first (mr_id matched case-insensitively)',
            show(visitRows.map((r) => r.id)) === show([r2.id, r1.id]), show(visitRows.map((r) => [r.id, r.kind, r.mr_id])));
        check('5b resume rows have text dates and parsed detail',
            visitRows.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.event_date) && r.detail && typeof r.detail === 'object'), show(visitRows));
        check('5c resume loader without a visit id: empty', (await loadVisitHealthEvents(P5, null)).length === 0);

        // 6. Reminder job ----------------------------------------------------------------------------
        // The schedule is unapproved in code (cards give no dates), so the job gets a card source that
        // builds the same three cards with approved:true from the real rows. Everything else is real.
        const approvedCards = {
            availability: cards.availability,
            async getCards(patientId) {
                const baseCards = await cards.getCards(patientId);
                if (!baseCards.available) return baseCards;
                const list = await events.listForPatient(patientId);
                const age = await events.patientAge(patientId);
                const today = ymd(new Date());
                return {
                    ...baseCards,
                    screening: rules.screeningCard(list, { age, today, approved: true }) || null,
                    kb: rules.kbCard(list, { metodeKb: null, today, approved: true }) || null,
                    hpv: rules.hpvCard(list, { age, today, approved: true }) || null
                };
            }
        };
        const pushes = [];
        const push = { async sendToPatient(patientId, title, body) { pushes.push({ patientId, title, body }); } };
        const quiet = { info() {}, warn(msg, meta) { console.log('  (job warn) ' + msg + ' ' + show(meta)); } };
        const jobOn = (dayOffset) => createHealthReminderJob({
            db: pool,
            env: { GYN_REMINDERS_LIVE: 'true' },
            now: () => { const d = new Date(); d.setDate(d.getDate() + dayOffset); return d; },
            cards: approvedCards,
            events,
            push,
            logger: quiet,
            approved: true
        });
        const reminders = async (patientId) => {
            const [rows] = await pool.query(
                `SELECT reminder_key, DATE_FORMAT(due_date, '%Y-%m-%d') AS due_date, sent_at FROM patient_health_reminders WHERE patient_id = ? ORDER BY reminder_key`,
                [patientId]);
            return rows;
        };
        const notes = async (patientId) => {
            const [rows] = await pool.query('SELECT type, title, message, link FROM patient_notifications WHERE patient_id = ? ORDER BY id', [patientId]);
            return rows;
        };

        // Gates first: off unless GYN_REMINDERS_LIVE=true and approved.
        const off1 = await createHealthReminderJob({ db: pool, env: {}, cards: approvedCards, push, logger: quiet, approved: true }).run();
        const off2 = await createHealthReminderJob({ db: pool, env: { GYN_REMINDERS_LIVE: 'true' }, cards: approvedCards, push, logger: quiet }).run();
        check('6a job off without GYN_REMINDERS_LIVE, and off while the schedule is unapproved',
            off1.skipped === 'off' && off2.skipped === 'off' && pushes.length === 0, show([off1, off2]));

        // RF5: three items due in the next 30 days -> one per day, earliest first.
        const P6 = 'QAHE06';
        await patient(P6);
        await staffAdd(P6, { kind: 'kb_pasang', event_date: monthsAgo(12, 5), detail: { device: 'iud_tembaga' } });            // check due in ~5 days
        await staffAdd(P6, { kind: 'skrining_serviks', event_date: monthsAgo(36, 10), detail: { method: 'pap', result: 'normal' } }); // due in ~10 days
        await staffAdd(P6, { kind: 'hpv_dosis', event_date: monthsAgo(6, 20), detail: { dose_no: 1, planned_doses: 2 } });     // dose 2 in ~20 days
        // A past due date is recorded with sent_at NULL and never reminded.
        const P7 = 'QAHE07';
        await patient(P7);
        await staffAdd(P7, { kind: 'skrining_serviks', event_date: monthsAgo(36, -10), detail: { method: 'iva', result: 'normal' } });

        const due6 = rules.dueItems(await approvedCards.getCards(P6)).filter((i) => i.due_date <= daysAgo(-30));
        check('6b setup: three items due within 30 days (kb_kontrol, skrining, hpv_dosis_2); the IUD life date is years away',
            show(due6.map((i) => i.key).sort()) === show(['hpv_dosis_2', 'kb_kontrol', 'skrining']), show(due6));

        pushes.length = 0;
        await jobOn(0).run();
        const after1 = await reminders(P6);
        check('6c RF5 day 1: one reminder sent (the earliest, kb_kontrol), the other two have no row',
            after1.length === 1 && after1[0].reminder_key === 'kb_kontrol' && after1[0].sent_at !== null, show(after1));
        const n1 = await notes(P6);
        check('6d one portal notification of type reminder with the Kesehatan Saya link, and one push',
            n1.length === 1 && n1[0].type === 'reminder' && n1[0].link === '/kesehatan-saya.html' && pushes.filter((p) => p.patientId === P6).length === 1, show(n1));
        check('6e notification text names no result or note', !/normal|NOTE|pap|iva/i.test(n1[0].message), n1[0].message);
        await jobOn(1).run();
        const after2 = await reminders(P6);
        check('6f RF5 next daily run: the second item (skrining) sent, the third still has no row',
            after2.length === 2 && after2.some((r) => r.reminder_key === 'skrining' && r.sent_at !== null)
            && !after2.some((r) => r.reminder_key === 'hpv_dosis_2') && (await notes(P6)).length === 2, show(after2));
        await jobOn(2).run();
        const after3 = await reminders(P6);
        check('6g third daily run: the HPV dose sent; all three rows sent, none twice',
            after3.length === 3 && after3.every((r) => r.sent_at !== null) && (await notes(P6)).length === 3, show(after3));
        await jobOn(3).run();
        check('6h later run: no new notification', (await notes(P6)).length === 3 && pushes.filter((p) => p.patientId === P6).length === 3);

        const r7 = await reminders(P7);
        check('6i past due date: row recorded with sent_at NULL, no notification',
            r7.length === 1 && r7[0].reminder_key === 'skrining' && r7[0].sent_at === null && (await notes(P7)).length === 0, show(r7));

        // Two processes on the same day race for the same patient: the unique key lets one send.
        const P8 = 'QAHE08';
        await patient(P8);
        await staffAdd(P8, { kind: 'skrining_serviks', event_date: monthsAgo(36, 7), detail: { method: 'pap', result: 'normal' } });
        await Promise.all([jobOn(0).run(), jobOn(0).run()]);
        const r8 = await reminders(P8);
        check('6j two jobs at once: one reminder row, one notification', r8.length === 1 && (await notes(P8)).length === 1, show(r8));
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
