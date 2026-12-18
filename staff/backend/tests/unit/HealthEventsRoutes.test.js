'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({ verifyStaffToken: (req, res, next) => next() }));

const { createHealthEventsRouter } = require('../../routes/health-events');
const { HealthEventError } = require('../../services/PatientHealthEvents');

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
const BIDAN = { id: 'U1', name: 'Bidan Satu', role: 'bidan', role_id: 3, is_superadmin: false };
const ADMIN = { id: 'U2', name: 'Admin', role: 'admin', role_id: 2, is_superadmin: false };

function makeService(overrides = {}) {
    return {
        listForPatient: jest.fn().mockResolvedValue([{ id: 1 }]),
        patientAge: jest.fn().mockResolvedValue(31),
        billSuggestions: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({ id: 11 }),
        update: jest.fn().mockResolvedValue({ id: 5 }),
        voidEvent: jest.fn().mockResolvedValue(undefined),
        confirm: jest.fn().mockResolvedValue({ id: 6 }),
        dismiss: jest.fn().mockResolvedValue({ dismissed: true }),
        ...overrides
    };
}

function buildApp(service, activityLogger, user = BIDAN) {
    const app = express();
    app.use(express.json());
    const staffAuth = (req, res, next) => { req.user = user; next(); };
    app.use('/api/health-events', createHealthEventsRouter({ service, activityLogger, verifyStaffToken: staffAuth, logger }));
    return app;
}

const makeLogger = () => ({ log: jest.fn().mockResolvedValue(1) });

describe('health events staff routes', () => {
    beforeEach(() => jest.clearAllMocks());

    test('GET returns events and age, no-store', async () => {
        const svc = makeService();
        const res = await request(buildApp(svc, makeLogger())).get('/api/health-events/patient/P1');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: { events: [{ id: 1 }], age: 31 } });
        expect(res.headers['cache-control']).toMatch(/no-store/);
    });

    test('invalid patient id answers 400 on every route', async () => {
        const app = buildApp(makeService(), makeLogger());
        const bad = 'a b';
        const results = await Promise.all([
            request(app).get(`/api/health-events/patient/${encodeURIComponent(bad)}`),
            request(app).get(`/api/health-events/patient/${encodeURIComponent(bad)}/bill-suggestions`),
            request(app).post(`/api/health-events/patient/${encodeURIComponent(bad)}`).send({}),
            request(app).post(`/api/health-events/patient/${encodeURIComponent(bad)}/bill-suggestions/dismiss`).send({ item_table: 'main', item_id: 1 }),
            request(app).put('/api/health-events/5').send({ patient_id: bad }),
            request(app).delete('/api/health-events/5').query({ patient_id: bad }),
            request(app).post('/api/health-events/5/confirm').send({ patient_id: bad })
        ]);
        results.forEach(res => {
            expect(res.status).toBe(400);
            expect(res.body.message).toBe('ID pasien tidak valid');
        });
    });

    test('POST creates as staff, logs once with ids only', async () => {
        const svc = makeService();
        const log = makeLogger();
        const res = await request(buildApp(svc, log)).post('/api/health-events/patient/P1')
            .send({ kind: 'pap_smear', event_date: '2026-01-02', detail: {}, mr_id: 'DRD1' });
        expect(res.status).toBe(201);
        expect(svc.create).toHaveBeenCalledWith('P1', expect.objectContaining({ kind: 'pap_smear' }),
            { source: 'staff', actorId: 'U1', mrId: 'DRD1' });
        expect(log.log).toHaveBeenCalledTimes(1);
        expect(log.log).toHaveBeenCalledWith('U1', 'Bidan Satu', 'health_event_create',
            JSON.stringify({ patient_id: 'P1', event_id: 11 }));
    });

    test('PUT updates a staff row and logs; a patient row is the service 404', async () => {
        const log = makeLogger();
        let res = await request(buildApp(makeService(), log)).put('/api/health-events/5').send({ patient_id: 'P1', kind: 'pap_smear' });
        expect(res.status).toBe(200);
        expect(log.log).toHaveBeenCalledWith('U1', 'Bidan Satu', 'health_event_update', JSON.stringify({ patient_id: 'P1', event_id: 5 }));

        const log2 = makeLogger();
        const svc = makeService({ update: jest.fn().mockRejectedValue(new HealthEventError(404, 'Catatan tidak ditemukan')) });
        res = await request(buildApp(svc, log2)).put('/api/health-events/5').send({ patient_id: 'P1' });
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ success: false, message: 'Catatan tidak ditemukan' });
        expect(log2.log).not.toHaveBeenCalled();
    });

    test('DELETE by bidan voids with default reason and logs', async () => {
        const svc = makeService();
        const log = makeLogger();
        const res = await request(buildApp(svc, log)).delete('/api/health-events/5').query({ patient_id: 'P1' });
        expect(res.status).toBe(200);
        expect(svc.voidEvent).toHaveBeenCalledWith(5, 'P1', { source: 'staff', actorId: 'U1', reason: 'Dihapus staf' });
        expect(log.log).toHaveBeenCalledWith('U1', 'Bidan Satu', 'health_event_void', JSON.stringify({ patient_id: 'P1', event_id: 5 }));
    });

    test('DELETE passes a given reason', async () => {
        const svc = makeService();
        await request(buildApp(svc, makeLogger())).delete('/api/health-events/5').query({ patient_id: 'P1', reason: 'Salah input' });
        expect(svc.voidEvent.mock.calls[0][2].reason).toBe('Salah input');
    });

    test('POST confirm by bidan logs once', async () => {
        const svc = makeService();
        const log = makeLogger();
        const res = await request(buildApp(svc, log)).post('/api/health-events/6/confirm')
            .send({ patient_id: 'P1', mr_id: 'DRD2', event_date: '2026-02-01' });
        expect(res.status).toBe(200);
        expect(svc.confirm).toHaveBeenCalledWith(6, 'P1', { event_date: '2026-02-01' }, { actorId: 'U1', mrId: 'DRD2' });
        expect(log.log).toHaveBeenCalledTimes(1);
        expect(log.log).toHaveBeenCalledWith('U1', 'Bidan Satu', 'health_event_confirm', JSON.stringify({ patient_id: 'P1', event_id: 6 }));
    });

    test('an admin may not void or confirm: 403 with the notes wording, service untouched', async () => {
        const svc = makeService();
        const log = makeLogger();
        const app = buildApp(svc, log, ADMIN);
        const del = await request(app).delete('/api/health-events/5').query({ patient_id: 'P1' });
        const conf = await request(app).post('/api/health-events/6/confirm').send({ patient_id: 'P1' });
        [del, conf].forEach(res => {
            expect(res.status).toBe(403);
            expect(res.body.message).toBe('Hanya dokter atau bidan yang dapat mengonfirmasi atau menghapus catatan');
        });
        expect(svc.voidEvent).not.toHaveBeenCalled();
        expect(svc.confirm).not.toHaveBeenCalled();
        expect(log.log).not.toHaveBeenCalled();
    });

    test('an admin may add and edit rows (anamnesa.edit, not closer-only)', async () => {
        const svc = makeService();
        const app = buildApp(svc, makeLogger(), ADMIN);
        expect((await request(app).post('/api/health-events/patient/P1').send({})).status).toBe(201);
        expect((await request(app).put('/api/health-events/5').send({ patient_id: 'P1' })).status).toBe(200);
    });

    test('dismiss validates the item id, calls the service and logs', async () => {
        const svc = makeService();
        const log = makeLogger();
        const app = buildApp(svc, log);
        const badRes = await request(app).post('/api/health-events/patient/P1/bill-suggestions/dismiss').send({ item_table: 'main', item_id: 'x' });
        expect(badRes.status).toBe(400);
        const res = await request(app).post('/api/health-events/patient/P1/bill-suggestions/dismiss').send({ item_table: 'main', item_id: 9 });
        expect(res.status).toBe(200);
        expect(svc.dismiss).toHaveBeenCalledWith('P1', 'main', 9, 'U1');
        expect(log.log).toHaveBeenCalledTimes(1);
        expect(log.log).toHaveBeenCalledWith('U1', 'Bidan Satu', 'health_bill_suggestion_dismiss',
            JSON.stringify({ patient_id: 'P1', item_table: 'main', item_id: 9 }));
    });

    test('bill-suggestions GET returns the service data', async () => {
        const svc = makeService({ billSuggestions: jest.fn().mockResolvedValue([{ kind: 'iud_pasang' }]) });
        const res = await request(buildApp(svc, makeLogger())).get('/api/health-events/patient/P1/bill-suggestions');
        expect(res.body).toEqual({ success: true, data: [{ kind: 'iud_pasang' }] });
    });

    test('service errors map to their status, unexpected ones to 500', async () => {
        let svc = makeService({ create: jest.fn().mockRejectedValue(new HealthEventError(400, 'Tanggal tidak valid')) });
        let res = await request(buildApp(svc, makeLogger())).post('/api/health-events/patient/P1').send({});
        expect(res.status).toBe(400);
        expect(res.body.message).toBe('Tanggal tidak valid');
        svc = makeService({ create: jest.fn().mockRejectedValue(new Error('boom')) });
        res = await request(buildApp(svc, makeLogger())).post('/api/health-events/patient/P1').send({});
        expect(res.status).toBe(500);
        expect(res.body.message).not.toMatch(/boom/);
    });

    test('a failing activity log never fails the request', async () => {
        const log = { log: jest.fn().mockRejectedValue(new Error('db down')) };
        const res = await request(buildApp(makeService(), log)).post('/api/health-events/patient/P1').send({});
        expect(res.status).toBe(201);
        expect(logger.warn).toHaveBeenCalled();
    });

    test('invalid numeric id answers 400', async () => {
        const res = await request(buildApp(makeService(), makeLogger())).put('/api/health-events/abc').send({ patient_id: 'P1' });
        expect(res.status).toBe(400);
    });
});
