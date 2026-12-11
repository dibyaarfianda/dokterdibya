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

    test('GET /status requires a patient session', async () => {
        const res = await request(buildApp({ isEnabled: jest.fn() })).get('/api/patient/booking-category/status');
        expect(res.status).toBe(401);
    });

    test.each([true, false])('GET /status returns ai=%s from the classifier, never cached', async (enabled) => {
        const classifier = { isEnabled: jest.fn().mockReturnValue(enabled), classify: jest.fn() };
        const res = await request(buildApp(classifier)).get('/api/patient/booking-category/status').set('x-test-patient', 'P0001');
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, ai: enabled });
        expect(classifier.classify).not.toHaveBeenCalled();
        expectNoStore(res);
    });

    test('GET /status with the real classifier follows the gate', async () => {
        const off = createBookingCategoryClassifier({ env: { BOOKING_CATEGORY_AI_LIVE: 'true' }, logger });
        const on = createBookingCategoryClassifier({ env: { BOOKING_CATEGORY_AI_LIVE: 'true', ANTHROPIC_API_KEY: 'test-key-not-real' }, logger, client: { messages: { create: jest.fn() } } });
        const resOff = await request(buildApp(off)).get('/api/patient/booking-category/status').set('x-test-patient', 'P0001');
        const resOn = await request(buildApp(on)).get('/api/patient/booking-category/status').set('x-test-patient', 'P0001');
        expect(resOff.body).toEqual({ success: true, ai: false });
        expect(resOn.body).toEqual({ success: true, ai: true });
    });

    test('unexpected error -> 500 generic, no complaint in the log', async () => {
        const classifier = { classify: jest.fn().mockRejectedValue(new Error('db down')) };
        const res = await request(buildApp(classifier)).post(URL).set('x-test-patient', 'P0001').send({ complaint: 'keluhan rahasia sekali' });
        expect(res.status).toBe(500);
        expect(res.body.success).toBe(false);
        expect(JSON.stringify(logger.error.mock.calls)).not.toContain('rahasia');
    });
});

describe('booking-klinik.html AI category status', () => {
    const fs = require('fs');
    const path = require('path');
    const html = fs.readFileSync(path.join(__dirname, '../../../../public/booking-klinik.html'), 'utf8');

    test('calls the status route on load with a 2.5 s timeout', () => {
        expect(html).toContain("'/api/patient/booking-category/status'");
        expect(html).toMatch(/AI_CATEGORY_STATUS_TIMEOUT_MS\s*=\s*2500/);
        expect(html).toMatch(/loadAiCategoryStatus\(\)/);
    });

    test('hides the cards only when the status answer is ai === true', () => {
        const fn = html.match(/async function loadAiCategoryStatus\(\)\s*\{([\s\S]*?)\n {8}\}/);
        expect(fn).not.toBeNull();
        expect(fn[1]).toMatch(/json\.ai === true/);
        expect(fn[1]).toContain('hideCategoryCards()');
        const hideCalls = [...html.matchAll(/hideCategoryCards\(\)/g)].length;
        // definition + status (ai === true) + classify non-fallback answer
        expect(hideCalls).toBe(3);
    });

    test('step-4 summary after an AI decision uses the card labels', () => {
        expect(html).toMatch(/bookingData\.consultationCategoryLabel = categoryLabels\[result\.category\]/);
    });
});
