// NIK pasien - check on real MariaDB (run on the VPS as root):
//   node scripts/verify-patient-identity-isolated.js
// Copies table STRUCTURES only (CREATE TABLE ... LIKE dibyaklinik.*) into a unique patient_nik_qa_* database,
// runs migrations/20261230_patient_identities.sql there TWICE, writes invented patients, calls the real
// PatientIdentity service and the merge transfer, then drops that database (also on failure).
// Never reads or writes data in dibyaklinik.
const fs = require('fs');
const path = require('path');
const Module = require('module');

const root = path.resolve(__dirname, '..');
const mysql = Module.createRequire(root + '/package.json')('mysql2/promise');
const { createPatientIdentity } = require('../services/PatientIdentity');
const { PatientMergeService } = require('../services/PatientMergeService');

const qaName = 'patient_nik_qa_' + Date.now();
if (!/^patient_nik_qa_\d+$/.test(qaName)) process.exit(1);
const socketPath = '/run/mysqld/mysqld.sock';
const NIK = '3506014507900001'; // invented
const OTHER = '3506014507900002';

let failed = 0;
let passed = 0;
function check(name, ok, detail = '') {
    if (ok) passed += 1; else failed += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : ' :: ' + detail}`);
}
const refused = async (work) => { try { await work(); return null; } catch (error) { return error.code || error.message; } };

async function main() {
    const admin = await mysql.createConnection({ user: 'root', socketPath, multipleStatements: true });
    let pool = null;
    await admin.query('CREATE DATABASE `' + qaName + '`');
    try {
        for (const table of ['patients', 'patient_review_accounts']) {
            await admin.query(`CREATE TABLE \`${qaName}\`.\`${table}\` LIKE dibyaklinik.\`${table}\``);
        }
        await admin.query('USE `' + qaName + '`');
        const sql = fs.readFileSync(path.join(root, 'migrations/20261230_patient_identities.sql'), 'utf8');
        await admin.query(sql);
        await admin.query(sql);
        check('migration runs twice', true);

        pool = mysql.createPool({ user: 'root', socketPath, database: qaName, timezone: '+07:00', connectionLimit: 6 });
        const patient = (id, name, birth) => pool.query('INSERT INTO patients (id, full_name, birth_date) VALUES (?, ?, ?)', [id, name, birth]);
        await patient('QA1', 'Sari Contoh', '1990-07-05');
        await patient('QA2', 'Dewi Contoh', null);
        await patient('QA3', 'Sari Contoh', '1990-07-05');
        const env = { PATIENT_NIK_LIVE: 'true', PATIENT_NIK_BOOKING_LIVE: 'true' };
        const svc = createPatientIdentity({ db: pool, env, reviewAccounts: { findReviewRow: async () => null } });
        const row = async (id) => (await pool.query('SELECT * FROM patient_identities WHERE patient_id = ?', [id]))[0][0];

        check('booking blocked without NIK', await svc.bookingBlocked('QA1') === true);
        const view = await svc.saveByPatient('QA1', { nik: '3506 0145 0790 0001' });
        check('saved and masked', view.complete && view.nik_masked === '3506********0001' && view.birth_date === '1990-07-05', JSON.stringify(view));
        check('booking open with NIK', await svc.bookingBlocked('QA1') === false);
        check('stored as 16 digits', (await row('QA1')).nik === NIK);

        check('birth date asked', await refused(() => svc.saveByPatient('QA2', { nik: OTHER })) === 'INVALID_IDENTITY');
        check('refusal wrote nothing', !(await row('QA2')));
        await svc.saveByPatient('QA2', { nik: OTHER, birth_date: '1990-07-05' });
        const [[born]] = await pool.query("SELECT DATE_FORMAT(birth_date, '%Y-%m-%d') AS d, age FROM patients WHERE id = 'QA2'");
        check('birth date and age saved', born.d === '1990-07-05' && Number(born.age) >= 36, JSON.stringify(born));

        await svc.saveByPatient('QA3', { nik: NIK });
        check('same NIK on two accounts is allowed and shown to staff', (await svc.getForStaff('QA1')).duplicate_patient_ids.join() === 'QA3');
        const done = await svc.setCheck('QA1', 'ktp', 'Bidan QA');
        check('KTP check is current', done.checked && done.checked_by === 'Bidan QA' && done.check_method === 'ktp', JSON.stringify(done));
        await pool.query("UPDATE patients SET full_name = 'Nama Lain' WHERE id = 'QA1'");
        check('check is outdated after a name change', (await svc.getForStaff('QA1')).checked === false);
        await pool.query("UPDATE patients SET full_name = 'Sari Contoh' WHERE id = 'QA1'");
        for (const nik of [OTHER, NIK, OTHER]) await svc.saveByPatient('QA1', { nik });
        check('a changed NIK is unchecked', (await svc.getForStaff('QA1')).checked === false);
        check('fourth change today refused', await refused(() => svc.saveByPatient('QA1', { nik: NIK })) === 'TOO_MANY_CHANGES');
        const byStaff = await svc.saveByStaff('QA1', { nik: NIK }, 'Admin QA');
        check('staff may still change it', byStaff.entered_by_staff === 'Admin QA' && await svc.reveal('QA1') === NIK);

        await svc.setCheck('QA3', 'kk', 'Bidan QA');
        await patient('QA6', 'Kosong', null);
        const statuses = Object.fromEntries(await svc.statusesFor(['QA1', 'QA3', 'QA6']));
        check('status for the patient list', statuses.QA1 === 'belum_dicek' && statuses.QA3 === 'dicek' && statuses.QA6 === 'kosong', JSON.stringify(statuses));

        await patient('QA4', 'Baru', '1995-01-01');
        const both = await Promise.allSettled([svc.saveByPatient('QA4', { nik: NIK }), svc.saveByPatient('QA4', { nik: OTHER })]);
        check('two saves at once: no error, one row', both.every(r => r.status === 'fulfilled') && !!(await row('QA4')),
            JSON.stringify(both.map(r => r.reason && r.reason.code)));

        // Merge: "Tidak punya NIK" on the kept account does not win over a real NIK.
        await patient('QA5', 'Utama', '1995-01-01');
        await svc.saveByPatient('QA5', { owner: 'none', no_nik_reason: 'belum_terbit' });
        const conn = await pool.getConnection();
        try {
            await conn.beginTransaction();
            await new PatientMergeService(pool).transferDirectPatientTables(conn, 'QA5', ['QA3'], 'Utama');
            await conn.commit();
        } finally {
            conn.release();
        }
        check('merge keeps the real NIK', (await row('QA5')).nik === NIK && !(await row('QA3')));
    } finally {
        if (pool) await pool.end();
        await admin.query('DROP DATABASE IF EXISTS `' + qaName + '`');
        await admin.end();
    }
    console.log(`${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
}
main().catch((error) => { console.error('FAIL', error.message); process.exit(1); });
