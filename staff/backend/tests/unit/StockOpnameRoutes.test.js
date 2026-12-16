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

const sessions = require('../../services/StockOpnameSessionService');
const counts = require('../../services/StockOpnameCountService');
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
