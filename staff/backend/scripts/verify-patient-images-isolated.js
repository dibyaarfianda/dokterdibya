// Buat Gambar stage 1 - check on real MariaDB (run on the VPS as root):
//   node scripts/verify-patient-images-isolated.js
// Runs migrations/20261225_patient_images.sql TWICE in a unique patient_images_qa_* database that it
// creates itself, drives the real PatientImageService there with a fake AI, provider and storage, then
// drops that database (also on failure). Never touches dibyaklinik, calls no AI and costs nothing.
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { createPatientImageService } = require('../services/PatientImageService');

const qaName = 'patient_images_qa_' + Date.now();
if (!/^patient_images_qa_\d+$/.test(qaName)) throw new Error('unsafe QA database name');
const socketPath = '/run/mysqld/mysqld.sock';
const quiet = { info() {}, warn() {}, error: console.error };
let failed = 0;
function check(name, ok, detail = '') {
    if (!ok) failed += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' :: ' + JSON.stringify(detail)}`);
}
const code = (promise) => promise.then(() => 'no error', (error) => error.code || error.message);

(async () => {
    const admin = await mysql.createConnection({ user: 'root', socketPath, multipleStatements: true });
    let pool;
    let created = false;
    try {
        await admin.query('CREATE DATABASE `' + qaName + '` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
        created = true;
        await admin.query('USE `' + qaName + '`');
        const migration = fs.readFileSync(path.join(__dirname, '../migrations/20261225_patient_images.sql'), 'utf8');
        await admin.query(migration);
        await admin.query(migration);
        check('migration runs twice', true);

        pool = mysql.createPool({ user: 'root', socketPath, database: qaName, connectionLimit: 5 });
        const files = new Map();
        const answer = {
            checklist: ['x'], status: 'ok',
            people: [{ role: 'baby', position: 'in the centre', outfit: 'a romper', look: 'round cheeks', pose: 'sitting', expression: 'a smile' }],
            props: 'none', scene: 'a park', framing: 'full body', style: 'soft 3D cartoon illustration', ringkasan: 'Bayi di taman.'
        };
        let calls = 0;
        let broken = false;
        const service = createPatientImageService({
            db: pool,
            ai: { translate: async () => answer, inspect: async () => true },
            provider: {
                generate: async () => {
                    calls += 1;
                    if (broken) throw Object.assign(new Error('x'), { code: 'provider_error' });
                    return Buffer.from('JPEG');
                }
            },
            storage: {
                uploadBuffer: async (key, body) => files.set(key, body),
                getFileBuffer: async (key) => files.get(key),
                deleteFile: async (key) => files.delete(key)
            },
            env: {
                PATIENT_IMAGE_LIVE: 'true', PATIENT_IMAGE_TRANSLATE_LIVE: 'true', PATIENT_IMAGE_PATIENTS: 'QA1,QA2,QA3',
                OPENROUTER_API_KEY: 'x', BYTEPLUS_ARK_API_KEY: 'x', PATIENT_IMAGE_DAILY_LIMIT: '100'
            },
            logger: quiet
        });
        const ask = async (patient) => (await service.translate(patient, { text: 'bayi pakai baju beruang' })).id;

        const first = await ask('QA1');
        await Promise.all([service.start('QA1', first), service.start('QA1', first)]);
        await service.running;
        check('two taps, one call', calls === 1, calls);
        check('picture done', (await service.get('QA1', first)).status === 'done');
        check('file comes back', (await service.file('QA1', first)).toString() === 'JPEG');
        check('other patient refused', await code(service.file('QA2', first)) === 'NOT_FOUND');
        check('remaining 4', (await service.status('QA1')).remaining === 4, await service.status('QA1'));
        check('list has one', (await service.list('QA1')).length === 1);

        for (let i = 0; i < 4; i += 1) {
            await service.start('QA1', await ask('QA1'));
            await service.running;
        }
        check('sixth picture refused', await code(service.start('QA1', await ask('QA1'))) === 'IMAGE_LIMIT');

        await pool.query("UPDATE patient_image_requests SET created_at = NOW() - INTERVAL 1 DAY, started_at = started_at - INTERVAL 1 DAY WHERE patient_id = 'QA1'");
        check('limit is per day', (await service.status('QA1')).remaining === 5, await service.status('QA1'));

        broken = true;
        for (let i = 0; i < 3; i += 1) {
            await service.start('QA2', await ask('QA2'));
            await service.running;
        }
        check('fourth try after three failures refused', await code(service.start('QA2', await ask('QA2'))) === 'FAILURE_LIMIT');
        broken = false;

        const cut = await ask('QA3');
        await pool.query("UPDATE patient_image_requests SET status = 'generating', started_at = NOW() - INTERVAL 6 MINUTE WHERE id = ?", [cut]);
        await service.start('QA3', await ask('QA3'));
        await service.running;
        check('a cut-off picture is closed', (await service.get('QA3', cut)).status === 'failed');
        for (let i = 0; i < 13; i += 1) await ask('QA3');
        check('sixteenth translation refused', await code(ask('QA3')) === 'TRANSLATION_LIMIT');

        const [[text]] = await pool.query("SELECT COUNT(*) AS n FROM patient_image_requests WHERE CONCAT_WS(' ', summary, fields, prompt) LIKE '%beruang%'");
        check('patient text not stored', Number(text.n) === 0, text);
    } catch (error) {
        check('unexpected error', false, error.message);
    } finally {
        if (pool) await pool.end();
        if (created) await admin.query('DROP DATABASE `' + qaName + '`');
        await admin.end();
    }
    console.log(failed ? `${failed} FAILED` : 'ALL OK');
    process.exitCode = failed ? 1 : 0;
})();
