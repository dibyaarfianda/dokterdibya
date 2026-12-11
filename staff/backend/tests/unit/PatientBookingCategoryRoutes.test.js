'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../middleware/auth', () => ({ verifyPatientToken: (req, res, next) => next() }));

const { createPatientBookingCategoryRouter } = require('../../routes/patient-booking-category');
const { createBookingCategoryClassifier } = require('../../services/BookingCategoryClassifier');

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

function patientAuth(req, res, next) {
    if (req.get('x-test-patient')) {
        req.patient = { id: req.get('x-test-patient') };
        return next();
    }
    return res.status(401).json({ success: false, message: 'Missing authorization header' });
}

function buildApp(classifier) {
    const app = express();
    app.use(express.json());
    app.use('/api/patient/booking-category', createPatientBookingCategoryRouter({ classifier, verifyPatientToken: patientAuth, logger }));
    return app;
}

const URL = '/api/patient/booking-category/classify';

function expectNoStore(res) {
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(res.headers['cache-control']).toMatch(/no-cache/);
    expect(res.headers['cache-control']).toMatch(/must-revalidate/);
    expect(res.headers.pragma).toBe('no-cache');
    expect(res.headers.expires).toBe('0');
}

describe('patient booking category route', () => {
    beforeEach(() => jest.clearAllMocks());

    test('requires a patient session', async () => {
        const res = await request(buildApp({ classify: jest.fn() })).post(URL).send({ complaint: 'telat haid dua minggu' });
        expect(res.status).toBe(401);
    });

    test('passes the session patient id, complaint and answers; never cached', async () => {
        const classifier = { classify: jest.fn().mockResolvedValue({ status: 'decided', category: 'obstetri', source: 'ai' }) };
        const res = await request(buildApp(classifier)).post(URL).set('x-test-patient', 'P0001')
            .send({ complaint: 'telat haid dua minggu', answers: { hamil: 'ya' }, patient_id: 'P9999' });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, status: 'decided', category: 'obstetri', source: 'ai' });
        expect(classifier.classify).toHaveBeenCalledWith({ patientId: 'P0001', complaint: 'telat haid dua minggu', answers: { hamil: 'ya' } });
        expectNoStore(res);
    });

    test('5-char complaint -> 400 INVALID (real classifier, gate on)', async () => {
        const create = jest.fn();
        const classifier = createBookingCategoryClassifier({
            client: { messages: { create } },
            env: { BOOKING_CATEGORY_AI_LIVE: 'true', ANTHROPIC_API_KEY: 'test-key-not-real' },
            logger
        });
        const res = await request(buildApp(classifier)).post(URL).set('x-test-patient', 'P0001').send({ complaint: 'nyeri' });
        expect(res.status).toBe(400);
        expect(res.body).toMatchObject({ success: false, code: 'INVALID' });
        expect(create).not.toHaveBeenCalled();
        expectNoStore(res);
    });

    test('gate off -> success with fallback', async () => {
        const classifier = createBookingCategoryClassifier({ client: { messages: { create: jest.fn() } }, env: {}, logger });
        const res = await request(buildApp(classifier)).post(URL).set('x-test-patient', 'P0001').send({ complaint: 'telat haid dua minggu' });
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, status: 'fallback', reason: 'not_enabled' });
    });

    test('unexpected error -> 500 generic, no complaint in the log', async () => {
        const classifier = { classify: jest.fn().mockRejectedValue(new Error('db down')) };
        const res = await request(buildApp(classifier)).post(URL).set('x-test-patient', 'P0001').send({ complaint: 'keluhan rahasia sekali' });
        expect(res.status).toBe(500);
        expect(res.body.success).toBe(false);
        expect(JSON.stringify(logger.error.mock.calls)).not.toContain('rahasia');
    });
});
