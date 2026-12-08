'use strict';

const crypto = require('crypto');
const express = require('express');
const request = require('supertest');

process.env.DUITKU_MERCHANT_CODE = 'DTEST1';
process.env.DUITKU_API_KEY = 'synthetic-test-only-key';

const duitku = require('../../utils/duitku-payment');
const { createDuitkuWebhookRouter } = require('../../routes/duitku-webhook');

const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

function sign(amount, orderRef) {
    return crypto.createHmac('sha256', process.env.DUITKU_API_KEY).update(`DTEST1${amount}${orderRef}`).digest('hex');
}

function signV2(body) {
    const text = `DTEST1${body.amount}${body.merchantOrderId}${body.reference}${body.paymentCode}${body.resultCode}${body.publisherOrderId}`;
    return crypto.createHmac('sha256', process.env.DUITKU_API_KEY).update(text).digest('hex');
}

function signedBodyV2(overrides = {}) {
    const body = { merchantCode: 'DTEST1', amount: '99000', merchantOrderId: 'PRM-abc', resultCode: '01', reference: 'DS1', paymentCode: 'I1', publisherOrderId: 'PUB1', ...overrides };
    body.signature = signV2(body);
    return body;
}

function clearSignatureEnv() {
    delete process.env.DUITKU_SIGNATURE_VERSION;
    delete process.env.DUITKU_CALLBACK_ACCEPT_V1;
}

function buildApp(service) {
    const app = express();
    app.use('/api/webhooks/duitku', createDuitkuWebhookRouter({ duitku, service, logger }));
    return app;
}

function signedBody(overrides = {}) {
    const body = { merchantCode: 'DTEST1', amount: '99000', merchantOrderId: 'PRM-abc', resultCode: '00', reference: 'DS1', ...overrides };
    body.signature = overrides.signature || sign(body.amount, body.merchantOrderId);
    return body;
}

describe('POST /api/webhooks/duitku/callback', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        clearSignatureEnv();
    });
    afterAll(clearSignatureEnv);

    test('hands a correctly signed form-urlencoded callback to the payment service and answers 200', async () => {
        const service = { handleGatewayCallback: jest.fn().mockResolvedValue({ handled: true, action: 'activated' }) };
        const res = await request(buildApp(service))
            .post('/api/webhooks/duitku/callback')
            .type('form')
            .send(signedBody());

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, action: 'activated' });
        expect(service.handleGatewayCallback).toHaveBeenCalledWith(expect.objectContaining({ merchantOrderId: 'PRM-abc', amount: '99000', resultCode: '00' }), { signatureVersion: 1 });
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('[DuitkuWebhook]'), expect.objectContaining({ orderRef: 'PRM-abc', signatureVersion: 1 }));
    });

    test('a V2-signed callback answers 200 and tells the service it was version 2', async () => {
        const service = { handleGatewayCallback: jest.fn().mockResolvedValue({ handled: true, action: 'marked_failed' }) };
        const res = await request(buildApp(service)).post('/api/webhooks/duitku/callback').type('form').send(signedBodyV2());

        expect(res.status).toBe(200);
        expect(service.handleGatewayCallback).toHaveBeenCalledWith(expect.objectContaining({ merchantOrderId: 'PRM-abc', resultCode: '01' }), { signatureVersion: 2 });
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('[DuitkuWebhook]'), expect.objectContaining({ signatureVersion: 2 }));
    });

    test('a V1-signed callback is refused with 400 once V1 is switched off, while V2 still passes', async () => {
        process.env.DUITKU_SIGNATURE_VERSION = '2';
        process.env.DUITKU_CALLBACK_ACCEPT_V1 = 'false';
        const service = { handleGatewayCallback: jest.fn().mockResolvedValue({ handled: true, action: 'activated' }) };
        const app = buildApp(service);

        const v1 = await request(app).post('/api/webhooks/duitku/callback').type('form').send(signedBody());
        expect(v1.status).toBe(400);
        expect(service.handleGatewayCallback).not.toHaveBeenCalled();

        const v2 = await request(app).post('/api/webhooks/duitku/callback').type('form').send(signedBodyV2());
        expect(v2.status).toBe(200);
        expect(service.handleGatewayCallback).toHaveBeenCalledTimes(1);
    });

    test('a V2 callback whose resultCode was changed after signing is refused; the log names present fields only', async () => {
        process.env.DUITKU_SIGNATURE_VERSION = '2';
        process.env.DUITKU_CALLBACK_ACCEPT_V1 = 'false';
        const service = { handleGatewayCallback: jest.fn() };
        const body = signedBodyV2({ publisherOrderId: '' });
        const res = await request(buildApp(service)).post('/api/webhooks/duitku/callback').type('form').send({ ...body, resultCode: '00' });

        expect(res.status).toBe(400);
        expect(service.handleGatewayCallback).not.toHaveBeenCalled();
        const [, detail] = logger.warn.mock.calls[0];
        expect(detail).toMatchObject({ orderRef: 'PRM-abc', hasReference: true, hasPaymentCode: true, hasResultCode: true, hasPublisherOrderId: false });
        const logged = JSON.stringify(logger.warn.mock.calls);
        expect(logged).not.toContain(body.signature);
        expect(logged).not.toContain('DS1');
        expect(logged).not.toContain(process.env.DUITKU_API_KEY);
    });

    test('a gateway without callbackSignatureVersion (injected fake) still works through verifyCallbackSignature', async () => {
        const service = { handleGatewayCallback: jest.fn().mockResolvedValue({ handled: true, action: 'activated' }) };
        const fake = { verifyCallbackSignature: jest.fn().mockReturnValueOnce(true).mockReturnValueOnce(false) };
        const app = express();
        app.use('/api/webhooks/duitku', createDuitkuWebhookRouter({ duitku: fake, service, logger }));

        expect((await request(app).post('/api/webhooks/duitku/callback').type('form').send({ merchantOrderId: 'PRM-abc' })).status).toBe(200);
        expect(service.handleGatewayCallback).toHaveBeenCalledWith(expect.any(Object), { signatureVersion: 1 });
        expect((await request(app).post('/api/webhooks/duitku/callback').type('form').send({ merchantOrderId: 'PRM-abc' })).status).toBe(400);
        expect(service.handleGatewayCallback).toHaveBeenCalledTimes(1);
    });

    test('rejects a callback with a wrong signature with 400 and never reaches the service', async () => {
        const service = { handleGatewayCallback: jest.fn() };
        const res = await request(buildApp(service))
            .post('/api/webhooks/duitku/callback')
            .type('form')
            .send(signedBody({ signature: 'a'.repeat(64) }));

        expect(res.status).toBe(400);
        expect(service.handleGatewayCallback).not.toHaveBeenCalled();
    });

    test('rejects a callback whose amount was altered after signing', async () => {
        const service = { handleGatewayCallback: jest.fn() };
        const body = signedBody();
        const res = await request(buildApp(service))
            .post('/api/webhooks/duitku/callback')
            .type('form')
            .send({ ...body, amount: '1000' });
        expect(res.status).toBe(400);
        expect(service.handleGatewayCallback).not.toHaveBeenCalled();
    });

    test('rejects an empty or JSON body', async () => {
        const service = { handleGatewayCallback: jest.fn() };
        const app = buildApp(service);
        expect((await request(app).post('/api/webhooks/duitku/callback').type('form').send({})).status).toBe(400);
        expect((await request(app).post('/api/webhooks/duitku/callback').send({ merchantOrderId: 'x' })).status).toBe(400);
        expect(service.handleGatewayCallback).not.toHaveBeenCalled();
    });

    test('answers 200 when the callback is valid but cannot be acted on, so Duitku stops retrying', async () => {
        const service = { handleGatewayCallback: jest.fn().mockResolvedValue({ handled: false, action: 'unknown_order' }) };
        const res = await request(buildApp(service)).post('/api/webhooks/duitku/callback').type('form').send(signedBody());
        expect(res.status).toBe(200);
        expect(res.body.action).toBe('unknown_order');
    });

    test('answers 500 on a temporary failure so Duitku retries, without leaking the error', async () => {
        const service = { handleGatewayCallback: jest.fn().mockRejectedValue(new Error('ECONNREFUSED 10.0.0.5:3306')) };
        const res = await request(buildApp(service)).post('/api/webhooks/duitku/callback').type('form').send(signedBody());
        expect(res.status).toBe(500);
        expect(JSON.stringify(res.body)).not.toMatch(/ECONNREFUSED|10\.0\.0/);
    });

    test('only POST is accepted', async () => {
        const res = await request(buildApp({})).get('/api/webhooks/duitku/callback');
        expect(res.status).toBe(404);
    });
});
