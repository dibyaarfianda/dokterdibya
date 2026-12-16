'use strict';

process.env.JWT_SECRET ||= 'stock-opname-routes-test';

const express = require('express');
const request = require('supertest');
const { ROLE_IDS } = require('../../constants/roles');

jest.mock('../../middleware/auth', () => ({
    ...jest.requireActual('../../middleware/auth'),
    verifyToken: (req, res, next) => {
        req.user = JSON.parse(req.headers['x-test-user'] || 'null');
        const permissions = JSON.parse(req.headers['x-test-permissions'] || 'null');
        if (permissions) req.accountAccess = { isActive: true, mode: 'account', permissions: new Set(permissions) };
        return req.user ? next() : res.status(401).end();
    }
}));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../services/StockOpnameSessionService', () => ({ listOpenForStaff: jest.fn() }));
jest.mock('../../services/StockOpnameCountService', () => ({
    getSessionForCounter: jest.fn(),
    saveItemCount: jest.fn(),
    submitSession: jest.fn()
}));
jest.mock('../../services/StockOpnamePhotoService', () => ({
    ...jest.requireActual('../../services/StockOpnamePhotoService'),
    addPhoto: jest.fn(),
    removePhoto: jest.fn(),
    getPhotoFile: jest.fn()
}));

const sessions = require('../../services/StockOpnameSessionService');
const counts = require('../../services/StockOpnameCountService');
const photos = require('../../services/StockOpnamePhotoService');
const { resolveRouteAccess } = require('../../config/accessControlRegistry');

const COUNTER = { id: 'S1', name: 'Staf', role: 'admin', role_id: ROLE_IDS.ADMIN };
const NO_PERMISSION = { id: 'S2', name: 'Lain', role: 'admin', role_id: ROLE_IDS.ADMIN };
const GRANT = ['stock_opname.count'];

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/stock-opname', require('../../routes/stock-opname'));
    return app;
}
const as = (user, permissions) => ({
    'x-test-user': JSON.stringify(user),
    ...(permissions ? { 'x-test-permissions': JSON.stringify(permissions) } : {})
});

function statusError(statusCode, message) {
    return Object.assign(new Error(message), { statusCode });
}

beforeEach(() => jest.clearAllMocks());

describe('access', () => {
    test('a staff member without the permission gets 403 on every route', async () => {
        const app = buildApp();
        const headers = as(NO_PERMISSION, ['patients.view']);
        const results = await Promise.all([
            request(app).get('/api/stock-opname/sessions').set(headers),
            request(app).get('/api/stock-opname/sessions/1').set(headers),
            request(app).put('/api/stock-opname/sessions/1/items/2').set(headers).send({ counted_qty: 1 }),
            request(app).post('/api/stock-opname/sessions/1/submit').set(headers)
        ]);
        expect(results.map(r => r.status)).toEqual([403, 403, 403, 403]);
        expect(sessions.listOpenForStaff).not.toHaveBeenCalled();
        expect(counts.saveItemCount).not.toHaveBeenCalled();
    });

    test('a request without a login gets 401', async () => {
        const res = await request(buildApp()).get('/api/stock-opname/sessions');
        expect(res.status).toBe(401);
    });

    test('the registry maps every route of the file to stock_opname.count', () => {
        const base = { sourceFile: 'stock-opname', fileMiddleware: '', handlerPrefix: "verifyToken, requirePermission('stock_opname.count')" };
        for (const [method, routePath] of [
            ['GET', '/sessions'], ['GET', '/sessions/:id'],
            ['PUT', '/sessions/:id/items/:itemId'], ['POST', '/sessions/:id/submit']
        ]) {
            expect(resolveRouteAccess({ ...base, method, routePath }))
                .toEqual(expect.objectContaining({ permission: 'stock_opname.count' }));
        }
    });
});

describe('staff routes', () => {
    test('list answers 200 with no-store headers', async () => {
        sessions.listOpenForStaff.mockResolvedValue([{ id: 4, kind: 'spot', item_count: 12, counted_count: 0, is_recount: true }]);
        const res = await request(buildApp()).get('/api/stock-opname/sessions').set(as(COUNTER, GRANT));
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: [{ id: 4, kind: 'spot', item_count: 12, counted_count: 0, is_recount: true }] });
        expect(res.headers['cache-control']).toMatch(/no-store/);
    });

    test('detail reads the session as a counter, not as a doctor', async () => {
        counts.getSessionForCounter.mockResolvedValue({ id: 4, items: [] });
        const res = await request(buildApp()).get('/api/stock-opname/sessions/4').set(as(COUNTER, GRANT));
        expect(res.status).toBe(200);
        expect(counts.getSessionForCounter).toHaveBeenCalledWith(4, { doctor: false });
    });

    test('a doctor-only or scheduled session answers 404 to staff', async () => {
        counts.getSessionForCounter.mockRejectedValue(statusError(404, 'Sesi tidak ditemukan'));
        const res = await request(buildApp()).get('/api/stock-opname/sessions/9').set(as(COUNTER, GRANT));
        expect(res.status).toBe(404);
        expect(res.body).toEqual(expect.objectContaining({ success: false, message: 'Sesi tidak ditemukan' }));
    });

    test('saving a count forwards ids, body and the actor', async () => {
        counts.saveItemCount.mockResolvedValue({ id: 7, counted_qty: 3, not_found: false });
        const res = await request(buildApp()).put('/api/stock-opname/sessions/4/items/7')
            .set(as(COUNTER, GRANT)).send({ counted_qty: 3, note: 'ok' });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: { id: 7, counted_qty: 3, not_found: false } });
        expect(counts.saveItemCount).toHaveBeenCalledWith(
            4, 7, { counted_qty: 3, note: 'ok' },
            { id: 'S1', name: 'Staf', isDoctor: false },
            { doctor: false }
        );
    });

    test('the expiry split is forwarded unchanged and its 400 keeps its text', async () => {
        const split = [{ quantity: 2, expiry_month: '2027-03', batch_number: 'A1' }, { quantity: 1, expiry_month: null }];
        counts.saveItemCount.mockResolvedValueOnce({ id: 7, counted_qty: 3, not_found: false });
        const ok = await request(buildApp()).put('/api/stock-opname/sessions/4/items/7')
            .set(as(COUNTER, GRANT)).send({ counted_qty: 3, expiry_split: split });
        expect(ok.status).toBe(200);
        expect(counts.saveItemCount).toHaveBeenCalledWith(
            4, 7, { counted_qty: 3, expiry_split: split },
            { id: 'S1', name: 'Staf', isDoctor: false },
            { doctor: false }
        );
        counts.saveItemCount.mockRejectedValueOnce(statusError(400, 'Jumlah rincian harus sama dengan jumlah hitungan.'));
        const bad = await request(buildApp()).put('/api/stock-opname/sessions/4/items/7')
            .set(as(COUNTER, GRANT)).send({ counted_qty: 4, expiry_split: split });
        expect(bad.status).toBe(400);
        expect(bad.body.message).toBe('Jumlah rincian harus sama dengan jumlah hitungan.');
    });

    test('submit answers only { success: true }, never status or request ids', async () => {
        counts.submitSession.mockResolvedValue({ status: 'submitted', requestIds: [11, 12] });
        const res = await request(buildApp()).post('/api/stock-opname/sessions/4/submit').set(as(COUNTER, GRANT));
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true });
        expect(counts.submitSession).toHaveBeenCalledWith(4, { id: 'S1', name: 'Staf', isDoctor: false }, { doctor: false });
    });

    test.each(['abc', '0', '-1', '1.5', '99999999999999999999'])('a non-numeric id %s answers 400 without calling a service', async (bad) => {
        const app = buildApp();
        const headers = as(COUNTER, GRANT);
        const results = await Promise.all([
            request(app).get(`/api/stock-opname/sessions/${bad}`).set(headers),
            request(app).put(`/api/stock-opname/sessions/${bad}/items/1`).set(headers).send({ counted_qty: 1 }),
            request(app).put(`/api/stock-opname/sessions/1/items/${bad}`).set(headers).send({ counted_qty: 1 }),
            request(app).post(`/api/stock-opname/sessions/${bad}/submit`).set(headers)
        ]);
        expect(results.map(r => r.status)).toEqual([400, 400, 400, 400]);
        expect(counts.getSessionForCounter).not.toHaveBeenCalled();
        expect(counts.saveItemCount).not.toHaveBeenCalled();
        expect(counts.submitSession).not.toHaveBeenCalled();
    });

    test('service errors keep their status and message; unknown errors answer 500 without the raw message', async () => {
        counts.saveItemCount.mockRejectedValueOnce(statusError(400, 'Jumlah hitungan harus bilangan bulat 0 atau lebih'));
        const bad = await request(buildApp()).put('/api/stock-opname/sessions/4/items/7').set(as(COUNTER, GRANT)).send({ counted_qty: '-1' });
        expect(bad.status).toBe(400);
        expect(bad.body.message).toBe('Jumlah hitungan harus bilangan bulat 0 atau lebih');

        counts.submitSession.mockRejectedValueOnce(new Error('connection refused secret-host'));
        const broken = await request(buildApp()).post('/api/stock-opname/sessions/4/submit').set(as(COUNTER, GRANT));
        expect(broken.status).toBe(500);
        expect(JSON.stringify(broken.body)).not.toMatch(/secret-host/);
    });

    test.each(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'])('%s answers 409 Sedang diproses, coba lagi', async (code) => {
        counts.submitSession.mockRejectedValue(Object.assign(new Error('lock'), { code }));
        const res = await request(buildApp()).post('/api/stock-opname/sessions/4/submit').set(as(COUNTER, GRANT));
        expect(res.status).toBe(409);
        expect(res.body).toEqual({ success: false, message: 'Sedang diproses, coba lagi' });
    });
});

describe('shelf photo routes', () => {
    const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
    const UNREADABLE = 'Foto tidak dapat dibaca. Ambil ulang fotonya.';
    const upload = (app, url, headers, buffer = PNG, options = { filename: 'rak.png', contentType: 'image/png' }) =>
        request(app).post(url).set(headers).attach('photo', buffer, options);

    test('without the permission every photo route answers 403', async () => {
        const app = buildApp();
        const headers = as(NO_PERMISSION, ['patients.view']);
        const results = await Promise.all([
            upload(app, '/api/stock-opname/sessions/4/items/7/photos', headers),
            request(app).delete('/api/stock-opname/sessions/4/items/7/photos/3').set(headers),
            request(app).get('/api/stock-opname/photos/3/file').set(headers)
        ]);
        expect(results.map(r => r.status)).toEqual([403, 403, 403]);
        expect(photos.addPhoto).not.toHaveBeenCalled();
        expect(photos.removePhoto).not.toHaveBeenCalled();
        expect(photos.getPhotoFile).not.toHaveBeenCalled();
        expect((await request(app).get('/api/stock-opname/photos/3/file')).status).toBe(401);
    });

    test('the registry maps the photo routes to stock_opname.count', () => {
        const base = { sourceFile: 'stock-opname', fileMiddleware: '', handlerPrefix: "verifyToken, requirePermission('stock_opname.count')" };
        for (const [method, routePath] of [
            ['POST', '/sessions/:id/items/:itemId/photos'],
            ['DELETE', '/sessions/:id/items/:itemId/photos/:photoId'],
            ['GET', '/photos/:photoId/file']
        ]) {
            expect(resolveRouteAccess({ ...base, method, routePath }))
                .toEqual(expect.objectContaining({ permission: 'stock_opname.count' }));
        }
    });

    test('an upload passes the file bytes to the service as a counter and answers only id and upload time', async () => {
        photos.addPhoto.mockResolvedValue({ id: 31, uploaded_at: '2026-12-17 09:30:00', r2_key: 'stock-opname-photos/4/7-x.webp', bytes: 9 });
        const res = await upload(buildApp(), '/api/stock-opname/sessions/4/items/7/photos', as(COUNTER, GRANT));
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: { id: 31, uploaded_at: '2026-12-17 09:30:00' } });
        const arg = photos.addPhoto.mock.calls[0][0];
        expect(arg).toEqual({
            sessionId: 4, itemId: 7, buffer: expect.any(Buffer),
            actor: { id: 'S1', name: 'Staf', isDoctor: false }, doctor: false
        });
        expect(arg.buffer.equals(PNG)).toBe(true);
        expect(res.headers['cache-control']).toMatch(/no-store/);
    });

    test('jpeg and webp are accepted; other types and a missing file are refused without a service call', async () => {
        photos.addPhoto.mockResolvedValue({ id: 1, uploaded_at: 'x' });
        const app = buildApp();
        const headers = as(COUNTER, GRANT);
        for (const contentType of ['image/jpeg', 'image/webp']) {
            const ok = await upload(app, '/api/stock-opname/sessions/4/items/7/photos', headers, PNG, { filename: 'a', contentType });
            expect(ok.status).toBe(200);
        }
        expect(photos.addPhoto).toHaveBeenCalledTimes(2);
        photos.addPhoto.mockClear();
        for (const contentType of ['text/plain', 'image/gif', 'image/heic', 'application/pdf']) {
            const bad = await upload(app, '/api/stock-opname/sessions/4/items/7/photos', headers, PNG, { filename: 'a', contentType });
            expect(bad.status).toBe(400);
            expect(bad.body).toEqual(expect.objectContaining({ success: false, message: UNREADABLE }));
        }
        const none = await request(app).post('/api/stock-opname/sessions/4/items/7/photos').set(headers).field('x', '1');
        expect(none.status).toBe(400);
        expect(none.body.message).toBe(UNREADABLE);
        const wrongField = await request(app).post('/api/stock-opname/sessions/4/items/7/photos').set(headers)
            .attach('foto', PNG, { filename: 'a.png', contentType: 'image/png' });
        expect(wrongField.status).toBe(400);
        expect(wrongField.body.message).toBe(UNREADABLE);
        expect(photos.addPhoto).not.toHaveBeenCalled();
    });

    test('a 16 MB file answers 413 with the size text and never reaches the service', async () => {
        const big = Buffer.alloc(16 * 1024 * 1024, 1);
        const res = await upload(buildApp(), '/api/stock-opname/sessions/4/items/7/photos', as(COUNTER, GRANT), big, { filename: 'big.jpg', contentType: 'image/jpeg' });
        expect(res.status).toBe(413);
        expect(res.body).toEqual(expect.objectContaining({ success: false, message: 'Ukuran foto maksimal 15 MB.' }));
        expect(photos.addPhoto).not.toHaveBeenCalled();
    });

    test('service refusals keep their status and text', async () => {
        const app = buildApp();
        const headers = as(COUNTER, GRANT);
        for (const [status, message] of [
            [404, 'Sesi tidak ditemukan'], [409, 'Sesi sudah dikirim'], [400, 'Maksimal 3 foto per obat.'],
            [400, UNREADABLE], [503, 'Penyimpanan foto sedang bermasalah. Coba lagi.']
        ]) {
            photos.addPhoto.mockRejectedValueOnce(statusError(status, message));
            const res = await upload(app, '/api/stock-opname/sessions/4/items/7/photos', headers);
            expect(res.status).toBe(status);
            expect(res.body.message).toBe(message);
        }
    });

    test('remove forwards ids as a counter; the last photo of a counted item keeps its 400', async () => {
        photos.removePhoto.mockResolvedValueOnce({ success: true });
        const ok = await request(buildApp()).delete('/api/stock-opname/sessions/4/items/7/photos/3').set(as(COUNTER, GRANT));
        expect(ok.status).toBe(200);
        expect(ok.body).toEqual({ success: true });
        expect(photos.removePhoto).toHaveBeenCalledWith({
            sessionId: 4, itemId: 7, photoId: 3, actor: { id: 'S1', name: 'Staf', isDoctor: false }, doctor: false
        });
        photos.removePhoto.mockRejectedValueOnce(statusError(400, 'Minimal satu foto untuk hitungan ini.'));
        const last = await request(buildApp()).delete('/api/stock-opname/sessions/4/items/7/photos/3').set(as(COUNTER, GRANT));
        expect(last.status).toBe(400);
        expect(last.body.message).toBe('Minimal satu foto untuk hitungan ini.');
    });

    test('the file route sends the WebP privately, as a counter; a hidden photo is 404', async () => {
        photos.getPhotoFile.mockResolvedValueOnce({ buffer: Buffer.from('webp-bytes'), contentType: 'image/webp' });
        const res = await request(buildApp()).get('/api/stock-opname/photos/3/file').set(as(COUNTER, GRANT));
        expect(res.status).toBe(200);
        expect(res.headers['content-type']).toMatch(/^image\/webp/);
        expect(res.headers['cache-control']).toBe('private, max-age=86400, immutable');
        expect(Buffer.from(res.body).toString()).toBe('webp-bytes');
        expect(photos.getPhotoFile).toHaveBeenCalledWith({ photoId: 3, doctor: false });

        photos.getPhotoFile.mockRejectedValueOnce(statusError(404, 'Foto tidak ditemukan'));
        const hidden = await request(buildApp()).get('/api/stock-opname/photos/4/file').set(as(COUNTER, GRANT));
        expect(hidden.status).toBe(404);
    });

    test.each(['abc', '0', '-1', '1.5'])('a bad id %s answers 400 without a service call', async (bad) => {
        const app = buildApp();
        const headers = as(COUNTER, GRANT);
        const results = await Promise.all([
            upload(app, `/api/stock-opname/sessions/${bad}/items/7/photos`, headers),
            upload(app, `/api/stock-opname/sessions/4/items/${bad}/photos`, headers),
            request(app).delete(`/api/stock-opname/sessions/4/items/7/photos/${bad}`).set(headers),
            request(app).get(`/api/stock-opname/photos/${bad}/file`).set(headers)
        ]);
        expect(results.map(r => r.status)).toEqual([400, 400, 400, 400]);
        expect(photos.addPhoto).not.toHaveBeenCalled();
        expect(photos.removePhoto).not.toHaveBeenCalled();
        expect(photos.getPhotoFile).not.toHaveBeenCalled();
    });
});
