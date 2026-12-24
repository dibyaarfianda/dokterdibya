'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../middleware/auth', () => {
    const verifyToken = (req, res, next) => {
        req.user = { id: 'U1', name: 'Pengguna Uji', doctor: req.headers['x-test-doctor'] === '1',
            role_id: Number(req.headers['x-test-role-id'] || 27) };
        next();
    };
    const guard = (...required) => (req, res, next) => {
        res.set('x-test-guard', required.join(':'));
        next();
    };
    return {
        verifyToken,
        requireMenuAccessOrAccountPermission: guard,
        requirePermission: guard,
        requireDoctorRole: (req, res, next) => (req.user.doctor
            ? next()
            : res.status(403).json({ success: false, message: 'Forbidden' }))
    };
});
jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));
jest.mock('../../utils/logger', () => ({ error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() }));
jest.mock('../../services/BatchCostCorrectionService', () => ({
    previewCorrection: jest.fn(),
    createCorrection: jest.fn(),
    listCorrections: jest.fn(),
    approveCorrection: jest.fn(),
    rejectCorrection: jest.fn(),
    cancelCorrection: jest.fn()
}));

const logger = require('../../utils/logger');
const service = require('../../services/BatchCostCorrectionService');

const app = express();
app.use(express.json());
app.use('/api/inventory', require('../../routes/inventory'));
app.use('/api/drug-audit', require('../../routes/drug-audit'));

const ACTOR = { id: 'U1', name: 'Pengguna Uji' };
const PURCHASE = 'obat_alkes:inventory.purchase';
const VIEW = 'obat_alkes:inventory.view';

// Every route with the service function it calls.
const ROUTES = [
    ['post', '/api/inventory/batches/5/cost-correction/preview', 'previewCorrection'],
    ['post', '/api/inventory/batches/5/cost-corrections', 'createCorrection'],
    ['get', '/api/inventory/cost-corrections', 'listCorrections'],
    ['post', '/api/inventory/cost-corrections/9/cancel', 'cancelCorrection'],
    ['get', '/api/drug-audit/cost-corrections', 'listCorrections'],
    ['post', '/api/drug-audit/cost-corrections/9/approve', 'approveCorrection'],
    ['post', '/api/drug-audit/cost-corrections/9/reject', 'rejectCorrection']
];

const call = (method, url, body) => {
    const req = request(app)[method](url).set('x-test-doctor', '1');
    return body ? req.send(body) : req;
};

const serviceError = (statusCode, code, message, data) => Object.assign(
    new Error(message), { statusCode, code }, data ? { data } : {}
);

beforeEach(() => {
    jest.resetAllMocks();
    for (const fn of Object.values(service)) fn.mockResolvedValue({ id: 9 });
    service.listCorrections.mockResolvedValue({ rows: [{ id: 9 }], total: 1 });
});

describe('inventory routes', () => {
    test('preview passes the batch id and the price as received', async () => {
        const res = await call('post', '/api/inventory/batches/5/cost-correction/preview', { new_cost: '5648' });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: { id: 9 } });
        expect(res.headers['x-test-guard']).toBe(PURCHASE);
        expect(service.previewCorrection).toHaveBeenCalledWith(5, '5648');
    });

    test('create answers 201 and passes the input and the actor', async () => {
        const input = { new_cost: 5648, reason: 'Salah ketik', confirm_price: true };
        const res = await call('post', '/api/inventory/batches/5/cost-corrections', { ...input, batch_id: 99 });
        expect(res.status).toBe(201);
        expect(res.body).toEqual({ success: true, data: { id: 9 } });
        expect(res.headers['x-test-guard']).toBe(PURCHASE);
        expect(service.createCorrection).toHaveBeenCalledWith(5, input, ACTOR);
    });

    test('cancel passes the id and the actor', async () => {
        const res = await call('post', '/api/inventory/cost-corrections/9/cancel');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: { id: 9 } });
        expect(res.headers['x-test-guard']).toBe(PURCHASE);
        expect(service.cancelCorrection).toHaveBeenCalledWith(9, ACTOR);
    });

    test('list needs only view access', async () => {
        const res = await call('get', '/api/inventory/cost-corrections?status=pending');
        expect(res.status).toBe(200);
        expect(res.headers['x-test-guard']).toBe(VIEW);
    });
});

describe('doctor routes', () => {
    test('approve passes the id, the actor, the fingerprint and the note', async () => {
        const res = await call('post', '/api/drug-audit/cost-corrections/9/approve',
            { fingerprint: 'abc', decision_note: 'cocok' });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: { id: 9 } });
        expect(service.approveCorrection).toHaveBeenCalledWith(9, { ...ACTOR, isDoctor: false }, { fingerprint: 'abc', decision_note: 'cocok' });
    });

    test('approve says when the actor is a doctor, from role_id and never from the body', async () => {
        await call('post', '/api/drug-audit/cost-corrections/9/approve', { fingerprint: 'abc' }).set('x-test-role-id', '1');
        expect(service.approveCorrection).toHaveBeenLastCalledWith(9, { ...ACTOR, isDoctor: true }, expect.anything());
        await call('post', '/api/drug-audit/cost-corrections/9/approve', { fingerprint: 'abc', isDoctor: true });
        expect(service.approveCorrection).toHaveBeenLastCalledWith(9, { ...ACTOR, isDoctor: false }, expect.anything());
    });

    test('APPLY_MISMATCH is logged with its ids and counts, and the answer carries none of them', async () => {
        service.approveCorrection.mockRejectedValue(serviceError(500, 'APPLY_MISMATCH', 'Jumlah baris tidak sesuai.',
            { expected: 15, actual: 14, batchId: 292 }));
        const res = await call('post', '/api/drug-audit/cost-corrections/9/approve', { fingerprint: 'abc' });
        expect(res.status).toBe(500);
        expect(res.body).toEqual({ success: false, code: 'APPLY_MISMATCH', message: 'Jumlah baris tidak sesuai.' });
        expect(logger.error).toHaveBeenCalledWith('Drug audit route error', {
            code: 'APPLY_MISMATCH', correctionId: 9, batchId: 292, expected: 15, actual: 14,
            message: 'Jumlah baris tidak sesuai.'
        });
    });

    test('a refusal below 500 is not logged as an error', async () => {
        service.approveCorrection.mockRejectedValue(serviceError(403, 'SELF_APPROVAL', 'Harus dokter.'));
        await call('post', '/api/drug-audit/cost-corrections/9/approve', { fingerprint: 'abc' });
        expect(logger.error).not.toHaveBeenCalled();
    });

    test('reject passes the id, the actor and the note', async () => {
        const res = await call('post', '/api/drug-audit/cost-corrections/9/reject', { decision_note: 'salah' });
        expect(res.status).toBe(200);
        expect(service.rejectCorrection).toHaveBeenCalledWith(9, ACTOR, 'salah');
    });

    test.each([
        ['get', '/api/drug-audit/cost-corrections'],
        ['post', '/api/drug-audit/cost-corrections/9/approve'],
        ['post', '/api/drug-audit/cost-corrections/9/reject']
    ])('%s %s is refused without the doctor role', async (method, url) => {
        const res = await request(app)[method](url);
        expect(res.status).toBe(403);
        for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
    });
});

describe.each(['/api/inventory/cost-corrections', '/api/drug-audit/cost-corrections'])('GET %s', (url) => {
    test('returns the rows with pagination and the default page', async () => {
        const res = await call('get', url);
        expect(res.body).toEqual({
            success: true,
            data: [{ id: 9 }],
            pagination: { total: 1, limit: 50, offset: 0 }
        });
        expect(service.listCorrections).toHaveBeenCalledWith({ status: undefined, limit: 50, offset: 0 });
    });

    test('passes the status through and bounds limit and offset', async () => {
        await call('get', `${url}?status=all&limit=999&offset=-3`);
        expect(service.listCorrections).toHaveBeenLastCalledWith({ status: 'all', limit: 200, offset: 0 });
        await call('get', `${url}?status=approved&limit=0&offset=20`);
        expect(service.listCorrections).toHaveBeenLastCalledWith({ status: 'approved', limit: 1, offset: 20 });
    });

    test('an unknown status is refused by the service with 400', async () => {
        service.listCorrections.mockRejectedValue(serviceError(400, 'INVALID_STATUS', 'Status tidak valid'));
        const res = await call('get', `${url}?status=bogus`);
        expect(res.status).toBe(400);
        expect(res.body).toEqual({ success: false, code: 'INVALID_STATUS', message: 'Status tidak valid' });
        expect(service.listCorrections).toHaveBeenCalledWith(expect.objectContaining({ status: 'bogus' }));
    });
});

describe.each([
    ['/api/inventory/batches/:id/cost-correction/preview'],
    ['/api/inventory/batches/:id/cost-corrections'],
    ['/api/inventory/cost-corrections/:id/cancel'],
    ['/api/drug-audit/cost-corrections/:id/approve'],
    ['/api/drug-audit/cost-corrections/:id/reject']
])('POST %s', (path) => {
    test.each(['abc', '12abc', '0'])('refuses the id %s', async (id) => {
        const res = await call('post', path.replace(':id', id), { new_cost: 5648 });
        expect(res.status).toBe(400);
        expect(res.body).toEqual({ success: false, code: 'INVALID_ID', message: 'Pengajuan tidak valid' });
        for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
    });
});

describe('inventory error log', () => {
    test.each([
        ['/api/inventory/batches/5/cost-corrections', 'createCorrection', { batchId: 5 }],
        ['/api/inventory/cost-corrections/9/cancel', 'cancelCorrection', { correctionId: 9 }]
    ])('a 500 of %s is logged with its id', async (url, fn, ids) => {
        service[fn].mockRejectedValue(serviceError(500, 'APPLY_MISMATCH', 'Tidak sesuai.', { expected: 1, actual: 0 }));
        const res = await call('post', url);
        expect(res.body).toEqual({ success: false, code: 'APPLY_MISMATCH', message: 'Tidak sesuai.' });
        expect(logger.error).toHaveBeenCalledWith('Batch cost correction route error',
            { code: 'APPLY_MISMATCH', ...ids, expected: 1, actual: 0, message: 'Tidak sesuai.' });
    });
});

describe.each(ROUTES)('errors of %s %s', (method, url, fn) => {
    test('a service error keeps its status, code and data', async () => {
        service[fn].mockRejectedValue(serviceError(409, 'IMPACT_CHANGED', 'Dampak berubah.', { impact: { fingerprint: 'x' } }));
        const res = await call(method, url);
        expect(res.status).toBe(409);
        expect(res.body).toEqual({
            success: false,
            code: 'IMPACT_CHANGED',
            message: 'Dampak berubah.',
            data: { impact: { fingerprint: 'x' } }
        });
    });

    test('a service error without data has no data field', async () => {
        service[fn].mockRejectedValue(serviceError(404, 'BATCH_NOT_FOUND', 'Batch tidak ditemukan.'));
        const res = await call(method, url);
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ success: false, code: 'BATCH_NOT_FOUND', message: 'Batch tidak ditemukan.' });
    });

    test.each(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'])('%s answers 409', async (code) => {
        service[fn].mockRejectedValue(Object.assign(new Error('Deadlock found'), { code }));
        const res = await call(method, url);
        expect(res.status).toBe(409);
        expect(res.body).toEqual({ success: false, message: 'Sedang diproses, coba lagi' });
    });

    test('an unexpected error answers a generic 500 and is logged', async () => {
        service[fn].mockRejectedValue(Object.assign(new Error('secret table missing'), { code: 'ER_NO_SUCH_TABLE' }));
        const res = await call(method, url);
        expect(res.status).toBe(500);
        expect(res.body).toEqual({ success: false, message: 'Gagal memproses koreksi harga' });
        expect(logger.error).toHaveBeenCalledWith(expect.any(String),
            expect.objectContaining({ code: 'ER_NO_SUCH_TABLE', message: 'secret table missing' }));
    });
});
