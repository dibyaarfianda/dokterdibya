'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({ verifyPatientToken: (req, res, next) => next() }));

const { createPatientPregnancyTrackerRouter } = require('../../routes/patient-pregnancy-tracker');
const { PregnancyTrackerDetailsError } = require('../../services/PregnancyTrackerDetails');

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

function patientAuth(req, res, next) {
    if (req.get('x-test-patient')) {
        req.patient = { id: req.get('x-test-patient') };
        return next();
    }
    return res.status(401).json({ success: false, message: 'Missing authorization header' });
}

function buildApp(service) {
    const app = express();
    app.use(express.json());
    app.use('/api/patient/pregnancy-tracker', createPatientPregnancyTrackerRouter({ service, verifyPatientToken: patientAuth, logger }));
    return app;
}

describe('patient pregnancy tracker routes', () => {
    beforeEach(() => jest.clearAllMocks());

    test.each([
        ['get', '/api/patient/pregnancy-tracker/details'],
        ['put', '/api/patient/pregnancy-tracker/pre-weight']
    ])('%s %s requires a patient session', async (method, url) => {
        const res = await request(buildApp({}))[method](url);
        expect(res.status).toBe(401);
    });

    test('details uses the session patient and is never cached', async () => {
        const service = { getDetails: jest.fn().mockResolvedValue({ week: 20 }) };
        const res = await request(buildApp(service)).get('/api/patient/pregnancy-tracker/details?patient_id=P9999').set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: { week: 20 } });
        expect(service.getDetails).toHaveBeenCalledWith('P0001');
        expect(res.headers['cache-control']).toMatch(/no-store/);
        expect(res.headers['cache-control']).toMatch(/no-cache/);
        expect(res.headers['cache-control']).toMatch(/must-revalidate/);
        expect(res.headers.pragma).toBe('no-cache');
        expect(res.headers.expires).toBe('0');
    });

    test('details may be null', async () => {
        const service = { getDetails: jest.fn().mockResolvedValue(null) };
        const res = await request(buildApp(service)).get('/api/patient/pregnancy-tracker/details').set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: null });
    });

    test('pre-weight passes the body weight and the session patient', async () => {
        const service = { setPreWeight: jest.fn().mockResolvedValue({ pre_pregnancy_weight_kg: 55.5 }) };
        const res = await request(buildApp(service))
            .put('/api/patient/pregnancy-tracker/pre-weight')
            .set('x-test-patient', 'P0001')
            .send({ weight_kg: 55.5, patient_id: 'P9999' });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: { pre_pregnancy_weight_kg: 55.5 } });
        expect(service.setPreWeight).toHaveBeenCalledWith('P0001', 55.5);
        expect(res.headers['cache-control']).toMatch(/no-store/);
        expect(res.headers.pragma).toBe('no-cache');
        expect(res.headers.expires).toBe('0');
    });

    test('a service error keeps its status and message', async () => {
        const service = { setPreWeight: jest.fn().mockRejectedValue(new PregnancyTrackerDetailsError(400, 'INVALID_WEIGHT', 'Berat tidak valid')) };
        const res = await request(buildApp(service)).put('/api/patient/pregnancy-tracker/pre-weight').set('x-test-patient', 'P0001').send({ weight_kg: 5 });
        expect(res.status).toBe(400);
        expect(res.body.success).toBe(false);
        expect(res.body.message).toBe('Berat tidak valid');
    });

    test('an unexpected error is a neutral 500', async () => {
        const service = { getDetails: jest.fn().mockRejectedValue(new Error('db down')) };
        const res = await request(buildApp(service)).get('/api/patient/pregnancy-tracker/details').set('x-test-patient', 'P0001');
        expect(res.status).toBe(500);
        expect(res.body).toEqual({ success: false, message: 'Gagal memuat data kehamilan' });
        expect(logger.error).toHaveBeenCalled();
    });
});
