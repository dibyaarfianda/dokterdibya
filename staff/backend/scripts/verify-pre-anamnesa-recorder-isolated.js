// Automatic anamnesa from "Siapkan Kunjungan" — explicit opt-in check on real MariaDB (run on the VPS as root).
// Copies schemas only (CREATE TABLE ... LIKE dibyaklinik.*), writes synthetic data exclusively to a unique
// codex_preanam_qa_* database, then drops it. Only db.js and the realtime broadcast are replaced.
const path = require('path');
const assert = require('assert');
process.env.JWT_SECRET ||= 'codex-preanam-qa-only';
const root = path.resolve(__dirname, '..');
const mysql = require('mysql2/promise');
const SCRATCH = /^codex_preanam_qa_\d+$/;
const qaName = 'codex_preanam_qa_' + Date.now();
const tables = ['patients', 'sunday_appointments', 'sunday_clinic_records', 'patient_pre_anamnesa', 'medical_records',
    'medical_record_revisions', 'pregnancies', 'pregnancy_outcomes', 'birth_congratulations'];
const stub = (rel, exports) => { const id = require.resolve(path.join(root, rel)); require.cache[id] = { id, filename: id, loaded: true, exports }; };

(async () => {
    const admin = await mysql.createConnection({ user: 'root', socketPath: '/run/mysqld/mysqld.sock' });
    let pool; let failed = 0;
    const check = async (name, fn) => { try { await fn(); console.log('PASS ' + name); } catch (e) { failed += 1; console.log('FAIL ' + name + ' -- ' + e.message); } };
    try {
        await admin.query(`CREATE DATABASE \`${qaName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
        for (const t of tables) await admin.query(`CREATE TABLE \`${qaName}\`.\`${t}\` LIKE dibyaklinik.\`${t}\``);
        pool = mysql.createPool({ user: 'root', socketPath: '/run/mysqld/mysqld.sock', database: qaName, timezone: '+07:00' });
        const [[current]] = await pool.query('SELECT DATABASE() AS name');
        assert(SCRATCH.test(current.name), 'not a scratch database');
        stub('db.js', pool);
        stub('realtime-sync.js', { broadcast() {}, broadcastBookingUpdate() {} });
        const { getPreAnamnesaRecorder, RECORDER_NAME } = require(path.join(root, 'services/PreAnamnesaRecorder'));
        const recorder = getPreAnamnesaRecorder();
        const days = n => { const d = new Date(); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

        const visit = async (n, category, complaints, answers, story = '') => {
            const patientId = 'QA' + n; const mrId = 'DRD9' + n; const appointmentId = 900 + n;
            await pool.query('INSERT INTO patients (id, full_name) VALUES (?, ?)', [patientId, 'QA ' + n]);
            await pool.query(`INSERT INTO sunday_clinic_records (mr_id, mr_category, mr_sequence, patient_id, appointment_id, folder_path, status)
                VALUES (?, ?, ?, ?, ?, ?, 'draft')`, [mrId, category, 900 + n, patientId, appointmentId, 'qa/' + mrId]);
            await pool.query(`INSERT INTO patient_pre_anamnesa (patient_id, appointment_id, category, complaints, answers, story, status, submitted_at)
                VALUES (?, ?, ?, ?, ?, ?, 'submitted', NOW())`, [patientId, appointmentId, category, JSON.stringify(complaints), JSON.stringify(answers), story]);
            return { appointmentId, mrId, patientId, visitCategory: category };
        };
        const load = async v => {
            const [rows] = await pool.query("SELECT * FROM medical_records WHERE mr_id = ? AND record_type = 'anamnesa'", [v.mrId]);
            return rows.map(r => ({ ...r, data: JSON.parse(r.record_data) }));
        };

        const v1 = await visit(1, 'obstetri', ['mual_muntah', 'cerita'], {
            sejak: '1_3_hari', hpht: days(100), gravida: 3, para: 1, abortus: 1, anak_hidup: 1, ektopik: 'tidak', alergi_obat: 'Amoxicillin',
            kehamilan_sebelumnya: [{ outcome: 'abortus', year: 2020, kuretase: 'ya' }, { outcome: 'lahir_hidup', year: 2023, term: 'aterm', delivery_method: 'sesar', babies: [{ weight_g: 3000, sex: 'P' }] }]
        }, 'Saya mual terus sejak kemarin');
        await check('obstetri: saved as the system with answers, story, HPHT', async () => {
            assert.strictEqual(await recorder.recordVisit(v1), 'saved');
            const [row, ...rest] = await load(v1);
            assert.strictEqual(rest.length, 0);
            assert.strictEqual(row.doctor_name, RECORDER_NAME);
            assert.strictEqual(row.data.hpht, days(100));
            assert.strictEqual(row.data.usia_kehamilan, '14 minggu 2 hari');
            assert.strictEqual(row.data.alergi_obat, 'Amoxicillin');
            assert.match(row.data.keluhan_utama, /Saya mual terus/);
            assert.deepStrictEqual([row.data.gravida, row.data.para, row.data.abortus, row.data.anak_hidup], ['3', '1', '1', '1']);
            assert.strictEqual(row.data.riwayat_persalinan.length, 2);
        });
        await check('obstetri: ongoing pregnancy created and linked, two external ones', async () => {
            const [rows] = await pool.query('SELECT id, source, status, outcome, delivery_method FROM pregnancies WHERE patient_id = ? ORDER BY id', [v1.patientId]);
            assert.strictEqual(rows.filter(r => r.source === 'external' && r.status === 'ended').length, 2);
            const ongoing = rows.filter(r => r.status === 'ongoing');
            assert.strictEqual(ongoing.length, 1);
            const [[rec]] = await pool.query('SELECT pregnancy_id FROM sunday_clinic_records WHERE mr_id = ?', [v1.mrId]);
            assert.strictEqual(rec.pregnancy_id, ongoing[0].id);
        });
        await check('audit trail names the system actor', async () => {
            const [rows] = await pool.query('SELECT DISTINCT actor_id FROM medical_record_revisions WHERE mr_id = ?', [v1.mrId]);
            assert.deepStrictEqual(rows.map(r => r.actor_id), ['system-pre-anamnesa']);
        });
        await check('pressing Periksa again changes nothing', async () => {
            const before = JSON.stringify(await load(v1));
            assert.strictEqual(await recorder.recordVisit(v1), 'exists');
            assert.strictEqual(JSON.stringify(await load(v1)), before);
        });
        await check('category change rewrites it for the gyn form', async () => {
            assert.strictEqual(await recorder.recordVisit({ ...v1, visitCategory: 'gyn_repro', rebuild: true }), 'rebuilt');
            const [row] = await load(v1);
            assert('siklus_mens' in row.data && !('riwayat_persalinan' in row.data));
        });
        await check('staff saved it: a category change leaves it alone', async () => {
            await pool.query("UPDATE medical_records SET doctor_name = 'dr. Dibya' WHERE mr_id = ?", [v1.mrId]);
            assert.strictEqual(await recorder.recordVisit({ ...v1, rebuild: true }), 'exists');
        });
        for (const [n, cat] of [[2, 'gyn_repro'], [3, 'gyn_special']]) {
            const v = await visit(n, cat, ['lainnya'], { lainnya_detail: 'Perut sebah', hpht: 'lupa' });
            await check(`${cat}: saved, no pregnancy rows`, async () => {
                assert.strictEqual(await recorder.recordVisit(v), 'saved');
                const [row] = await load(v);
                assert.strictEqual(row.data.keluhan_utama, 'Perut sebah');
                assert.match(row.data.catatan, /pasien lupa/);
                const [[c]] = await pool.query('SELECT COUNT(*) n FROM pregnancies WHERE patient_id = ?', [v.patientId]);
                assert.strictEqual(Number(c.n), 0);
            });
        }
    } finally {
        if (pool) await pool.end();
        if (SCRATCH.test(qaName)) await admin.query(`DROP DATABASE IF EXISTS \`${qaName}\``);
        await admin.end();
    }
    console.log(failed ? `${failed} FAILED` : 'ALL PASS');
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e.message); process.exit(1); });
