'use strict';

const express = require('express');
const request = require('supertest');

jest.mock('../../db', () => ({ query: jest.fn() }));
jest.mock('../../middleware/auth', () => ({ verifyPatientToken: (req, res, next) => next() }));

const { createPatientEmergencyCardRouter } = require('../../routes/patient-emergency-card');
const { createPublicEmergencyCardRouter } = require('../../routes/public-emergency-card');

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
const TOKEN = 'A'.repeat(43);
const EXPIRES = new Date(2026, 11, 19, 1, 52, 0);
const CARD = { patient: { id: 'P1', name: 'Ny. Contoh', birth_date: '1996-03-14', age_years: 30 }, headline: {}, warnings: [], fields: [], footer: null };

function patientAuth(req, res, next) {
    if (req.get('x-test-patient')) {
        req.patient = { id: req.get('x-test-patient') };
        return next();
    }
    return res.status(401).json({ success: false, message: 'Missing authorization header' });
}

function fakes({ available = true, reason = 'not_open_yet', share = true, card = CARD, opened = { patient_id: 'P1' }, current = null } = {}) {
    const cards = {
        availability: jest.fn(() => (available ? { available: true } : { available: false, reason })),
        canShare: jest.fn(async () => share),
        getCard: jest.fn(async () => card)
    };
    const links = {
        create: jest.fn(async () => ({ token: TOKEN, expires_at: EXPIRES })),
        revoke: jest.fn(async () => ({ revoked: 1 })),
        current: jest.fn(async () => current),
        open: jest.fn(async () => opened)
    };
    return { cards, links };
}

function buildApp({ cards, links }, env = {}) {
    const app = express();
    app.use(express.json());
    const qr = async (url) => `<svg data-url="${url}"></svg>`;
    app.use('/api/patient/emergency-card', createPatientEmergencyCardRouter({ cards, links, verifyPatientToken: patientAuth, logger, env, qr }));
    app.use('/api/emergency-card', createPublicEmergencyCardRouter({ cards, links, logger }));
    return app;
}

const asPatient = (req, id = 'P1') => req.set('x-test-patient', id);

function keysDeep(value, out = new Set()) {
    if (Array.isArray(value)) value.forEach((v) => keysDeep(v, out));
    else if (value && typeof value === 'object') Object.keys(value).forEach((k) => { out.add(k.toLowerCase()); keysDeep(value[k], out); });
    return out;
}

beforeEach(() => jest.clearAllMocks());

describe('patient routes', () => {
    test.each([
        ['get', '/api/patient/emergency-card'],
        ['post', '/api/patient/emergency-card/link'],
        ['delete', '/api/patient/emergency-card/link']
    ])('%s %s requires a patient session', async (method, url) => {
        const res = await request(buildApp(fakes()))[method](url);
        expect(res.status).toBe(401);
    });

    test('GET returns the card of the session patient, never cached', async () => {
        const f = fakes({ current: { expires_at: EXPIRES, open_count: 2, last_opened_at: null } });
        const res = await asPatient(request(buildApp(f)).get('/api/patient/emergency-card?patient_id=P9'));
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toContain('no-store');
        expect(f.cards.getCard).toHaveBeenCalledWith('P1');
        expect(res.body).toMatchObject({ success: true, available: true, can_share: true, card: { patient: { id: 'P1' } }, link: { open_count: 2 } });
    });

    test('GET with the gate off returns no card', async () => {
        const f = fakes({ available: false });
        const res = await asPatient(request(buildApp(f)).get('/api/patient/emergency-card'));
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, available: false, reason: 'not_open_yet', can_share: false, card: null, link: null });
        expect(f.cards.getCard).not.toHaveBeenCalled();
    });

    test('POST link creates a link for the session patient and returns the address and its QR', async () => {
        const f = fakes();
        const res = await asPatient(request(buildApp(f)).post('/api/patient/emergency-card/link').send({ patient_id: 'P9' }));
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toContain('no-store');
        expect(f.links.create).toHaveBeenCalledWith('P1');
        expect(res.body.url).toBe(`https://sisiwanita.id/kartu.html#${TOKEN}`);
        expect(res.body.qr_svg).toContain(res.body.url);
        expect(new Date(res.body.expires_at).getTime()).toBe(EXPIRES.getTime());
    });

    test('the link address follows PATIENT_PORTAL_ORIGIN', async () => {
        const res = await asPatient(request(buildApp(fakes(), { PATIENT_PORTAL_ORIGIN: 'https://uji.example/' })).post('/api/patient/emergency-card/link'));
        expect(res.body.url).toBe(`https://uji.example/kartu.html#${TOKEN}`);
    });

    test('POST link is refused while the gate is off', async () => {
        const f = fakes({ available: false });
        const res = await asPatient(request(buildApp(f)).post('/api/patient/emergency-card/link'));
        expect(res.status).toBe(403);
        expect(f.links.create).not.toHaveBeenCalled();
    });

    test('a review account cannot create a link', async () => {
        const f = fakes({ share: false });
        const res = await asPatient(request(buildApp(f)).post('/api/patient/emergency-card/link'));
        expect(res.status).toBe(403);
        expect(res.body.message).toBe('Akun uji tidak dapat membuat kode.');
        expect(f.links.create).not.toHaveBeenCalled();
    });

    test('DELETE link revokes the session patient\'s link', async () => {
        const f = fakes();
        const res = await asPatient(request(buildApp(f)).delete('/api/patient/emergency-card/link'));
        expect(res.status).toBe(200);
        expect(f.links.revoke).toHaveBeenCalledWith('P1');
    });

    test('the token is never logged', async () => {
        await asPatient(request(buildApp(fakes())).post('/api/patient/emergency-card/link'));
        const logged = JSON.stringify([logger.info.mock.calls, logger.warn.mock.calls, logger.error.mock.calls]);
        expect(logged).not.toContain(TOKEN);
    });

    test('an unexpected error answers 500 without details', async () => {
        const f = fakes();
        f.cards.getCard.mockRejectedValue(new Error('db password is hunter2'));
        const res = await asPatient(request(buildApp(f)).get('/api/patient/emergency-card'));
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('hunter2');
    });
});

describe('public open', () => {
    const NOT_FOUND = { success: false, message: 'Kode tidak berlaku.' };
    const open = (app, body = { token: TOKEN }) => request(app).post('/api/emergency-card/open').send(body);

    test('a live link returns the card and its expiry, never cached or indexed', async () => {
        const f = fakes({ current: { expires_at: EXPIRES, open_count: 1, last_opened_at: null } });
        const res = await open(buildApp(f));
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toContain('no-store');
        expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
        expect(f.links.open).toHaveBeenCalledWith(TOKEN);
        expect(f.cards.getCard).toHaveBeenCalledWith('P1');
        expect(res.body.card.patient.name).toBe('Ny. Contoh');
        expect(new Date(res.body.expires_at).getTime()).toBe(EXPIRES.getTime());
    });

    test('the response holds no contact, identity-number or billing field', async () => {
        const res = await open(buildApp(fakes()));
        const keys = keysDeep(res.body);
        ['phone', 'address', 'nik', 'email', 'saldo', 'billing', 'whatsapp'].forEach((k) => expect(keys.has(k)).toBe(false));
    });

    test.each([
        ['an unknown, expired or revoked token', fakes({ opened: null })],
        ['the gate turned off', fakes({ available: false })],
        ['a patient outside the pilot list', fakes({ available: false, reason: 'not_in_pilot' })],
        ['a patient who no longer exists', fakes({ card: null })]
    ])('%s answers the same 404', async (_name, f) => {
        const res = await open(buildApp(f));
        expect(res.status).toBe(404);
        expect(res.body).toEqual(NOT_FOUND);
        expect(res.headers['cache-control']).toContain('no-store');
    });

    test.each([[{}], [{ token: 42 }], [{ token: ['a'] }]])('a body %p answers the same 404', async (body) => {
        const res = await open(buildApp(fakes({ opened: null })), body);
        expect(res.status).toBe(404);
        expect(res.body).toEqual(NOT_FOUND);
    });

    test('a failure inside is a retryable 503 with no data, not "invalid code", and logs no token', async () => {
        const f = fakes();
        f.cards.getCard.mockRejectedValue(new Error('boom'));
        const res = await open(buildApp(f));
        expect(res.status).toBe(503);
        expect(res.body).toEqual({ success: false, message: 'Kartu belum dapat dibuka. Coba lagi.' });
        expect(JSON.stringify(logger.error.mock.calls)).not.toContain(TOKEN);
    });

    test('a failing link lookup is a 503 too', async () => {
        const f = fakes();
        f.links.open.mockRejectedValue(new Error('db down'));
        const res = await open(buildApp(f));
        expect(res.status).toBe(503);
        expect(res.body.card).toBeUndefined();
    });

    test('there is no GET with a token in the path', async () => {
        const res = await request(buildApp(fakes())).get(`/api/emergency-card/${TOKEN}`);
        expect(res.status).toBe(404);
    });
});
