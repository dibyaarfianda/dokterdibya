'use strict';

const express = require('express');
const request = require('supertest');
const sharp = require('sharp');
const fs = require('fs');
const path = require('path');
const { createPatientImageService } = require('../../services/PatientImageService');
const { createPatientImagesRouter } = require('../../routes/patient-images');
const { isPatientAllowedRoute } = require('../../security/patientRouteAccess');

const env = {
    PATIENT_IMAGE_LIVE: 'true', PATIENT_IMAGE_TRANSLATE_LIVE: 'true', PATIENT_IMAGE_PATIENTS: 'P1,P2',
    OPENROUTER_API_KEY: 'a', BYTEPLUS_ARK_API_KEY: 'b'
};
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
const fields = {
    checklist: ['x'], status: 'ok',
    people: [{ role: 'baby', position: 'in the centre', outfit: 'a romper', look: 'round cheeks', pose: 'sitting', expression: 'a smile' }],
    props: 'none', scene: 'a park', framing: 'full body', style: 'soft 3D cartoon illustration', ringkasan: 'Bayi di taman.'
};

// Small stand-in for the table; every row is "today". It fails on a query it does not know.
function fakeDb() {
    const rows = [];
    let queue = Promise.resolve();
    let release = null;
    const find = (id, patientId) => rows.filter((r) => r.id === Number(id) && (patientId === undefined || r.patient_id === patientId));
    async function query(sql, p = []) {
        const s = sql.replace(/\s+/g, ' ').trim();
        if (s.includes('GET_LOCK')) {
            const before = queue;
            queue = new Promise((resolve) => { release = resolve; });
            const mine = release;
            await before;
            release = mine;
            return [[{ acquired: 1 }]];
        }
        if (s.includes('RELEASE_LOCK')) { release(); return [[]]; }
        if (s.startsWith('INSERT')) {
            rows.push({ id: rows.length + 1, patient_id: p[0], has_reference: p[1], status: 'translating', created_at: '2026-12-25' });
            return [{ insertId: rows.length }];
        }
        if (s.includes("error_code = 'interrupted'")) {
            rows.filter((r) => r.patient_id === p[0] && r.status === 'generating' && r.stale)
                .forEach((r) => Object.assign(r, { status: 'failed', error_code: 'interrupted' }));
            return [{}];
        }
        if (s.includes('AS translations')) {
            const own = rows.filter((r) => r.patient_id === p[0]);
            return [[{
                translations: own.length,
                images: own.filter((r) => r.started && ['generating', 'done'].includes(r.status)).length,
                failures: own.filter((r) => r.started && r.status === 'failed').length,
                running: own.filter((r) => r.status === 'generating').length
            }]];
        }
        if (s.startsWith('SELECT COUNT(*) AS n')) return [[{ n: rows.filter((r) => r.started).length }]];
        if (s.startsWith('SELECT id, status, prompt')) return [find(...p)];
        if (s.startsWith('SELECT r2_key')) return [find(...p).filter((r) => r.status === 'done')];
        if (s.includes('ORDER BY id DESC')) return [rows.filter((r) => r.patient_id === p[0] && ['generating', 'done'].includes(r.status)).reverse()];
        if (s.startsWith('SELECT id, status, summary')) {
            return [find(...p).filter((r) => ['translated', 'generating', 'done', 'failed'].includes(r.status))];
        }
        if (s.includes("status = 'generating', started_at = NOW()")) { Object.assign(find(p[0])[0], { status: 'generating', started: true }); return [{}]; }
        if (s.includes("status = 'translate_failed'")) { Object.assign(find(p[1])[0], { status: 'translate_failed', error_code: p[0] }); return [{}]; }
        if (s.startsWith('UPDATE patient_image_requests SET status = ?, summary')) {
            Object.assign(find(p[4])[0], { status: p[0], summary: p[1], fields: p[2], prompt: p[3] });
            return [{}];
        }
        const open = () => find(p[p.length - 1]).filter((r) => r.status === 'generating');
        if (s.includes("status = 'done', r2_key")) {
            const hit = open(); hit.forEach((r) => Object.assign(r, { status: 'done', r2_key: p[0], bytes: p[1] }));
            return [{ affectedRows: hit.length }];
        }
        if (s.includes("status = 'failed', error_code = ?")) {
            const hit = open(); hit.forEach((r) => Object.assign(r, { status: 'failed', error_code: p[0] }));
            return [{ affectedRows: hit.length }];
        }
        throw new Error(`unknown query: ${s}`);
    }
    return { rows, query, getConnection: async () => ({ query, release() {} }) };
}

function setup(over = {}) {
    const db = fakeDb();
    const files = new Map();
    const ai = { translate: jest.fn(async () => fields), inspect: jest.fn(async () => true), ...over.ai };
    const provider = { generate: jest.fn(async () => Buffer.from('JPEG')), ...over.provider };
    const storage = {
        uploadBuffer: jest.fn(async (key, body) => { files.set(key, body); }),
        getFileBuffer: jest.fn(async (key) => files.get(key)),
        deleteFile: jest.fn(async (key) => { files.delete(key); }),
        ...over.storage
    };
    const settings = { ...env, ...over.env };
    const service = createPatientImageService({ db, ai, provider, storage, env: settings, logger });
    const app = express();
    app.use('/api/patient/images', createPatientImagesRouter({
        service, env: settings, logger,
        verifyPatientToken: (req, _res, next) => { req.patient = { id: req.headers['x-patient'] || 'P1' }; next(); }
    }));
    const as = (patient) => ({
        get: (url) => request(app).get(`/api/patient/images${url}`).set('x-patient', patient),
        post: (url) => request(app).post(`/api/patient/images${url}`).set('x-patient', patient)
    });
    const translate = async (patient = 'P1') => (await as(patient).post('/translate').field('text', 'bayi pakai baju beruang')).body.data;
    return { db, files, ai, provider, storage, service, as, translate };
}

test('translate, make, look and download', async () => {
    const t = setup();
    const data = await t.translate();
    expect(data).toEqual({ id: 1, status: 'ok', summary: 'Bayi di taman.' });
    const started = await t.as('P1').post('/1/generate');
    expect(started.status).toBe(202);
    await t.service.running;
    expect((await t.as('P1').get('/1')).body.data).toMatchObject({ id: 1, status: 'done' });
    const file = await t.as('P1').get('/1/file');
    expect(file.headers['content-type']).toBe('image/jpeg');
    expect(file.headers['cache-control']).toContain('no-store');
    expect(file.body.toString()).toBe('JPEG');
    expect([...t.files.keys()][0]).toMatch(/^patient-images\/1-[0-9a-f]{24}\.jpg$/);
    expect(t.provider.generate.mock.calls[0][0]).toContain('fully dressed in a romper');
    expect((await t.as('P1').get('/status')).body).toEqual({ success: true, available: true, remaining: 4, per_day: 5 });
    expect((await t.as('P1').get('/')).body.data).toHaveLength(1);
});

test('the patient text is not stored', async () => {
    const t = setup();
    await t.translate();
    expect(JSON.stringify(t.db.rows)).not.toContain('beruang');
});

test('an account outside the list reaches nothing', async () => {
    const t = setup();
    expect((await t.as('P9').get('/status')).body).toEqual({ success: true, available: false });
    for (const call of [t.as('P9').get('/'), t.as('P9').get('/1'), t.as('P9').get('/1/file'), t.as('P9').post('/1/generate'), t.as('P9').post('/translate').field('text', 'bayi pakai baju')]) {
        expect((await call).status).toBe(404);
    }
    expect(t.ai.translate).not.toHaveBeenCalled();
});

test("another patient's picture is 404", async () => {
    const t = setup();
    await t.translate();
    await t.as('P1').post('/1/generate');
    await t.service.running;
    expect((await t.as('P2').get('/1')).status).toBe(404);
    expect((await t.as('P2').get('/1/file')).status).toBe(404);
    expect((await t.as('P2').post('/1/generate')).status).toBe(404);
});

test('two taps make one paid call', async () => {
    const t = setup();
    await t.translate();
    const both = await Promise.all([t.as('P1').post('/1/generate'), t.as('P1').post('/1/generate')]);
    expect(both.map((r) => r.status)).toEqual([202, 202]);
    await t.service.running;
    expect(t.provider.generate).toHaveBeenCalledTimes(1);
});

test('one picture at a time', async () => {
    let finish;
    const t = setup({ provider: { generate: jest.fn(() => new Promise((resolve) => { finish = resolve; })) } });
    await t.translate(); await t.translate();
    await t.as('P1').post('/1/generate');
    expect((await t.as('P1').post('/2/generate')).body.code).toBe('BUSY');
    finish(Buffer.from('x'));
    await t.service.running;
});

test('five pictures a day', async () => {
    const t = setup();
    for (let id = 1; id <= 6; id += 1) {
        await t.translate();
        const res = await t.as('P1').post(`/${id}/generate`);
        expect(res.status).toBe(id <= 5 ? 202 : 429);
        await t.service.running;
    }
    expect(t.provider.generate).toHaveBeenCalledTimes(5);
});

test('failures cost no picture but stop after three', async () => {
    const t = setup({ provider: { generate: jest.fn(async () => { throw Object.assign(new Error('BytePlus down'), { code: 'provider_error' }); }) } });
    for (let id = 1; id <= 4; id += 1) {
        await t.translate();
        const res = await t.as('P1').post(`/${id}/generate`);
        expect(res.status).toBe(id <= 3 ? 202 : 429);
        await t.service.running;
        if (id === 1) expect((await t.as('P1').get('/status')).body.remaining).toBe(5);
    }
    const shown = (await t.as('P1').get('/1')).body.data;
    expect(shown).toMatchObject({ status: 'failed', message: 'Gambar gagal dibuat. Jatah gambar Anda tidak berkurang.' });
    expect(JSON.stringify(shown)).not.toMatch(/byteplus|provider/i);
});

test('the shared daily limit counts every account', async () => {
    const t = setup({ env: { PATIENT_IMAGE_DAILY_LIMIT: '1' } });
    await t.translate('P1'); await t.translate('P2');
    await t.as('P1').post('/1/generate');
    await t.service.running;
    expect((await t.as('P2').post('/2/generate')).body.code).toBe('TOTAL_LIMIT');
});

test('fifteen translations a day', async () => {
    const t = setup();
    for (let i = 0; i < 15; i += 1) expect((await t.translate()).status).toBe('ok');
    const res = await t.as('P1').post('/translate').field('text', 'bayi pakai baju beruang');
    expect([res.status, res.body.code]).toEqual([429, 'TRANSLATION_LIMIT']);
});

test.each([
    ['not approved', { inspect: jest.fn(async () => false) }, 'Gambar ini tidak bisa ditampilkan. Coba ubah ceritanya.'],
    ['could not be inspected', { inspect: jest.fn(async () => { throw new Error('x'); }) }, 'Gambar gagal dibuat. Jatah gambar Anda tidak berkurang.']
])('a picture that was %s is never stored or shown', async (_name, ai, message) => {
    const t = setup({ ai });
    await t.translate();
    await t.as('P1').post('/1/generate');
    await t.service.running;
    expect(t.storage.uploadBuffer).not.toHaveBeenCalled();
    expect((await t.as('P1').get('/1')).body.data).toMatchObject({ status: 'failed', message });
    expect((await t.as('P1').get('/1/file')).status).toBe(404);
});

test('a picture cut off by a restart does not block the next one', async () => {
    const t = setup();
    await t.translate(); await t.translate();
    Object.assign(t.db.rows[0], { status: 'generating', started: true, stale: true });
    expect((await t.as('P1').post('/2/generate')).status).toBe(202);
    await t.service.running;
    expect(t.db.rows.map((r) => r.status)).toEqual(['failed', 'done']);
});

test('refused, unclear and failed translations', async () => {
    const answers = [
        { ...fields, status: 'ditolak', people: [], ringkasan: 'Bagaimana kalau bayi duduk di pangkuan mama?' },
        { ...fields, status: 'perlu_info', people: [], ringkasan: 'Bajunya warna apa?' }
    ];
    const t = setup({ ai: { translate: jest.fn(async () => { if (!answers.length) throw Object.assign(new Error('x'), { code: 'timeout' }); return answers.shift(); }) } });
    expect(await t.translate()).toEqual({ status: 'ditolak', summary: 'Bagaimana kalau bayi duduk di pangkuan mama?', suggestion: 'Bayi duduk di pangkuan mama' });
    expect(await t.translate()).toEqual({ status: 'perlu_info', summary: 'Bajunya warna apa?' });
    const down = await t.as('P1').post('/translate').field('text', 'bayi pakai baju beruang');
    expect([down.status, down.body.message]).toEqual([503, 'Belum bisa diproses. Silakan coba lagi.']);
    expect((await t.as('P1').post('/1/generate')).status).toBe(409);
    expect(t.provider.generate).not.toHaveBeenCalled();
});

test('bad input never reaches the AI', async () => {
    const t = setup();
    expect((await t.as('P1').post('/translate').field('text', 'bayi')).status).toBe(400);
    expect((await t.as('P1').post('/translate').field('text', 'a'.repeat(301))).status).toBe(400);
    expect((await t.as('P1').post('/translate').field('text', 'bayi telanjang di taman')).body.data.status).toBe('ditolak');
    expect((await t.as('P1').post('/translate').field('text', 'bayi pakai baju ini').attach('reference', Buffer.from('bukan gambar'), 'a.jpg')).body.code).toBe('REFERENCE');
    expect(t.ai.translate).not.toHaveBeenCalled();
});

test('a reference is made small and reaches only the translator', async () => {
    const t = setup();
    const png = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: '#fa0' } }).png().toBuffer();
    await t.as('P1').post('/translate').field('text', 'bayi pakai baju seperti ini').attach('reference', png, 'baju.png');
    const meta = await sharp(t.ai.translate.mock.calls[0][0].reference).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 1024, 512]);
    expect(t.storage.uploadBuffer).not.toHaveBeenCalled();
});

test('every route passes the patient guard; the folder is not public', () => {
    for (const [method, url] of [['GET', '/status'], ['GET', ''], ['GET', '/7'], ['GET', '/7/file'], ['POST', '/translate'], ['POST', '/7/generate']]) {
        expect(isPatientAllowedRoute(method, `/api/patient/images${url}`)).toBe(true);
    }
    expect(isPatientAllowedRoute('DELETE', '/api/patient/images/7')).toBe(false);
    const proxy = fs.readFileSync(path.join(__dirname, '../../routes/r2-proxy.js'), 'utf8');
    expect(proxy).not.toContain('patient-images');
});
