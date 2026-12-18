'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({ verifyPatientToken: (req, res, next) => next() }));

const { createPatientGynCardsRouter } = require('../../routes/patient-gyn-cards');

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
const CARDS = {
    available: true,
    age_group: '20_39',
    kontrol: { state: 'none' },
    cycle: null,
    usg: { latest: null, history: [] }
};

function patientAuth(req, res, next) {
    if (req.get('x-test-patient')) {
        req.patient = { id: req.get('x-test-patient') };
        return next();
    }
    return res.status(401).json({ success: false, message: 'Missing authorization header' });
}

function fakes({ available = true, result = CARDS } = {}) {
    return {
        availability: jest.fn(() => (available ? { available: true } : { available: false, reason: 'not_open_yet' })),
        getCards: jest.fn(async () => result)
    };
}

function buildApp(cards) {
    const app = express();
    app.use('/api/patient/gyn-cards', createPatientGynCardsRouter({ cards, verifyPatientToken: patientAuth, logger }));
    return app;
}

const asPatient = (req, id = 'P1') => req.set('x-test-patient', id);

beforeEach(() => jest.clearAllMocks());

describe('GET /api/patient/gyn-cards', () => {
    test('requires a patient session', async () => {
        const res = await request(buildApp(fakes())).get('/api/patient/gyn-cards');
        expect(res.status).toBe(401);
    });

    test('gate off answers available:false and never reads cards', async () => {
        const f = fakes({ available: false });
        const res = await asPatient(request(buildApp(f)).get('/api/patient/gyn-cards'));
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, available: false });
        expect(f.getCards).not.toHaveBeenCalled();
    });

    test('a pregnant patient gets only available:false', async () => {
        const f = fakes({ result: { available: false } });
        const res = await asPatient(request(buildApp(f)).get('/api/patient/gyn-cards'));
        expect(res.body).toEqual({ success: true, available: false });
    });

    test('happy path returns the cards of the session patient, never cached', async () => {
        const f = fakes();
        const res = await asPatient(request(buildApp(f)).get('/api/patient/gyn-cards?patient_id=P9'));
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toContain('no-store');
        expect(res.headers.pragma).toBe('no-cache');
        expect(res.headers.expires).toBe('0');
        expect(f.getCards).toHaveBeenCalledWith('P1');
        expect(res.body).toEqual({ success: true, available: true, age_group: '20_39', kontrol: { state: 'none' }, cycle: null, usg: { latest: null, history: [] } });
    });

    test('a failure answers 500 with a plain message and no details', async () => {
        const f = fakes();
        f.getCards.mockRejectedValue(new Error('db password is hunter2'));
        const res = await asPatient(request(buildApp(f)).get('/api/patient/gyn-cards'));
        expect(res.status).toBe(500);
        expect(res.body).toEqual({ success: false, message: 'Gagal memuat kartu kesehatan' });
        expect(JSON.stringify(res.body)).not.toContain('hunter2');
    });
});
