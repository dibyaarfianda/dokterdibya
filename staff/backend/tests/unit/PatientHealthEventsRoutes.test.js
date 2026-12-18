'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({ verifyPatientToken: (req, res, next) => next() }));

const { createPatientHealthEventsRouter } = require('../../routes/patient-health-events');
const { createPatientHealthEvents } = require('../../services/PatientHealthEvents');

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

function patientAuth(req, res, next) {
    if (req.get('x-test-patient')) {
        req.patient = { id: req.get('x-test-patient') };
        return next();
    }
    return res.status(401).json({ success: false, message: 'Missing authorization header' });
}

// A tiny in-memory patient_health_events table behind the real service.
function makeDb(rows = []) {
    const state = { rows: rows.slice(), inserts: [], nextId: 100 };
    async function query(sql, params = []) {
        if (/^INSERT INTO patient_health_events/.test(sql.trim())) {
            const row = { id: state.nextId++, patient_id: params[0], kind: params[1], event_date: params[2], date_precision: params[3], detail: params[4], source: params[5], voided_at: null };
            state.rows.push(row);
            state.inserts.push(row);
            return [{ insertId: row.id }];
        }
        if (/^SELECT \* FROM patient_health_events\s+WHERE id = \?/.test(sql.trim())) {
            return [state.rows.filter((r) => r.id === params[0] && r.patient_id === params[1])];
        }
        if (/^UPDATE patient_health_events\s+SET voided_at/.test(sql.trim())) {
            const row = state.rows.find((r) => r.id === params[2] && r.patient_id === params[3] && r.source === 'patient');
            if (row) row.voided_at = new Date();
            return [{ affectedRows: row ? 1 : 0 }];
        }
        if (/^UPDATE patient_health_events/.test(sql.trim())) {
            const row = state.rows.find((r) => r.id === params[6] && r.patient_id === params[7]);
            if (row) { row.kind = params[0]; row.event_date = params[1]; row.detail = params[3]; }
            return [{ affectedRows: row ? 1 : 0 }];
        }
        throw new Error('unexpected sql: ' + sql);
    }
    return { state, query };
}

function buildApp({ db = makeDb(), available = true } = {}) {
    const events = createPatientHealthEvents({ db, now: () => new Date(2026, 11, 19, 9, 0, 0) });
    const cards = { availability: jest.fn(() => (available ? { available: true } : { available: false, reason: 'not_open_yet' })) };
    const app = express();
    app.use(express.json());
    app.use('/api/patient/health-events', createPatientHealthEventsRouter({ events, cards, verifyPatientToken: patientAuth, logger }));
    return { app, db, cards };
}

const asPatient = (req, id = 'P1') => req.set('x-test-patient', id);
const SCREENING = { kind: 'skrining_serviks', event_date: '2026-06-01', detail: { method: 'pap', result: 'normal' } };
const staffRow = { id: 7, patient_id: 'P1', kind: 'skrining_serviks', event_date: '2026-06-01', date_precision: 'day', detail: '{}', source: 'staff', voided_at: null };

beforeEach(() => jest.clearAllMocks());

describe('patient health-events routes', () => {
    test('requires a patient session', async () => {
        const { app } = buildApp();
        expect((await request(app).post('/api/patient/health-events').send(SCREENING)).status).toBe(401);
    });

    test('a patient_id in the body is ignored: the insert uses the token id', async () => {
        const { app, db } = buildApp();
        const res = await asPatient(request(app).post('/api/patient/health-events'), 'P1').send({ ...SCREENING, patient_id: 'P999' });
        expect(res.status).toBe(201);
        expect(res.body.success).toBe(true);
        expect(db.state.inserts).toHaveLength(1);
        expect(db.state.inserts[0]).toMatchObject({ patient_id: 'P1', source: 'patient' });
    });

    test('not available: 403 with the fixed text and nothing inserted', async () => {
        const { app, db } = buildApp({ available: false });
        const res = await asPatient(request(app).post('/api/patient/health-events')).send(SCREENING);
        expect(res.status).toBe(403);
        expect(res.body).toEqual({ success: false, message: 'Kartu kesehatan belum dibuka untuk akun Anda.' });
        expect(db.state.inserts).toHaveLength(0);
    });

    test('RF3: PUT and DELETE of a staff row id answer 404 and leave the row unchanged', async () => {
        const db = makeDb([{ ...staffRow }]);
        const { app } = buildApp({ db });
        const put = await asPatient(request(app).put('/api/patient/health-events/7')).send({ ...SCREENING, event_date: '2026-07-01' });
        expect(put.status).toBe(404);
        const del = await asPatient(request(app).delete('/api/patient/health-events/7'));
        expect(del.status).toBe(404);
        expect(db.state.rows[0]).toMatchObject({ event_date: '2026-06-01', voided_at: null });
    });

    test('another patient\'s row id also answers 404', async () => {
        const db = makeDb([{ ...staffRow, source: 'patient', patient_id: 'P2' }]);
        const { app } = buildApp({ db });
        const del = await asPatient(request(app).delete('/api/patient/health-events/7'), 'P1');
        expect(del.status).toBe(404);
        expect(db.state.rows[0].voided_at).toBeNull();
    });

    test('a patient can delete her own row', async () => {
        const db = makeDb([{ ...staffRow, id: 8, source: 'patient' }]);
        const { app } = buildApp({ db });
        const del = await asPatient(request(app).delete('/api/patient/health-events/8'));
        expect(del.status).toBe(200);
        expect(db.state.rows[0].voided_at).not.toBeNull();
    });

    test('an invalid id is 404 and an invalid body is 400', async () => {
        const { app } = buildApp();
        expect((await asPatient(request(app).delete('/api/patient/health-events/abc'))).status).toBe(404);
        expect((await asPatient(request(app).post('/api/patient/health-events')).send({ kind: 'nope' })).status).toBe(400);
    });

    test('an unexpected error answers 500 with a fixed text and no body leak', async () => {
        const events = { create: jest.fn(async () => { throw new Error('secret sql detail'); }) };
        const cards = { availability: () => ({ available: true }) };
        const app = express();
        app.use(express.json());
        app.use('/x', createPatientHealthEventsRouter({ events, cards, verifyPatientToken: patientAuth, logger }));
        const res = await asPatient(request(app).post('/x')).send(SCREENING);
        expect(res.status).toBe(500);
        expect(res.body).toEqual({ success: false, message: 'Gagal menyimpan riwayat kesehatan' });
        expect(logger.error).toHaveBeenCalledWith(expect.any(String), { message: 'secret sql detail' });
    });
});
