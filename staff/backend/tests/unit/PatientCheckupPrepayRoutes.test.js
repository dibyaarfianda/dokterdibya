'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({ verifyPatientToken: (req, res, next) => next() }));

const { createPatientCheckupPrepayRouter } = require('../../routes/patient-checkup-prepay');
const { PremiumError } = require('../../services/PremiumPaymentService');

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
const REF = 'DPK-00000000-0000-4000-8000-000000000001';

function patientAuth(req, res, next) {
    if (req.get('x-test-patient')) {
        req.patient = { id: req.get('x-test-patient') };
        return next();
    }
    return res.status(401).json({ success: false, message: 'Missing authorization header' });
}

function buildApp({ service, db = {}, estimates, refundRequests = {} }) {
    const app = express();
    app.use(express.json());
    app.use('/api/patient/checkup-prepay', createPatientCheckupPrepayRouter({ service, db, estimates, refundRequests, verifyPatientToken: patientAuth, logger }));
    return app;
}

describe('patient checkup prepay routes', () => {
    beforeEach(() => jest.clearAllMocks());

    test.each([
        ['get', '/api/patient/checkup-prepay/status'],
        ['post', '/api/patient/checkup-prepay/checkout'],
        ['get', `/api/patient/checkup-prepay/orders/${REF}`]
    ])('%s %s requires a patient session', async (method, url) => {
        const res = await request(buildApp({ service: {} }))[method](url);
        expect(res.status).toBe(401);
    });

    test('status is read for the session patient and is never cached', async () => {
        const service = { getStatus: jest.fn().mockResolvedValue({ availability: { available: false }, estimates: [], balances: [], orders: [], payment_methods: [] }) };
        const res = await request(buildApp({ service })).get('/api/patient/checkup-prepay/status?patient_id=P9999').set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(service.getStatus).toHaveBeenCalledWith('P0001');
        expect(res.headers['cache-control']).toMatch(/no-store/);
        expect(res.headers.pragma).toBe('no-cache');
    });

    test('checkout passes only category and method; amount and patient never come from the body', async () => {
        const order = { order_ref: REF, status: 'pending', amount_idr: 115000 };
        const service = { createOrder: jest.fn().mockResolvedValue(order) };
        const db = { query: jest.fn().mockResolvedValue([[{ full_name: 'Bu Pasien', email: 'p@example.com', phone: '6281' }]]) };
        const res = await request(buildApp({ service, db }))
            .post('/api/patient/checkup-prepay/checkout')
            .set('x-test-patient', 'P0001')
            .send({ category: 'obstetri', payment_method: 'qris', amount_idr: 1, patient_id: 'P9999' });

        expect(res.status).toBe(201);
        expect(res.body.order).toEqual(order);
        expect(service.createOrder).toHaveBeenCalledWith({
            patient: { id: 'P0001', email: 'p@example.com', name: 'Bu Pasien', phone: '6281' },
            category: 'obstetri',
            paymentMethod: 'qris'
        });
    });

    describe('saldo top-up', () => {
        const profileDb = () => ({ query: jest.fn().mockResolvedValue([[{ full_name: 'Bu Pasien', email: 'p@example.com', phone: '6281' }]]) });

        test('topup-fees returns the service list, never cached', async () => {
            const methods = [{ key: 'va_bni', label: 'VA BNI', type: 'va', fee_idr: 4000 }];
            const service = { getTopupAvailability: jest.fn().mockResolvedValue({ available: true, mode: 'live' }), getTopupFees: jest.fn().mockResolvedValue(methods) };
            const res = await request(buildApp({ service })).get('/api/patient/checkup-prepay/topup-fees').set('x-test-patient', 'P0001');
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ success: true, available: true, methods });
            expect(service.getTopupAvailability).toHaveBeenCalledWith('P0001');
            expect(res.headers['cache-control']).toMatch(/no-store/);
        });

        test('topup-fees returns no methods and calls no fee lookup when top-up is unavailable', async () => {
            const service = { getTopupAvailability: jest.fn().mockResolvedValue({ available: false, reason: 'topup_not_open_yet' }), getTopupFees: jest.fn() };
            const res = await request(buildApp({ service })).get('/api/patient/checkup-prepay/topup-fees').set('x-test-patient', 'P0001');
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ success: true, available: false, methods: [] });
            expect(service.getTopupFees).not.toHaveBeenCalled();
        });

        test('topup-checkout passes amount, method and the profile to createTopupOrder', async () => {
            const order = { order_ref: REF, status: 'pending', amount_idr: 104000 };
            const service = { createTopupOrder: jest.fn().mockResolvedValue(order) };
            const res = await request(buildApp({ service, db: profileDb() }))
                .post('/api/patient/checkup-prepay/topup-checkout').set('x-test-patient', 'P0001')
                .send({ amount_idr: 100000, payment_method: 'va_bni', patient_id: 'P9999' });
            expect(res.status).toBe(201);
            expect(res.body).toEqual({ success: true, order });
            expect(service.createTopupOrder).toHaveBeenCalledWith({
                patient: { id: 'P0001', email: 'p@example.com', name: 'Bu Pasien', phone: '6281' },
                amountIdr: 100000,
                paymentMethod: 'va_bni'
            });
        });

        test.each([
            ['string amount', { amount_idr: '100000', payment_method: 'va_bni' }],
            ['missing amount', { payment_method: 'va_bni' }],
            ['missing method', { amount_idr: 100000 }]
        ])('topup-checkout rejects %s with 400 before the service', async (_name, body) => {
            const service = { createTopupOrder: jest.fn() };
            const res = await request(buildApp({ service, db: profileDb() }))
                .post('/api/patient/checkup-prepay/topup-checkout').set('x-test-patient', 'P0001').send(body);
            expect(res.status).toBe(400);
            if (_name === 'string amount') expect(res.body.message).toBe('Nominal isi saldo wajib diisi');
            expect(service.createTopupOrder).not.toHaveBeenCalled();
        });

        test.each([
            ['SALDO_CAP', 409], ['TOO_MANY_PENDING', 429], ['FEE_UNAVAILABLE', 503], ['GATEWAY_NOT_CONFIGURED', 503]
        ])('topup-checkout maps %s to %i', async (code, status) => {
            const service = { createTopupOrder: jest.fn().mockRejectedValue(new PremiumError(code, 'pesan', status)) };
            const res = await request(buildApp({ service, db: profileDb() }))
                .post('/api/patient/checkup-prepay/topup-checkout').set('x-test-patient', 'P0001')
                .send({ amount_idr: 100000, payment_method: 'va_bni' });
            expect(res.status).toBe(status);
            expect(res.body.code).toBe(code);
        });
    });

    describe('clinic bill VA', () => {
        const profileDb = () => ({ query: jest.fn().mockResolvedValue([[{ full_name: 'Bu Pasien', email: 'p@example.com', phone: '6281' }]]) });
        const methods = [{ key: 'va_bni', label: 'VA BNI', type: 'va' }];

        test('GET bill returns the service bill for the token patient, never cached', async () => {
            const bill = { mr_id: 'DRD1700', status: 'confirmed', total_idr: 255000, va_allowed: true };
            const service = {
                getBillPayAvailability: jest.fn().mockResolvedValue({ available: true, mode: 'live' }),
                getBillForPatient: jest.fn().mockResolvedValue(bill),
                billPaymentMethodList: jest.fn().mockReturnValue(methods)
            };
            const res = await request(buildApp({ service })).get('/api/patient/checkup-prepay/bill/DRD1700?patient_id=P9999').set('x-test-patient', 'P0001');
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ success: true, available: true, bill, methods });
            expect(service.getBillForPatient).toHaveBeenCalledWith('P0001', 'DRD1700');
            expect(res.headers['cache-control']).toMatch(/no-store/);
        });

        test('GET bill when not available returns no bill and runs no bill query', async () => {
            const service = {
                getBillPayAvailability: jest.fn().mockResolvedValue({ available: false, mode: 'live', reason: 'bill_pay_not_open_yet' }),
                getBillForPatient: jest.fn(),
                billPaymentMethodList: jest.fn().mockReturnValue(methods)
            };
            const res = await request(buildApp({ service })).get('/api/patient/checkup-prepay/bill/DRD1700').set('x-test-patient', 'P0001');
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ success: true, available: false, bill: null, methods: [] });
            expect(service.getBillForPatient).not.toHaveBeenCalled();
        });

        test("GET bill of another patient's visit answers the service 404", async () => {
            const service = {
                getBillPayAvailability: jest.fn().mockResolvedValue({ available: true, mode: 'live' }),
                getBillForPatient: jest.fn().mockRejectedValue(new PremiumError('BILL_NOT_FOUND', 'Tagihan tidak ditemukan', 404)),
                billPaymentMethodList: jest.fn().mockReturnValue(methods)
            };
            const res = await request(buildApp({ service })).get('/api/patient/checkup-prepay/bill/DRD0001').set('x-test-patient', 'P0002');
            expect(res.status).toBe(404);
            expect(res.body).toEqual({ success: false, code: 'BILL_NOT_FOUND', message: 'Tagihan tidak ditemukan' });
            expect(service.getBillForPatient).toHaveBeenCalledWith('P0002', 'DRD0001');
        });

        test('bill checkout passes mr id, method and profile; amount and patient never come from the body', async () => {
            const order = { order_ref: REF, status: 'pending', amount_idr: 255000 };
            const service = { createBillOrder: jest.fn().mockResolvedValue(order) };
            const res = await request(buildApp({ service, db: profileDb() }))
                .post('/api/patient/checkup-prepay/bill/DRD1700/checkout').set('x-test-patient', 'P0001')
                .send({ payment_method: 'va_bni', amount_idr: 1, patient_id: 'P9999', mr_id: 'DRD0001' });
            expect(res.status).toBe(201);
            expect(res.body).toEqual({ success: true, order });
            expect(service.createBillOrder).toHaveBeenCalledWith({
                patient: { id: 'P0001', email: 'p@example.com', name: 'Bu Pasien', phone: '6281' },
                mrId: 'DRD1700',
                paymentMethod: 'va_bni'
            });
        });

        test.each([['missing body', undefined], ['non string method', { payment_method: 5 }], ['empty method', { payment_method: '' }]])(
            'bill checkout rejects %s with 400 before the service', async (_name, body) => {
                const service = { createBillOrder: jest.fn() };
                const res = await request(buildApp({ service, db: profileDb() }))
                    .post('/api/patient/checkup-prepay/bill/DRD1700/checkout').set('x-test-patient', 'P0001').send(body);
                expect(res.status).toBe(400);
                expect(service.createBillOrder).not.toHaveBeenCalled();
            });

        test('bill checkout maps a service error through fail()', async () => {
            const service = { createBillOrder: jest.fn().mockRejectedValue(new PremiumError('BILL_NOT_PAYABLE', 'Tagihan ini sudah lunas. Terima kasih.', 409)) };
            const res = await request(buildApp({ service, db: profileDb() }))
                .post('/api/patient/checkup-prepay/bill/DRD1700/checkout').set('x-test-patient', 'P0001').send({ payment_method: 'va_bni' });
            expect(res.status).toBe(409);
            expect(res.body.code).toBe('BILL_NOT_PAYABLE');
        });

        test('cash choice: main bill passes the session patient and mr id only, never cached', async () => {
            const result = { cash_chosen_at: '2026-12-10T03:30:00.000Z', open_order: null };
            const service = { chooseCash: jest.fn().mockResolvedValue(result) };
            const res = await request(buildApp({ service }))
                .post('/api/patient/checkup-prepay/bill/DRD1700/cash').set('x-test-patient', 'P0001')
                .send({ patient_id: 'P9999', mr_id: 'DRD0001', payment_method: 'va_bni' });
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ success: true, ...result });
            expect(service.chooseCash).toHaveBeenCalledWith({ patientId: 'P0001', mrId: 'DRD1700' });
            expect(res.headers['cache-control']).toMatch(/no-store/);
        });

        test('cash choice: additional bill passes a parsed integer id; a bad id is 404 before the service', async () => {
            const open = { order_ref: REF, status: 'pending' };
            const service = { chooseCash: jest.fn().mockResolvedValue({ cash_chosen_at: 'x', open_order: open }) };
            const res = await request(buildApp({ service })).post('/api/patient/checkup-prepay/bill/DRD1700/additional/5/cash').set('x-test-patient', 'P0001');
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ success: true, cash_chosen_at: 'x', open_order: open });
            expect(service.chooseCash).toHaveBeenCalledWith({ patientId: 'P0001', mrId: 'DRD1700', additionalId: 5 });

            const bad = await request(buildApp({ service })).post('/api/patient/checkup-prepay/bill/DRD1700/additional/abc/cash').set('x-test-patient', 'P0001');
            expect(bad.status).toBe(404);
            expect(service.chooseCash).toHaveBeenCalledTimes(1);
        });

        test('cash choice: service errors pass through (404 and 409)', async () => {
            const notFound = { chooseCash: jest.fn().mockRejectedValue(new PremiumError('BILL_NOT_FOUND', 'Tagihan tidak ditemukan', 404)) };
            const res404 = await request(buildApp({ service: notFound })).post('/api/patient/checkup-prepay/bill/DRD0001/cash').set('x-test-patient', 'P0002');
            expect(res404.status).toBe(404);
            expect(res404.body).toEqual({ success: false, code: 'BILL_NOT_FOUND', message: 'Tagihan tidak ditemukan' });
            const paid = { chooseCash: jest.fn().mockRejectedValue(new PremiumError('BILL_NOT_PAYABLE', 'Tagihan ini sudah lunas.', 409)) };
            const res409 = await request(buildApp({ service: paid })).post('/api/patient/checkup-prepay/bill/DRD1700/additional/5/cash').set('x-test-patient', 'P0001');
            expect(res409.status).toBe(409);
            expect(res409.body.code).toBe('BILL_NOT_PAYABLE');
        });

        test('GET additional bill passes the session patient, mr id and a parsed integer id, never cached', async () => {
            const bill = { mr_id: 'DRD1700', additional_billing_id: 5, status: 'confirmed', va_allowed: true };
            const service = {
                getBillPayAvailability: jest.fn().mockResolvedValue({ available: true, mode: 'live' }),
                getAdditionalBillForPatient: jest.fn().mockResolvedValue(bill),
                billPaymentMethodList: jest.fn().mockReturnValue(methods)
            };
            const res = await request(buildApp({ service })).get('/api/patient/checkup-prepay/bill/DRD1700/additional/5?patient_id=P9999').set('x-test-patient', 'P0001');
            expect(res.status).toBe(200);
            expect(res.body).toEqual({ success: true, available: true, bill, methods });
            expect(service.getAdditionalBillForPatient).toHaveBeenCalledWith('P0001', 'DRD1700', 5);
            expect(res.headers['cache-control']).toMatch(/no-store/);
        });

        test('GET additional bill when not available returns no bill', async () => {
            const service = {
                getBillPayAvailability: jest.fn().mockResolvedValue({ available: false, mode: 'live' }),
                getAdditionalBillForPatient: jest.fn(),
                billPaymentMethodList: jest.fn().mockReturnValue(methods)
            };
            const res = await request(buildApp({ service })).get('/api/patient/checkup-prepay/bill/DRD1700/additional/5').set('x-test-patient', 'P0001');
            expect(res.body).toEqual({ success: true, available: false, bill: null, methods: [] });
            expect(service.getAdditionalBillForPatient).not.toHaveBeenCalled();
        });

        test('GET additional bill maps the service 404 and rejects a non numeric id before the service', async () => {
            const service = {
                getBillPayAvailability: jest.fn().mockResolvedValue({ available: true, mode: 'live' }),
                getAdditionalBillForPatient: jest.fn().mockRejectedValue(new PremiumError('BILL_NOT_FOUND', 'Tagihan tidak ditemukan', 404)),
                billPaymentMethodList: jest.fn().mockReturnValue(methods)
            };
            const app = buildApp({ service });
            const missing = await request(app).get('/api/patient/checkup-prepay/bill/DRD0001/additional/5').set('x-test-patient', 'P0002');
            expect(missing.status).toBe(404);
            expect(missing.body.code).toBe('BILL_NOT_FOUND');
            service.getAdditionalBillForPatient.mockClear();
            for (const id of ['abc', '0', '5abc', '1.5']) {
                const res = await request(app).get(`/api/patient/checkup-prepay/bill/DRD0001/additional/${id}`).set('x-test-patient', 'P0002');
                expect(res.status).toBe(404);
            }
            expect(service.getAdditionalBillForPatient).not.toHaveBeenCalled();
        });

        test('additional bill checkout passes only mr id, integer id, method and profile', async () => {
            const order = { order_ref: REF, status: 'pending', amount_idr: 90000 };
            const service = { createAdditionalBillOrder: jest.fn().mockResolvedValue(order) };
            const res = await request(buildApp({ service, db: profileDb() }))
                .post('/api/patient/checkup-prepay/bill/DRD1700/additional/5/checkout').set('x-test-patient', 'P0001')
                .send({ payment_method: 'va_bni', amount_idr: 1, patient_id: 'P9999', additional_id: 9 });
            expect(res.status).toBe(201);
            expect(res.body).toEqual({ success: true, order });
            expect(service.createAdditionalBillOrder).toHaveBeenCalledWith({
                patient: { id: 'P0001', email: 'p@example.com', name: 'Bu Pasien', phone: '6281' },
                mrId: 'DRD1700',
                additionalId: 5,
                paymentMethod: 'va_bni'
            });
        });

        test('additional bill checkout rejects a missing method with 400, a bad id with 404, maps service errors', async () => {
            const service = { createAdditionalBillOrder: jest.fn().mockRejectedValue(new PremiumError('BILL_NOT_PAYABLE', 'Tagihan ini sudah lunas. Terima kasih.', 409)) };
            const app = buildApp({ service, db: profileDb() });
            const noMethod = await request(app).post('/api/patient/checkup-prepay/bill/DRD1700/additional/5/checkout').set('x-test-patient', 'P0001').send({});
            expect(noMethod.status).toBe(400);
            const badId = await request(app).post('/api/patient/checkup-prepay/bill/DRD1700/additional/x/checkout').set('x-test-patient', 'P0001').send({ payment_method: 'va_bni' });
            expect(badId.status).toBe(404);
            expect(service.createAdditionalBillOrder).not.toHaveBeenCalled();
            const conflict = await request(app).post('/api/patient/checkup-prepay/bill/DRD1700/additional/5/checkout').set('x-test-patient', 'P0001').send({ payment_method: 'va_bni' });
            expect(conflict.status).toBe(409);
            expect(conflict.body.code).toBe('BILL_NOT_PAYABLE');
        });

        test('additional bill routes require a patient session', async () => {
            const app = buildApp({ service: {} });
            expect((await request(app).get('/api/patient/checkup-prepay/bill/DRD1700/additional/5')).status).toBe(401);
            expect((await request(app).post('/api/patient/checkup-prepay/bill/DRD1700/additional/5/checkout')).status).toBe(401);
        });

        test('both bill routes require a patient session', async () => {
            const app = buildApp({ service: {} });
            expect((await request(app).get('/api/patient/checkup-prepay/bill/DRD1700')).status).toBe(401);
            expect((await request(app).post('/api/patient/checkup-prepay/bill/DRD1700/checkout')).status).toBe(401);
        });
    });

    test.each([
        ['missing body', undefined],
        ['missing method', { category: 'obstetri' }],
        ['non string category', { category: ['obstetri'], payment_method: 'qris' }]
    ])('checkout rejects %s with 400', async (_name, body) => {
        const service = { createOrder: jest.fn() };
        const res = await request(buildApp({ service, db: { query: jest.fn() } }))
            .post('/api/patient/checkup-prepay/checkout').set('x-test-patient', 'P0001').send(body);
        expect(res.status).toBe(400);
        expect(service.createOrder).not.toHaveBeenCalled();
    });

    test('maps business errors such as "not open yet" to their status and code', async () => {
        const service = { createOrder: jest.fn().mockRejectedValue(new PremiumError('PREPAY_NOT_AVAILABLE', 'Pembayaran di muka segera tersedia.', 403)) };
        const db = { query: jest.fn().mockResolvedValue([[{}]]) };
        const res = await request(buildApp({ service, db }))
            .post('/api/patient/checkup-prepay/checkout').set('x-test-patient', 'P0001').send({ category: 'obstetri', payment_method: 'qris' });
        expect(res.status).toBe(403);
        expect(res.body).toEqual({ success: false, code: 'PREPAY_NOT_AVAILABLE', message: 'Pembayaran di muka segera tersedia.' });
    });

    test('hides unexpected errors behind a generic message', async () => {
        const service = { getStatus: jest.fn().mockRejectedValue(new Error("Unknown column 'order_type' in 'where clause'")) };
        const res = await request(buildApp({ service })).get('/api/patient/checkup-prepay/status').set('x-test-patient', 'P0001');
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toMatch(/order_type|column/);
    });

    test('a malformed order reference is not looked up', async () => {
        const service = { getOrderForPatient: jest.fn() };
        const res = await request(buildApp({ service })).get('/api/patient/checkup-prepay/orders/PRM-1').set('x-test-patient', 'P0001');
        expect(res.status).toBe(404);
        expect(service.getOrderForPatient).not.toHaveBeenCalled();
    });

    test('returns the patient own order for polling, and 404 for anyone else', async () => {
        const service = { getOrderForPatient: jest.fn(async (patientId) => (patientId === 'P0001' ? { order_ref: REF, status: 'paid' } : null)) };
        const app = buildApp({ service });
        const own = await request(app).get(`/api/patient/checkup-prepay/orders/${REF}`).set('x-test-patient', 'P0001');
        expect(own.status).toBe(200);
        expect(own.body.order.status).toBe('paid');
        const other = await request(app).get(`/api/patient/checkup-prepay/orders/${REF}`).set('x-test-patient', 'P0002');
        expect(other.status).toBe(404);
    });
});

describe('saldo and withdrawal requests (Tahap 3)', () => {
    const BASE = '/api/patient/checkup-prepay';
    beforeEach(() => jest.clearAllMocks());

    test.each([
        ['get', `${BASE}/saldo`],
        ['post', `${BASE}/refund-requests`],
        ['post', `${BASE}/refund-requests/7/cancel`]
    ])('%s %s requires a patient session', async (method, url) => {
        const res = await request(buildApp({ service: {}, refundRequests: {} }))[method](url);
        expect(res.status).toBe(401);
    });

    test('GET /saldo reads only the session patient and is never cached', async () => {
        const saldo = { balances: { live: 255000, sandbox: 0 }, available_idr: 55000, history: [], requests: [] };
        const refundRequests = { getSaldo: jest.fn().mockResolvedValue(saldo) };
        const service = { getTopupAvailability: jest.fn().mockResolvedValue({ available: true, mode: 'live', reason: null }) };
        const res = await request(buildApp({ service, refundRequests })).get(`${BASE}/saldo?patient_id=P9999`).set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, ...saldo, topup_available: true });
        expect(service.getTopupAvailability).toHaveBeenCalledWith('P0001');
        expect(refundRequests.getSaldo).toHaveBeenCalledWith('P0001');
        expect(res.headers['cache-control']).toMatch(/no-store/);
    });

    test('GET /saldo reports topup_available false when top-up is closed or the check throws, and still returns the saldo', async () => {
        const saldo = { balances: { live: 1, sandbox: 0 }, available_idr: 1, history: [], requests: [] };
        const refundRequests = { getSaldo: jest.fn().mockResolvedValue(saldo) };
        const closed = { getTopupAvailability: jest.fn().mockResolvedValue({ available: false, mode: 'live', reason: 'topup_not_open_yet' }) };
        const first = await request(buildApp({ service: closed, refundRequests })).get(`${BASE}/saldo`).set('x-test-patient', 'P0001');
        expect(first.body).toEqual({ success: true, ...saldo, topup_available: false });
        const broken = { getTopupAvailability: jest.fn().mockRejectedValue(new Error('db down')) };
        const second = await request(buildApp({ service: broken, refundRequests })).get(`${BASE}/saldo`).set('x-test-patient', 'P0001');
        expect(second.status).toBe(200);
        expect(second.body).toEqual({ success: true, ...saldo, topup_available: false });
        expect(logger.warn).toHaveBeenCalled();
    });

    test('POST /refund-requests uses the session patient and its stored name, never the body', async () => {
        const refundRequests = { createRequest: jest.fn().mockResolvedValue({ id: 5, status: 'pending' }) };
        const db = { query: jest.fn().mockResolvedValue([[{ full_name: 'Ny. Siti Aminah' }]]) };
        const res = await request(buildApp({ service: {}, db, refundRequests }))
            .post(`${BASE}/refund-requests`).set('x-test-patient', 'P0001')
            .send({ amount_idr: 200000, bank_name: 'BCA', account_number: '1234567890', account_holder: 'Siti Aminah', request_key: 'req-key-aaaaaaaaaaaa', patient_id: 'P9999', patient_name: 'X' });
        expect(res.status).toBe(201);
        expect(res.body).toEqual({ success: true, data: { id: 5, status: 'pending' } });
        expect(res.headers['cache-control']).toMatch(/no-store/);
        expect(db.query).toHaveBeenCalledWith(expect.stringContaining('FROM patients WHERE id = ?'), ['P0001']);
        expect(refundRequests.createRequest).toHaveBeenCalledWith({
            patient: { id: 'P0001', name: 'Ny. Siti Aminah' },
            amountIdr: 200000,
            bankName: 'BCA',
            accountNumber: '1234567890',
            accountHolder: 'Siti Aminah',
            requestKey: 'req-key-aaaaaaaaaaaa'
        });
    });

    test('business errors keep their status, code and message', async () => {
        const refundRequests = { createRequest: jest.fn().mockRejectedValue(new PremiumError('SANDBOX_SALDO', 'Saldo uji tidak dapat dicairkan', 400)) };
        const db = { query: jest.fn().mockResolvedValue([[{ full_name: 'Uji' }]]) };
        const res = await request(buildApp({ service: {}, db, refundRequests }))
            .post(`${BASE}/refund-requests`).set('x-test-patient', 'P0001').send({ amount_idr: 10000 });
        expect(res.status).toBe(400);
        expect(res.body).toEqual({ success: false, code: 'SANDBOX_SALDO', message: 'Saldo uji tidak dapat dicairkan' });
    });

    test('POST /refund-requests/:id/cancel cancels the session patient own request', async () => {
        const refundRequests = { cancelRequest: jest.fn().mockResolvedValue({ id: 7, status: 'cancelled' }) };
        const app = buildApp({ service: {}, refundRequests });
        const res = await request(app).post(`${BASE}/refund-requests/7/cancel`).set('x-test-patient', 'P0001').send({ patient_id: 'P9999' });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: { id: 7, status: 'cancelled' } });
        expect(refundRequests.cancelRequest).toHaveBeenCalledWith({ patientId: 'P0001', id: 7 });

        const bad = await request(app).post(`${BASE}/refund-requests/7%20OR%201/cancel`).set('x-test-patient', 'P0001');
        expect(bad.status).toBe(404);
        expect(refundRequests.cancelRequest).toHaveBeenCalledTimes(1);
    });
});

describe('GET /suggestion', () => {
    const URL = '/api/patient/checkup-prepay/suggestion';
    const priced = (over) => ({
        id: 1, code: 'hamil_a', name: 'Paket A', description: '', category: 'obstetri', week_min: 20, week_max: 28,
        sort_order: 10, is_active: true, ready: true, amount_idr: 255000, raw_total: 255000, issues: [],
        items: [{ name: 'USG', quantity: 1, subtotal: 255000 }], ...over
    });
    const pregnancyRow = { id: 5, hpht: '2026-06-14', hpl: null };
    const makeDb = () => ({ query: jest.fn().mockResolvedValueOnce([[pregnancyRow]]) });
    const makeEstimates = (packages) => ({ priceAll: jest.fn().mockResolvedValue({ priced_at: 'now', packages }) });

    test('requires a patient session', async () => {
        const res = await request(buildApp({ service: {}, estimates: makeEstimates([]) })).get(`${URL}?date=2026-11-29&category=obstetri`);
        expect(res.status).toBe(401);
    });

    test('suggests the package for the gestational age and reads only the session patient', async () => {
        const db = makeDb();
        const estimates = makeEstimates([
            priced({ id: 2, code: 'hamil_b', sort_order: 20, week_min: 20, week_max: 30 }),
            priced({ id: 1, code: 'hamil_a', sort_order: 10 }),
            priced({ id: 3, code: 'gyn', category: 'gyn_repro' }),
            priced({ id: 4, code: 'hamil_nr', ready: false, week_min: 24, week_max: 24, sort_order: 1 })
        ]);
        const res = await request(buildApp({ service: {}, db, estimates }))
            .get(`${URL}?date=2026-11-29&category=obstetri&patient_id=P9999`).set('x-test-patient', 'P0001');

        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toMatch(/no-store/);
        expect(res.body).toMatchObject({ success: true, weeks: 24, days: 0, source: 'hpht', suggested_code: 'hamil_a' });
        expect(res.body.packages.map(p => p.code)).toEqual(['hamil_a', 'hamil_b']);
        expect(res.body.packages[0]).not.toHaveProperty('id');
        for (const call of db.query.mock.calls) expect(call[1]).toContain('P0001');
        expect(JSON.stringify(db.query.mock.calls)).not.toContain('P9999');
    });

    test('no ongoing pregnancy returns no weeks and no suggestion but still lists the packages', async () => {
        const db = { query: jest.fn().mockResolvedValueOnce([[]]) };
        const estimates = makeEstimates([priced({ id: 1, code: 'hamil_a', week_min: 0, week_max: 42 })]);
        const res = await request(buildApp({ service: {}, db, estimates }))
            .get(`${URL}?date=2026-11-29&category=obstetri`).set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(db.query).toHaveBeenCalledTimes(1);
        expect(res.body).toMatchObject({ success: true, weeks: null, days: null, source: null, suggested_code: null });
        expect(res.body.packages.map(p => p.code)).toEqual(['hamil_a']);
        expect(JSON.stringify(res.body)).not.toMatch(/ended|keguguran|lahir_mati|outcome/);
    });

    test('the router takes no endState option and never reads the pregnancy outcome tables', async () => {
        expect(require('fs').readFileSync(require('path').join(__dirname, '../../routes/patient-checkup-prepay.js'), 'utf8')).not.toMatch(/endState|trackerEndState|PregnancyEnd/);
    });

    test('dates the suggestion from the ongoing pregnancy row (HPL first), never from USG records', async () => {
        const db = { query: jest.fn().mockResolvedValueOnce([[{ id: 5, hpht: '2026-06-01', hpl: '2027-03-21' }]]) };
        const estimates = makeEstimates([priced({ id: 1, code: 'hamil_a' })]);
        const res = await request(buildApp({ service: {}, db, estimates }))
            .get(`${URL}?date=2026-11-29&category=obstetri`).set('x-test-patient', 'P0001');
        expect(res.body).toMatchObject({ weeks: 24, days: 0, source: 'hpl', suggested_code: 'hamil_a' });
        expect(db.query).toHaveBeenCalledTimes(1);
        expect(db.query.mock.calls[0][0]).toMatch(/FROM pregnancies/);
        expect(db.query.mock.calls[0][0]).toMatch(/status = 'ongoing'/);
        expect(db.query.mock.calls[0][1]).toEqual(['P0001']);
        expect(JSON.stringify(db.query.mock.calls)).not.toMatch(/record_type/);
    });

    test('a non-obstetri category has no weeks and no suggestion, and the patient records are not read', async () => {
        const db = { query: jest.fn() };
        const estimates = makeEstimates([priced({ id: 3, code: 'gyn', category: 'gyn_repro', week_min: null, week_max: null })]);
        const res = await request(buildApp({ service: {}, db, estimates }))
            .get(`${URL}?date=2026-11-29&category=gyn_repro`).set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ weeks: null, days: null, source: null, suggested_code: null });
        expect(res.body.packages.map(p => p.code)).toEqual(['gyn']);
        expect(db.query).not.toHaveBeenCalled();
    });

    test('an unknown pregnancy age returns null weeks but still lists the packages', async () => {
        const db = { query: jest.fn().mockResolvedValue([[]]) };
        const estimates = makeEstimates([priced({})]);
        const res = await request(buildApp({ service: {}, db, estimates }))
            .get(`${URL}?date=2026-11-29&category=obstetri`).set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ weeks: null, days: null, source: null, suggested_code: null });
        expect(res.body.packages).toHaveLength(1);
    });

    test.each([
        ['an impossible calendar date', '2026-02-30', 'obstetri'],
        ['a malformed date', '29-11-2026', 'obstetri'],
        ['a missing date', '', 'obstetri'],
        ['an unknown category', '2026-11-29', 'plastik']
    ])('rejects %s with 400', async (_name, date, category) => {
        const estimates = makeEstimates([]);
        const res = await request(buildApp({ service: {}, db: { query: jest.fn() }, estimates }))
            .get(`${URL}?date=${date}&category=${category}`).set('x-test-patient', 'P0001');
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(estimates.priceAll).not.toHaveBeenCalled();
    });
});
