'use strict';

process.env.JWT_SECRET ||= 'drug-audit-test';

const express = require('express');
const request = require('supertest');
const { ROLE_IDS } = require('../../constants/roles');

jest.mock('../../middleware/auth', () => ({
    ...jest.requireActual('../../middleware/auth'),
    verifyToken: (req, res, next) => {
        req.user = JSON.parse(req.headers['x-test-user'] || 'null');
        return req.user ? next() : res.status(401).end();
    }
}));
jest.mock('../../services/DrugAuditReconciliationService', () => ({
    getReconciliation: jest.fn()
}));
jest.mock('../../services/StockAdjustmentRequestService', () => ({
    ...jest.requireActual('../../services/StockAdjustmentRequestService'),
    listAdjustmentRequests: jest.fn(),
    approveAdjustmentRequest: jest.fn(),
    rejectAdjustmentRequest: jest.fn()
}));

jest.mock('../../services/StockOpnameSessionService', () => ({
    listForDoctor: jest.fn(),
    getSessionDetailForDoctor: jest.fn(),
    getBaselineInfo: jest.fn(),
    getCurrentWeekSpotStatus: jest.fn(),
    createSpotNow: jest.fn(),
    createFullSession: jest.fn(),
    createDoctorSession: jest.fn(),
    cancelSession: jest.fn()
}));
jest.mock('../../services/StockOpnameCountService', () => ({
    getSessionForCounter: jest.fn(),
    saveItemCount: jest.fn(),
    submitSession: jest.fn(),
    requestRecount: jest.fn()
}));
jest.mock('../../services/StockOpnameBaselineService', () => ({
    setBaseline: jest.fn(),
    getStockCard: jest.fn(),
    getDoctorMismatches: jest.fn()
}));
jest.mock('../../services/activityLogger', () => ({ log: jest.fn(async () => 1) }));
jest.mock('../../services/BatchRepairService', () => ({
    listRepairCandidates: jest.fn(),
    applyRepair: jest.fn(),
    ignoreRepair: jest.fn()
}));
jest.mock('../../services/StockOpnamePhotoService', () => ({
    ...jest.requireActual('../../services/StockOpnamePhotoService'),
    addPhoto: jest.fn(),
    removePhoto: jest.fn(),
    getPhotoFile: jest.fn(),
    listPhotosByItems: jest.fn(async () => new Map())
}));

const { getReconciliation } = require('../../services/DrugAuditReconciliationService');
const {
    listAdjustmentRequests,
    approveAdjustmentRequest,
    rejectAdjustmentRequest
} = require('../../services/StockAdjustmentRequestService');
const { requireDoctorRole, isDelegatedAccountPermission } = require('../../middleware/auth');
const { PERMISSION_CATALOG } = require('../../config/accessControlCatalog');
const { getDelegableCatalog } = require('../../services/AccessControlManagementService');
const { resolveRouteAccess } = require('../../config/accessControlRegistry');

const PERMISSIONS = ['drug_audit.view', 'drug_audit.approve'];
const STAFF = { id: 'S1', name: 'Staf', role_id: ROLE_IDS.ADMIN };
const DOCTOR = { id: 'D1', name: 'Dokter', role_id: ROLE_IDS.DOKTER };

function responseDouble() {
    return {
        statusCode: 200,
        body: null,
        status: jest.fn(function status(code) { this.statusCode = code; return this; }),
        json: jest.fn(function json(body) { this.body = body; return this; })
    };
}

function accountRequest(permission, granted = [permission]) {
    return {
        user: { id: 'STAFF-ACCOUNT', role: 'staff', role_id: null, user_type: 'staff' },
        accountAccess: { mode: 'account', permissions: new Set(granted) },
        accountAccessResolution: { permission, ruleId: 'staff-drug-audit' },
        context: { requestId: 'drug-audit-test' },
        path: '/drug-audit'
    };
}

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/drug-audit', require('../../routes/drug-audit'));
    return app;
}

describe('drug audit permissions', () => {
    test.each(PERMISSIONS)('delegated %s grant never passes the doctor guard', permission => {
        expect(isDelegatedAccountPermission(accountRequest(permission), [permission])).toBe(false);
        const res = responseDouble();
        const next = jest.fn();
        requireDoctorRole(accountRequest(permission), res, next);
        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
    });

    test('superadmin without the doctor role is rejected', () => {
        const res = responseDouble();
        const next = jest.fn();
        requireDoctorRole({ user: { id: 'S', is_superadmin: 1, role_id: ROLE_IDS.ADMIN } }, res, next);
        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(403);
    });

    test('doctor role passes', () => {
        const res = responseDouble();
        const next = jest.fn();
        requireDoctorRole({ user: { id: 'D', role_id: ROLE_IDS.DOKTER } }, res, next);
        expect(next).toHaveBeenCalledTimes(1);
    });

    test('drug audit permissions are protected and not delegable', () => {
        const delegable = new Set(getDelegableCatalog().map(item => item.name));
        for (const name of PERMISSIONS) {
            const entry = PERMISSION_CATALOG.find(item => item.name === name);
            expect(entry).toBeDefined();
            expect(entry.protected).toBe(true);
            expect(delegable.has(name)).toBe(false);
        }
    });

    test('registry maps drug audit routes', () => {
        const base = { sourceFile: 'drug-audit', fileMiddleware: '', handlerPrefix: 'verifyToken, requireDoctorRole' };
        expect(resolveRouteAccess({ ...base, method: 'POST', routePath: '/adjustment-requests/:id/approve' }))
            .toEqual(expect.objectContaining({ permission: 'drug_audit.approve' }));
        expect(resolveRouteAccess({ ...base, method: 'GET', routePath: '/reconciliation' }))
            .toEqual(expect.objectContaining({ permission: 'drug_audit.view' }));
    });
});

describe('drug audit HTTP API', () => {
    const app = buildApp();
    const as = user => ({ 'x-test-user': JSON.stringify(user) });

    beforeEach(() => jest.clearAllMocks());

    test('reconciliation rejects staff', async () => {
        const res = await request(app).get('/api/drug-audit/reconciliation').set(as(STAFF));
        expect(res.status).toBe(403);
        expect(getReconciliation).not.toHaveBeenCalled();
    });

    test('reconciliation passes only_mismatch for doctor', async () => {
        getReconciliation.mockResolvedValue({ summary: {}, rows: [] });
        const res = await request(app).get('/api/drug-audit/reconciliation?only_mismatch=1').set(as(DOCTOR));
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(getReconciliation).toHaveBeenCalledWith({ onlyMismatch: true });
    });

    test('list clamps limit and defaults status/offset', async () => {
        listAdjustmentRequests.mockResolvedValue({ rows: [], total: 0 });
        const res = await request(app).get('/api/drug-audit/adjustment-requests?limit=999').set(as(DOCTOR));
        expect(res.status).toBe(200);
        expect(listAdjustmentRequests).toHaveBeenCalledWith({ status: 'pending', limit: 200, offset: 0 });
        expect(res.body.pagination).toEqual({ total: 0, limit: 200, offset: 0 });
    });

    test('approve calls service with numeric id and actor', async () => {
        approveAdjustmentRequest.mockResolvedValue({ id: 41 });
        const res = await request(app).post('/api/drug-audit/adjustment-requests/41/approve').set(as(DOCTOR));
        expect(res.status).toBe(200);
        expect(approveAdjustmentRequest).toHaveBeenCalledWith(41, { id: 'D1', name: 'Dokter' }, undefined);
    });

    test('service errors keep their status and message', async () => {
        const error = Object.assign(new Error('Pengajuan sudah diputuskan'), { statusCode: 409, code: 'ALREADY_DECIDED' });
        rejectAdjustmentRequest.mockRejectedValue(error);
        const res = await request(app).post('/api/drug-audit/adjustment-requests/41/reject')
            .set(as(DOCTOR)).send({ decision_note: 'alasan' });
        expect(res.status).toBe(409);
        expect(res.body).toEqual({ success: false, code: 'ALREADY_DECIDED', message: 'Pengajuan sudah diputuskan' });
    });

    test('invalid id returns 400 without calling the service', async () => {
        const res = await request(app).post('/api/drug-audit/adjustment-requests/abc/reject').set(as(DOCTOR));
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Pengajuan tidak valid');
        expect(rejectAdjustmentRequest).not.toHaveBeenCalled();
    });
});

describe('stock opname doctor routes', () => {
    const app = buildApp();
    const as = user => ({ 'x-test-user': JSON.stringify(user) });
    const SUPERADMIN = { id: 'SA', name: 'Super', is_superadmin: 1, role_id: ROLE_IDS.ADMIN };
    const ACTOR = { id: 'D1', name: 'Dokter', isDoctor: true };
    const sessions = require('../../services/StockOpnameSessionService');
    const counts = require('../../services/StockOpnameCountService');
    const baselines = require('../../services/StockOpnameBaselineService');
    const activityLogger = require('../../services/activityLogger');
    const repairs = require('../../services/BatchRepairService');
    const photoService = require('../../services/StockOpnamePhotoService');
    const photoFns = [photoService.addPhoto, photoService.removePhoto, photoService.getPhotoFile, photoService.listPhotosByItems];

    beforeEach(() => jest.clearAllMocks());

    const routes = [
        ['get', '/opname/sessions'],
        ['get', '/opname/sessions/3'],
        ['get', '/opname/summary'],
        ['post', '/opname/sessions/spot'],
        ['post', '/opname/sessions/full'],
        ['post', '/opname/sessions/doctor'],
        ['post', '/opname/sessions/3/cancel'],
        ['post', '/opname/sessions/3/baseline'],
        ['get', '/opname/sessions/3/count'],
        ['put', '/opname/sessions/3/items/5'],
        ['post', '/opname/sessions/3/submit'],
        ['post', '/adjustment-requests/9/recount'],
        ['get', '/stock-card/12'],
        ['get', '/batch-repair'],
        ['post', '/batch-repair/5/apply'],
        ['post', '/batch-repair/5/ignore'],
        ['post', '/opname/sessions/3/items/5/photos'],
        ['delete', '/opname/sessions/3/items/5/photos/8'],
        ['get', '/opname/photos/8/file']
    ];

    test.each(routes)('%s %s rejects staff and a non-doctor superadmin', async (method, path) => {
        for (const user of [STAFF, SUPERADMIN]) {
            const res = await request(app)[method](`/api/drug-audit${path}`).set(as(user)).send({});
            expect(res.status).toBe(403);
        }
        for (const service of [sessions, counts, baselines, repairs]) {
            for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
        }
        for (const fn of photoFns) expect(fn).not.toHaveBeenCalled();
    });

    test('registry: GET routes need drug_audit.view, the others drug_audit.approve', () => {
        const base = { sourceFile: 'drug-audit', fileMiddleware: '', handlerPrefix: 'verifyToken, requireDoctorRole' };
        for (const [method, path] of routes) {
            const expected = method === 'get' ? 'drug_audit.view' : 'drug_audit.approve';
            expect(resolveRouteAccess({ ...base, method: method.toUpperCase(), routePath: path }))
                .toEqual(expect.objectContaining({ permission: expected }));
        }
    });

    test('list and detail answer for the doctor', async () => {
        sessions.listForDoctor.mockResolvedValue({ total: 1, rows: [{ id: 3 }] });
        sessions.getSessionDetailForDoctor.mockResolvedValue({ id: 3, items: [{ id: 5, system_qty_at_count: 10, difference: -2 }] });
        const list = await request(app).get('/api/drug-audit/opname/sessions?limit=5&offset=10').set(as(DOCTOR));
        expect(list.status).toBe(200);
        expect(list.body).toEqual({ success: true, data: [{ id: 3 }], pagination: { total: 1, limit: 5, offset: 10 } });
        expect(sessions.listForDoctor).toHaveBeenCalledWith({ limit: 5, offset: 10 });
        const detail = await request(app).get('/api/drug-audit/opname/sessions/3').set(as(DOCTOR));
        expect(detail.status).toBe(200);
        expect(detail.body.data.items[0].difference).toBe(-2);
        expect(sessions.getSessionDetailForDoctor).toHaveBeenCalledWith(3);
    });

    test('summary combines week status, baseline and doctor mismatches', async () => {
        sessions.getCurrentWeekSpotStatus.mockResolvedValue('open');
        sessions.getBaselineInfo.mockResolvedValue({ id: 2, closed_at: null, baseline_diff_value: 1500 });
        baselines.getDoctorMismatches.mockResolvedValue([{ obat_id: 1 }]);
        const res = await request(app).get('/api/drug-audit/opname/summary').set(as(DOCTOR));
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({
            weekSpotStatus: 'open',
            baseline: { id: 2, closed_at: null, baseline_diff_value: 1500 },
            doctorMismatches: [{ obat_id: 1 }]
        });
    });

    test('creating sessions forwards the body and the doctor actor', async () => {
        sessions.createSpotNow.mockResolvedValue({ id: 1 });
        sessions.createFullSession.mockResolvedValue({ id: 2 });
        sessions.createDoctorSession.mockResolvedValue({ id: 3 });
        expect((await request(app).post('/api/drug-audit/opname/sessions/spot').set(as(DOCTOR))).body).toEqual({ success: true, data: { id: 1 } });
        expect(sessions.createSpotNow).toHaveBeenCalledWith(ACTOR);
        await request(app).post('/api/drug-audit/opname/sessions/full').set(as(DOCTOR)).send({ deadline_at: '2026-12-30T10:00:00' });
        expect(sessions.createFullSession).toHaveBeenCalledWith({ deadlineAt: '2026-12-30T10:00:00' }, ACTOR);
        await request(app).post('/api/drug-audit/opname/sessions/doctor').set(as(DOCTOR)).send({ obat_ids: [1, 2], count: 2 });
        expect(sessions.createDoctorSession).toHaveBeenCalledWith({ obatIds: [1, 2], count: 2 }, ACTOR);
    });

    test('cancel and baseline call the service; baseline writes an activity log entry', async () => {
        sessions.cancelSession.mockResolvedValue({ id: 3, status: 'cancelled' });
        baselines.setBaseline.mockResolvedValue({ sessionId: 3, baselineDiffValue: 1200 });
        const cancel = await request(app).post('/api/drug-audit/opname/sessions/3/cancel').set(as(DOCTOR));
        expect(cancel.status).toBe(200);
        expect(sessions.cancelSession).toHaveBeenCalledWith(3, ACTOR);
        const base = await request(app).post('/api/drug-audit/opname/sessions/3/baseline').set(as(DOCTOR));
        expect(base.status).toBe(200);
        expect(baselines.setBaseline).toHaveBeenCalledWith(3, ACTOR);
        expect(activityLogger.log).toHaveBeenCalledWith('D1', 'Dokter', 'Set Stock Opname Baseline', expect.stringContaining('3'));
    });

    test('a failed baseline writes no activity log entry', async () => {
        baselines.setBaseline.mockRejectedValue(Object.assign(new Error('x'), { statusCode: 409 }));
        const res = await request(app).post('/api/drug-audit/opname/sessions/3/baseline').set(as(DOCTOR));
        expect(res.status).toBe(409);
        expect(activityLogger.log).not.toHaveBeenCalled();
    });

    test('the doctor counts any session: doctor flag true on count, save and submit', async () => {
        counts.getSessionForCounter.mockResolvedValue({ id: 3, items: [] });
        counts.saveItemCount.mockResolvedValue({ id: 5, counted_qty: 4, not_found: false });
        counts.submitSession.mockResolvedValue({ status: 'closed', requestIds: [] });
        await request(app).get('/api/drug-audit/opname/sessions/3/count').set(as(DOCTOR));
        expect(counts.getSessionForCounter).toHaveBeenCalledWith(3, { doctor: true });
        await request(app).put('/api/drug-audit/opname/sessions/3/items/5').set(as(DOCTOR)).send({ counted_qty: 4 });
        expect(counts.saveItemCount).toHaveBeenCalledWith(3, 5, { counted_qty: 4 }, ACTOR, { doctor: true });
        const submit = await request(app).post('/api/drug-audit/opname/sessions/3/submit').set(as(DOCTOR));
        expect(submit.status).toBe(200);
        expect(counts.submitSession).toHaveBeenCalledWith(3, ACTOR, { doctor: true });
    });

    test('the doctor count PUT forwards the expiry split unchanged', async () => {
        const split = [{ quantity: 4, expiry_month: '2027-03' }];
        counts.saveItemCount.mockResolvedValue({ id: 5, counted_qty: 4, not_found: false });
        const res = await request(app).put('/api/drug-audit/opname/sessions/3/items/5').set(as(DOCTOR))
            .send({ counted_qty: 4, expiry_split: split });
        expect(res.status).toBe(200);
        expect(counts.saveItemCount).toHaveBeenCalledWith(3, 5, { counted_qty: 4, expiry_split: split }, ACTOR, { doctor: true });
    });

    test('batch repair: list, apply and ignore call the service with the numeric id and the doctor actor', async () => {
        repairs.listRepairCandidates.mockResolvedValue([{ item_id: 5, blocked_reason: null }]);
        repairs.applyRepair.mockResolvedValue({ item_id: 5, obat_id: 7, kept: 1, created: 1, zeroed: 0 });
        repairs.ignoreRepair.mockResolvedValue({ item_id: 5, status: 'ignored' });
        const list = await request(app).get('/api/drug-audit/batch-repair').set(as(DOCTOR));
        expect(list.status).toBe(200);
        expect(list.body).toEqual({ success: true, data: [{ item_id: 5, blocked_reason: null, photos: [] }] });
        const apply = await request(app).post('/api/drug-audit/batch-repair/5/apply').set(as(DOCTOR));
        expect(apply.status).toBe(200);
        expect(apply.body.data).toEqual({ item_id: 5, obat_id: 7, kept: 1, created: 1, zeroed: 0 });
        expect(repairs.applyRepair).toHaveBeenCalledWith(5, ACTOR);
        const ignore = await request(app).post('/api/drug-audit/batch-repair/5/ignore').set(as(DOCTOR));
        expect(ignore.status).toBe(200);
        expect(repairs.ignoreRepair).toHaveBeenCalledWith(5, ACTOR);
    });

    test('batch repair: a refusal keeps its 409 text, a deadlock answers Sedang diproses, a bad id answers 400', async () => {
        repairs.applyRepair.mockRejectedValueOnce(Object.assign(new Error('Putuskan dulu selisih hitungan ini.'), { statusCode: 409 }));
        const refused = await request(app).post('/api/drug-audit/batch-repair/5/apply').set(as(DOCTOR));
        expect(refused.status).toBe(409);
        expect(refused.body.message).toBe('Putuskan dulu selisih hitungan ini.');
        repairs.applyRepair.mockRejectedValueOnce(Object.assign(new Error('lock'), { code: 'ER_LOCK_DEADLOCK' }));
        const locked = await request(app).post('/api/drug-audit/batch-repair/5/apply').set(as(DOCTOR));
        expect(locked.status).toBe(409);
        expect(locked.body).toEqual({ success: false, message: 'Sedang diproses, coba lagi' });
        for (const bad of ['abc', '0', '-3']) {
            const results = await Promise.all([
                request(app).post(`/api/drug-audit/batch-repair/${bad}/apply`).set(as(DOCTOR)),
                request(app).post(`/api/drug-audit/batch-repair/${bad}/ignore`).set(as(DOCTOR))
            ]);
            expect(results.map((r) => r.status)).toEqual([400, 400]);
        }
        expect(repairs.applyRepair).toHaveBeenCalledTimes(2);
        expect(repairs.ignoreRepair).not.toHaveBeenCalled();
    });

    test('recount forwards by_doctor as a boolean', async () => {
        counts.requestRecount.mockResolvedValue({ sessionId: 8 });
        const yes = await request(app).post('/api/drug-audit/adjustment-requests/9/recount').set(as(DOCTOR)).send({ by_doctor: true });
        expect(yes.status).toBe(200);
        expect(yes.body).toEqual({ success: true, data: { sessionId: 8 } });
        expect(counts.requestRecount).toHaveBeenLastCalledWith(9, { byDoctor: true }, ACTOR);
        await request(app).post('/api/drug-audit/adjustment-requests/9/recount').set(as(DOCTOR)).send({ by_doctor: 'true' });
        expect(counts.requestRecount).toHaveBeenLastCalledWith(9, { byDoctor: false }, ACTOR);
        await request(app).post('/api/drug-audit/adjustment-requests/9/recount').set(as(DOCTOR));
        expect(counts.requestRecount).toHaveBeenLastCalledWith(9, { byDoctor: false }, ACTOR);
    });

    test('stock card passes paging', async () => {
        baselines.getStockCard.mockResolvedValue({ obat: { id: 12 }, rows: [] });
        const res = await request(app).get('/api/drug-audit/stock-card/12?limit=10&offset=20').set(as(DOCTOR));
        expect(res.status).toBe(200);
        expect(baselines.getStockCard).toHaveBeenCalledWith(12, { limit: '10', offset: '20' });
    });

    test.each(['abc', '0', '-3'])('a bad id %s answers 400 without a service call', async (bad) => {
        const results = await Promise.all([
            request(app).get(`/api/drug-audit/opname/sessions/${bad}`).set(as(DOCTOR)),
            request(app).post(`/api/drug-audit/opname/sessions/${bad}/cancel`).set(as(DOCTOR)),
            request(app).post(`/api/drug-audit/opname/sessions/${bad}/baseline`).set(as(DOCTOR)),
            request(app).put(`/api/drug-audit/opname/sessions/3/items/${bad}`).set(as(DOCTOR)).send({ counted_qty: 1 }),
            request(app).post(`/api/drug-audit/adjustment-requests/${bad}/recount`).set(as(DOCTOR)),
            request(app).get(`/api/drug-audit/stock-card/${bad}`).set(as(DOCTOR))
        ]);
        expect(results.map(r => r.status)).toEqual([400, 400, 400, 400, 400, 400]);
        expect(sessions.getSessionDetailForDoctor).not.toHaveBeenCalled();
        expect(counts.saveItemCount).not.toHaveBeenCalled();
        expect(baselines.getStockCard).not.toHaveBeenCalled();
    });

    test.each(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'])('%s answers 409 Sedang diproses, coba lagi', async (code) => {
        counts.submitSession.mockRejectedValue(Object.assign(new Error('lock'), { code }));
        const res = await request(app).post('/api/drug-audit/opname/sessions/3/submit').set(as(DOCTOR));
        expect(res.status).toBe(409);
        expect(res.body).toEqual({ success: false, message: 'Sedang diproses, coba lagi' });
    });

    describe('shelf photos, doctor side', () => {
        const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
        const URL = (id) => `/api/drug-audit/opname/photos/${id}/file`;

        test('upload, remove and file call the photo service as the doctor', async () => {
            photoService.addPhoto.mockResolvedValue({ id: 31, uploaded_at: '2026-12-17 09:30:00', r2_key: 'x' });
            photoService.removePhoto.mockResolvedValue({ success: true });
            photoService.getPhotoFile.mockResolvedValue({ buffer: Buffer.from('webp'), contentType: 'image/webp' });

            const up = await request(app).post('/api/drug-audit/opname/sessions/3/items/5/photos').set(as(DOCTOR))
                .attach('photo', PNG, { filename: 'rak.png', contentType: 'image/png' });
            expect(up.status).toBe(200);
            expect(up.body).toEqual({ success: true, data: { id: 31, uploaded_at: '2026-12-17 09:30:00' } });
            expect(photoService.addPhoto).toHaveBeenCalledWith({ sessionId: 3, itemId: 5, buffer: expect.any(Buffer), actor: ACTOR, doctor: true });

            const del = await request(app).delete('/api/drug-audit/opname/sessions/3/items/5/photos/8').set(as(DOCTOR));
            expect(del.body).toEqual({ success: true });
            expect(photoService.removePhoto).toHaveBeenCalledWith({ sessionId: 3, itemId: 5, photoId: 8, actor: ACTOR, doctor: true });

            const file = await request(app).get('/api/drug-audit/opname/photos/8/file').set(as(DOCTOR));
            expect(file.status).toBe(200);
            expect(file.headers['content-type']).toMatch(/^image\/webp/);
            expect(file.headers['cache-control']).toBe('private, max-age=86400, immutable');
            expect(photoService.getPhotoFile).toHaveBeenCalledWith({ photoId: 8, doctor: true });
        });

        test('a 16 MB file answers 413 and a wrong type 400, without a service call', async () => {
            const big = await request(app).post('/api/drug-audit/opname/sessions/3/items/5/photos').set(as(DOCTOR))
                .attach('photo', Buffer.alloc(16 * 1024 * 1024, 1), { filename: 'big.jpg', contentType: 'image/jpeg' });
            expect(big.status).toBe(413);
            expect(big.body.message).toBe('Ukuran foto maksimal 15 MB.');
            const gif = await request(app).post('/api/drug-audit/opname/sessions/3/items/5/photos').set(as(DOCTOR))
                .attach('photo', PNG, { filename: 'a.gif', contentType: 'image/gif' });
            expect(gif.status).toBe(400);
            expect(gif.body.message).toBe('Foto tidak dapat dibaca. Ambil ulang fotonya.');
            expect(photoService.addPhoto).not.toHaveBeenCalled();
        });

        test('session detail, requests and Rapikan Batch carry photos with the doctor file address', async () => {
            photoService.listPhotosByItems.mockImplementation(async (ids) => new Map(
                ids.filter((id) => id === 5).map((id) => [id, [{ id: 8, uploaded_at: '2026-12-17 09:30:00' }]])
            ));
            const withPhoto = [{ id: 8, uploaded_at: '2026-12-17 09:30:00', url: URL(8) }];

            sessions.getSessionDetailForDoctor.mockResolvedValue({ id: 3, items: [{ id: 5, difference: -2 }, { id: 6, difference: null }] });
            const detail = await request(app).get('/api/drug-audit/opname/sessions/3').set(as(DOCTOR));
            expect(detail.body.data.items).toEqual([
                { id: 5, difference: -2, photos: withPhoto },
                { id: 6, difference: null, photos: [] }
            ]);
            expect(photoService.listPhotosByItems).toHaveBeenLastCalledWith([5, 6]);

            listAdjustmentRequests.mockResolvedValue({
                rows: [{ id: 41, opname_item_id: 5, quantity_delta: -2 }, { id: 42, opname_item_id: null, quantity_delta: 1 }],
                total: 2
            });
            const list = await request(app).get('/api/drug-audit/adjustment-requests').set(as(DOCTOR));
            expect(list.body.data.map((r) => r.photos)).toEqual([withPhoto, []]);
            expect(photoService.listPhotosByItems).toHaveBeenLastCalledWith([5]);

            repairs.listRepairCandidates.mockResolvedValue([{ item_id: 5, blocked_reason: null }]);
            const repair = await request(app).get('/api/drug-audit/batch-repair').set(as(DOCTOR));
            expect(repair.body.data[0].photos).toEqual(withPhoto);
            expect(photoService.listPhotosByItems).toHaveBeenLastCalledWith([5]);
        });

        test.each(['abc', '0', '-3'])('a bad id %s answers 400 without a photo service call', async (bad) => {
            const results = await Promise.all([
                request(app).post(`/api/drug-audit/opname/sessions/${bad}/items/5/photos`).set(as(DOCTOR))
                    .attach('photo', PNG, { filename: 'a.png', contentType: 'image/png' }),
                request(app).delete(`/api/drug-audit/opname/sessions/3/items/5/photos/${bad}`).set(as(DOCTOR)),
                request(app).get(`/api/drug-audit/opname/photos/${bad}/file`).set(as(DOCTOR))
            ]);
            expect(results.map((r) => r.status)).toEqual([400, 400, 400]);
            for (const fn of photoFns) expect(fn).not.toHaveBeenCalled();
        });
    });
});
