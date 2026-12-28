// POP-Q report - check on real MariaDB (run on the VPS as root):
//   node scripts/verify-popq-report-isolated.js [output.pdf]
// Copies table STRUCTURES only into a unique popq_qa_* database, runs the migration there, saves a synthetic
// examination and resume through the real MedicalRecordService and save effects, then drops that database
// (also on failure). R2 and push are replaced. Never reads or writes data in dibyaklinik.
const fs = require('fs');
const os = require('os');
const path = require('path');
const mysql = require('mysql2/promise');

const qaName = 'popq_qa_' + Date.now();
const socketPath = '/run/mysqld/mysqld.sock';
const TABLES = ['patients', 'sunday_clinic_records', 'medical_records', 'medical_record_revisions', 'patient_documents', 'patient_notifications', 'appointments', 'sunday_appointments'];
const DOCTOR = { id: 'UDZAQUCQWZ', name: 'dr. QA', role_id: 1 };

const signatures = fs.mkdtempSync(path.join(os.tmpdir(), 'popq-qa-'));
Object.assign(process.env, { NODE_ENV: 'test', POPQ_REPORT_LIVE: 'true', POPQ_REPORT_PATIENTS: 'QAPOPQ1' });
// A 1x1 image stands in for the signature; with an output path the real one is used.
fs.writeFileSync(path.join(signatures, 'UDZAQUCQWZ.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
if (!process.argv[2]) process.env.DOCTOR_SIGNATURE_DIR = signatures;

let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' :: ' + JSON.stringify(detail)}`); };
// Replaces a module before anything requires it, so the scratch database is the only one reachable.
const replace = (file, exports) => { const id = require.resolve(file); require.cache[id] = { id, filename: id, loaded: true, exports, children: [], paths: [] }; };

async function main() {
    const admin = await mysql.createConnection({ user: 'root', socketPath, multipleStatements: true });
    let pool;
    try {
        await admin.query(`CREATE DATABASE \`${qaName}\``);
        for (const table of TABLES) await admin.query(`CREATE TABLE \`${qaName}\`.\`${table}\` LIKE dibyaklinik.\`${table}\``);
        await admin.query(`USE \`${qaName}\``);
        const migration = fs.readFileSync(path.join(__dirname, '../migrations/20261229_popq_report_document.sql'), 'utf8');
        await admin.query(migration); await admin.query(migration);

        pool = mysql.createPool({ user: 'root', socketPath, database: qaName, timezone: '+07:00', connectionLimit: 5 });
        const uploads = [], notes = [];
        replace('../db', pool);
        replace('../services/r2Storage', { isR2Configured: () => true, uploadBuffer: async (key, body) => { uploads.push({ key, body }); } });
        replace('../routes/patient-notifications', { createPatientNotification: async note => { notes.push(note); } });
        replace('../services/sunday-clinic/queue', { updateQueueStatus: async () => {} });
        replace('../services/sunday-clinic/shared', { MEDIFY_SOAP_SYNC_SECTIONS: new Set(), sundayClinicMedifySyncQueue: {} });
        const records = require('../services/MedicalRecordService');
        const { mutateSundayClinicDocuments: mutateDocuments, afterSundayClinicSave } = require('../services/SundayClinicSaveEffects');

        await pool.query("INSERT INTO patients (id, full_name, birth_date) VALUES ('QAPOPQ1', 'Pasien QA', '1983-03-16'), ('QAPOPQ2', 'Pasien QA Dua', '1983-03-16')");
        await pool.query(`INSERT INTO sunday_clinic_records (mr_id, mr_category, mr_sequence, patient_id, appointment_id, folder_path, status, visit_location, created_at)
            VALUES ('QAP1', 'gyn_special', 1, 'QAPOPQ1', 1, 'qa/1', 'draft', 'klinik_private', '2026-12-29 00:30:00'),
                   ('QAP2', 'gyn_special', 2, 'QAPOPQ2', 2, 'qa/2', 'draft', 'klinik_private', '2026-12-29 10:00:00')`);
        const save = async (mrId, recordType, data, actor = DOCTOR) => {
            const [[row]] = await pool.query('SELECT id, version, record_data FROM medical_records WHERE mr_id = ? AND record_type = ?', [mrId, recordType]);
            const old = row && (typeof row.record_data === 'string' ? JSON.parse(row.record_data) : row.record_data);
            const result = row
                ? await records.patch({ id: row.id, mrId, recordType, ifMatch: `"${row.version}"`, actor, mutateDocuments,
                    changes: Object.keys(data).map(key => ({ path: `/${key}`, before: key in old ? old[key] : null, after: data[key], beforeExists: key in old })) })
                : await records.create({ mrId, recordType, data, actor, mutateDocuments });
            await afterSundayClinicSave(result, { user: actor });
            return result;
        };
        const docs = async mrId => (await pool.query("SELECT * FROM patient_documents WHERE mr_id = ? AND document_type = 'popq_report'", [mrId]))[0];
        const values = { Aa: 1, Ba: 2, C: -5, gh: 4, pb: 3, tvl: 10, Ap: -1, Bp: -1, D: -7 };
        const popq = { enabled: true, uterus: true, values };

        await save('QAP1', 'pemeriksaan_ginekologi', { content: 'QA', popq, saved_at: '1' });
        check('the examination alone publishes nothing', (await docs('QAP1')).length === 0);
        let result = await save('QAP1', 'resume_medis', { resume: 'Resume QA', saved_at: '1' });
        let [doc] = await docs('QAP1');
        check('resume saved: report published', result.popqReport === 'published' && doc && doc.status === 'published' && doc.patient_id === 'QAPOPQ1', { status: result.popqReport, doc });
        check('stored file is the uploaded PDF', doc && doc.file_path === uploads[0].key && uploads[0].body.subarray(0, 5).toString() === '%PDF-' && doc.file_size === uploads[0].body.length);
        check('one notification that names the report', notes.length === 1 && /POP-Q/.test(notes[0].message), notes);
        const [[resume]] = await pool.query("SELECT source_data, file_url FROM patient_documents WHERE mr_id = 'QAP1' AND document_type = 'resume_medis'");
        const titleOf = async mrId => (await pool.query("SELECT title FROM patient_documents WHERE mr_id = ? AND document_type = 'resume_medis'", [mrId]))[0][0].title;
        const [[visitRow]] = await pool.query("SELECT created_at FROM sunday_clinic_records WHERE mr_id = 'QAP1'");
        check('the title shows the visit, not the moment of saving', (await titleOf('QAP1')) === 'Resume Medis - Pasien QA - 29/12/2026', { title: await titleOf('QAP1'), visitRow });
        check('the resume document itself is unchanged', resume && !resume.file_url && JSON.parse(resume.source_data).content === 'Resume QA', resume);
        if (process.argv[2]) fs.writeFileSync(process.argv[2], uploads[0].body);

        await save('QAP1', 'pemeriksaan_ginekologi', { record_datetime: '2026-12-29T00:30', record_date: '2026-12-29', record_time: '00:30' }, { id: 'claude-assistant', name: 'dr. QA' });
        await save('QAP1', 'resume_medis', { resume: 'Resume QA 1b', saved_at: '1b' });
        const dated = JSON.parse((await docs('QAP1'))[0].source_data);
        check('only the examination date corrected by someone else: still signed', dated.signed === true && dated.examVersion === 2, dated);

        await save('QAP1', 'pemeriksaan_ginekologi', { popq: { ...popq, values: { ...values, Ba: 3 } }, saved_at: '2' }, { id: 'BIDANQA001', name: 'Bidan QA', role_id: 22 });
        await save('QAP1', 'resume_medis', { resume: 'Resume QA 2', saved_at: '2' });
        const again = await docs('QAP1');
        const source = again[0] && JSON.parse(again[0].source_data);
        check('saved again: one report, new values', again.length === 1 && again[0].id !== doc.id && source.values.Ba === 3, again);
        check('changed by a midwife: not signed', source && source.signed === false, source);

        await save('QAP1', 'pemeriksaan_ginekologi', { popq: { ...popq, enabled: false }, saved_at: '3' });
        result = await save('QAP1', 'resume_medis', { resume: 'Resume QA 3', saved_at: '3' });
        check('POP-Q unticked: report removed', result.popqReport === 'none' && (await docs('QAP1')).length === 0, result.popqReport);

        await save('QAP1', 'pemeriksaan_ginekologi', { popq, saved_at: '4' });
        await save('QAP1', 'resume_medis', { resume: 'Resume QA 4', saved_at: '4' });
        const [[row]] = await pool.query("SELECT version FROM medical_records WHERE mr_id = 'QAP1' AND record_type = 'resume_medis'");
        const before = (await docs('QAP1')).length;
        await records.reset({ mrId: 'QAP1', patientId: 'QAPOPQ1', recordType: 'resume_medis', ifMatch: `"${row.version}"`, actor: DOCTOR });
        check('resume reset removes the report too', before === 1 && (await docs('QAP1')).length === 0);

        await save('QAP2', 'pemeriksaan_ginekologi', { content: '', popq, saved_at: '1' });
        result = await save('QAP2', 'resume_medis', { resume: 'Resume QA', saved_at: '1' });
        check('the title keeps the time of the visit', (await titleOf('QAP2')) === 'Resume Medis - Pasien QA Dua - 29/12/2026 10.00', await titleOf('QAP2'));
        await save('QAP2', 'usg', { record_datetime: '2026-12-29T10:12' });
        await save('QAP2', 'resume_medis', { resume: 'Resume QA later', saved_at: '2' });
        check('the time of the examination wins', (await titleOf('QAP2')) === 'Resume Medis - Pasien QA Dua - 29/12/2026 10.12', await titleOf('QAP2'));
        await pool.query("UPDATE sunday_clinic_records SET created_at = '2026-12-20 10:00:00', finalized_at = '2026-12-29 11:00:00' WHERE mr_id = 'QAP2'");
        await pool.query("INSERT INTO sunday_appointments (id, patient_id, patient_name, patient_phone, appointment_date, chief_complaint) VALUES (2, 'QAPOPQ2', 'QA', '0', '2026-12-29', 'QA')");
        await save('QAP2', 'resume_medis', { resume: 'Resume QA later still', saved_at: '3' });
        check('opened before the appointment: the day of the appointment', (await titleOf('QAP2')) === 'Resume Medis - Pasien QA Dua - 29/12/2026 10.12', await titleOf('QAP2'));
        check('outside the pilot: saved, nothing sent', result.popqReport === 'not_open' && (await docs('QAP2')).length === 0, result.popqReport);
    } finally {
        if (pool) await pool.end();
        if (/^popq_qa_\d+$/.test(qaName)) await admin.query(`DROP DATABASE IF EXISTS \`${qaName}\``);
        await admin.end();
        fs.rmSync(signatures, { recursive: true, force: true });
    }
}
main().catch(error => { failed += 1; console.error('FAIL', error); }).finally(() => { console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0); });
