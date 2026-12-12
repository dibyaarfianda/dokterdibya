'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({ verifyPatientToken: (req, res, next) => next() }));

const { createPatientPreAnamnesaRouter } = require('../../routes/patient-pre-anamnesa');
const { PreAnamnesaError } = require('../../services/PreAnamnesaService');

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
    app.use('/api/patient/pre-anamnesa', createPatientPreAnamnesaRouter({ service, verifyPatientToken: patientAuth, logger }));
    return app;
}

describe('patient pre-anamnesa routes', () => {
    beforeEach(() => jest.clearAllMocks());

    test.each([
        ['get', '/api/patient/pre-anamnesa/12'],
        ['put', '/api/patient/pre-anamnesa/12'],
        ['post', '/api/patient/pre-anamnesa/12/submit'],
        ['get', '/api/patient/pre-anamnesa/pending']
    ])('%s %s requires a patient session', async (method, url) => {
        const res = await request(buildApp({}))[method](url);
        expect(res.status).toBe(401);
    });

    test('GET passes the session patient and numeric id, never cached', async () => {
        const service = { getForPatient: jest.fn().mockResolvedValue({ status: 'draft' }) };
        const res = await request(buildApp(service)).get('/api/patient/pre-anamnesa/12?patient_id=P9999').set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: { status: 'draft' } });
        expect(service.getForPatient).toHaveBeenCalledWith('P0001', 12);
        expect(res.headers['cache-control']).toMatch(/no-store/);
        expect(res.headers['cache-control']).toMatch(/no-cache/);
        expect(res.headers['cache-control']).toMatch(/must-revalidate/);
        expect(res.headers.pragma).toBe('no-cache');
        expect(res.headers.expires).toBe('0');
    });

    test('PUT passes complaints, answers and story only', async () => {
        const service = { save: jest.fn().mockResolvedValue({ status: 'draft' }) };
        const body = { complaints: ['nyeri_perut'], answers: { a: 1 }, story: 'x', patient_id: 'P9999' };
        const res = await request(buildApp(service)).put('/api/patient/pre-anamnesa/12').set('x-test-patient', 'P0001').send(body);
        expect(res.status).toBe(200);
        expect(service.save).toHaveBeenCalledWith('P0001', 12, { complaints: ['nyeri_perut'], answers: { a: 1 }, story: 'x' });
    });

    test('POST submit returns data', async () => {
        const service = { submit: jest.fn().mockResolvedValue({ status: 'submitted' }) };
        const res = await request(buildApp(service)).post('/api/patient/pre-anamnesa/12/submit').set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: { status: 'submitted' } });
        expect(service.submit).toHaveBeenCalledWith('P0001', 12);
    });

    test('INCOMPLETE answers 400 with the missing list', async () => {
        const error = new PreAnamnesaError('INCOMPLETE', 400, 'Belum lengkap');
        error.missing = ['q1'];
        const service = { submit: jest.fn().mockRejectedValue(error) };
        const res = await request(buildApp(service)).post('/api/patient/pre-anamnesa/12/submit').set('x-test-patient', 'P0001');
        expect(res.status).toBe(400);
        expect(res.body).toEqual({ success: false, code: 'INCOMPLETE', message: 'Belum lengkap', missing: ['q1'] });
    });

    test('LOCKED answers 409 and NOT_FOUND 404', async () => {
        const service = {
            getForPatient: jest.fn().mockRejectedValue(new PreAnamnesaError('LOCKED', 409, 'Terkunci')),
            save: jest.fn().mockRejectedValue(new PreAnamnesaError('NOT_FOUND', 404, 'Tidak ditemukan'))
        };
        const app = buildApp(service);
        const locked = await request(app).get('/api/patient/pre-anamnesa/12').set('x-test-patient', 'P0001');
        expect(locked.status).toBe(409);
        expect(locked.body).toEqual({ success: false, code: 'LOCKED', message: 'Terkunci' });
        const missing = await request(app).put('/api/patient/pre-anamnesa/12').set('x-test-patient', 'P0001').send({});
        expect(missing.status).toBe(404);
        expect(missing.body.code).toBe('NOT_FOUND');
    });

    test('non-numeric id answers 404 without calling the service', async () => {
        const service = { getForPatient: jest.fn() };
        const res = await request(buildApp(service)).get('/api/patient/pre-anamnesa/abc').set('x-test-patient', 'P0001');
        expect(res.status).toBe(404);
        expect(service.getForPatient).not.toHaveBeenCalled();
    });

    test('unexpected errors answer 500 with a generic message', async () => {
        const service = { getForPatient: jest.fn().mockRejectedValue(new Error('boom')) };
        const res = await request(buildApp(service)).get('/api/patient/pre-anamnesa/12').set('x-test-patient', 'P0001');
        expect(res.status).toBe(500);
        expect(res.body).toEqual({ success: false, message: 'Terjadi kesalahan. Silakan coba lagi.' });
        expect(logger.error).toHaveBeenCalled();
    });

    test('/pending reaches pendingFor, not the :appointmentId handler', async () => {
        const service = { pendingFor: jest.fn().mockResolvedValue({ appointment_id: 7 }), availability: jest.fn().mockResolvedValue({ available: true }), getForPatient: jest.fn() };
        const res = await request(buildApp(service)).get('/api/patient/pre-anamnesa/pending').set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, pending: { appointment_id: 7 }, available: true });
        expect(service.pendingFor).toHaveBeenCalledWith('P0001');
        expect(service.getForPatient).not.toHaveBeenCalled();
    });

    test('/pending fails open when the service throws', async () => {
        const service = { pendingFor: jest.fn().mockRejectedValue(new Error('db down')), availability: jest.fn().mockResolvedValue({ available: true }) };
        const res = await request(buildApp(service)).get('/api/patient/pre-anamnesa/pending').set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, pending: null, available: false });
        expect(logger.error).toHaveBeenCalled();
    });
});
