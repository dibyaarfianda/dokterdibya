'use strict';

jest.mock('axios', () => ({ post: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const crypto = require('crypto');

const MERCHANT = 'DTEST1';
const API_KEY = 'synthetic-test-only-key';

function hmac(text) {
    return crypto.createHmac('sha256', API_KEY).update(text).digest('hex');
}

function loadClient(env = {}) {
    jest.resetModules();
    process.env.DUITKU_MERCHANT_CODE = MERCHANT;
    process.env.DUITKU_API_KEY = API_KEY;
    delete process.env.DUITKU_PRODUCTION;
    delete process.env.DUITKU_CALLBACK_URL;
    delete process.env.DUITKU_RETURN_URL;
    delete process.env.DUITKU_SIGNATURE_VERSION;
    delete process.env.DUITKU_CALLBACK_ACCEPT_V1;
    Object.assign(process.env, env);
    const axios = require('axios');
    axios.post.mockReset();
    return { client: require('../../utils/duitku-payment'), axios };
}

const BASE_ORDER = {
    orderRef: 'PRM-11111111-2222-3333-4444-555555555555',
    amount: 99000,
    methodCode: 'NQ',
    productDetails: 'Paket Kehamilan',
    email: 'pasien@example.com',
    customerName: 'Nama Pasien Yang Sangat Panjang Sekali',
    expiryMinutes: 60
};

describe('Duitku signatures', () => {
    test('inquiry signature signs merchantCode + merchantOrderId + paymentAmount with HMAC-SHA256', () => {
        const { client } = loadClient();
        expect(client.signInquiry('ORDER-1', 99000)).toBe(hmac(`${MERCHANT}ORDER-199000`));
    });

    test('callback signature signs merchantCode + amount + merchantOrderId', () => {
        const { client } = loadClient();
        expect(client.signCallback('99000', 'ORDER-1')).toBe(hmac(`${MERCHANT}99000ORDER-1`));
    });

    test('check signature signs merchantCode + merchantOrderId', () => {
        const { client } = loadClient();
        expect(client.signCheck('ORDER-1')).toBe(hmac(`${MERCHANT}ORDER-1`));
    });

    test('V2 inquiry signature adds email + paymentMethod after the V1 fields', () => {
        const { client } = loadClient();
        expect(client.signInquiryV2('ORDER-1', 99000, 'pasien@example.com', 'I1'))
            .toBe(hmac(`${MERCHANT}ORDER-199000pasien@example.comI1`));
    });

    test('V2 callback signature adds reference + paymentCode + resultCode + publisherOrderId after the V1 fields', () => {
        const { client } = loadClient();
        expect(client.signCallbackV2({ amount: '99000', merchantOrderId: 'ORDER-1', reference: 'DS1', paymentCode: 'I1', resultCode: '00', publisherOrderId: 'PUB1' }))
            .toBe(hmac(`${MERCHANT}99000ORDER-1DS1I100PUB1`));
    });

    test('the V1 and V2 signers do not depend on DUITKU_SIGNATURE_VERSION', () => {
        const { client } = loadClient({ DUITKU_SIGNATURE_VERSION: '2' });
        expect(client.signInquiry('ORDER-1', 99000)).toBe(hmac(`${MERCHANT}ORDER-199000`));
        expect(client.signCallback('99000', 'ORDER-1')).toBe(hmac(`${MERCHANT}99000ORDER-1`));
    });
});

describe('verifyCallbackSignature', () => {
    test('accepts a correctly signed callback', () => {
        const { client } = loadClient();
        const body = { merchantCode: MERCHANT, amount: '99000', merchantOrderId: 'ORDER-1', resultCode: '00' };
        body.signature = hmac(`${MERCHANT}99000ORDER-1`);
        expect(client.verifyCallbackSignature(body)).toBe(true);
    });

    test('rejects a callback whose amount was changed after signing', () => {
        const { client } = loadClient();
        const body = { merchantCode: MERCHANT, amount: '99000', merchantOrderId: 'ORDER-1', signature: hmac(`${MERCHANT}99000ORDER-1`) };
        expect(client.verifyCallbackSignature({ ...body, amount: '1000' })).toBe(false);
    });

    test('rejects a callback for another merchant code', () => {
        const { client } = loadClient();
        const body = { merchantCode: 'OTHER', amount: '99000', merchantOrderId: 'ORDER-1', signature: hmac('OTHER99000ORDER-1') };
        expect(client.verifyCallbackSignature(body)).toBe(false);
    });

    test.each([
        ['missing body', undefined],
        ['empty body', {}],
        ['missing signature', { merchantCode: MERCHANT, amount: '1', merchantOrderId: 'A' }],
        ['short signature', { merchantCode: MERCHANT, amount: '1', merchantOrderId: 'A', signature: 'abc' }],
        ['non-string signature', { merchantCode: MERCHANT, amount: '1', merchantOrderId: 'A', signature: ['x'] }]
    ])('rejects %s without throwing', (_name, body) => {
        const { client } = loadClient();
        expect(client.verifyCallbackSignature(body)).toBe(false);
    });

    test('rejects everything when credentials are not configured', () => {
        const { client } = loadClient({ DUITKU_API_KEY: '' });
        expect(client.verifyCallbackSignature({ merchantCode: MERCHANT, amount: '1', merchantOrderId: 'A', signature: hmac(`${MERCHANT}1A`) })).toBe(false);
    });
});

describe('callbackSignatureVersion', () => {
    const V2_ONLY = { DUITKU_SIGNATURE_VERSION: '2', DUITKU_CALLBACK_ACCEPT_V1: 'false' };
    const FIELDS = { merchantCode: MERCHANT, amount: '99000', merchantOrderId: 'ORDER-1', reference: 'DS1', paymentCode: 'I1', resultCode: '01', publisherOrderId: 'PUB1' };

    function v1Body(overrides = {}) {
        const body = { ...FIELDS, ...overrides };
        return { ...body, signature: hmac(`${MERCHANT}${body.amount}${body.merchantOrderId}`) };
    }

    function v2Body(overrides = {}) {
        const body = { ...FIELDS, ...overrides };
        const text = `${MERCHANT}${body.amount}${body.merchantOrderId}${body.reference || ''}${body.paymentCode || ''}${body.resultCode || ''}${body.publisherOrderId || ''}`;
        return { ...body, signature: hmac(text) };
    }

    test('a V2-signed callback is version 2, also while V1 is still accepted', () => {
        expect(loadClient().client.callbackSignatureVersion(v2Body())).toBe(2);
        expect(loadClient(V2_ONLY).client.callbackSignatureVersion(v2Body())).toBe(2);
        expect(loadClient(V2_ONLY).client.verifyCallbackSignature(v2Body())).toBe(true);
    });

    test('a V1-signed callback is version 1 by default and while we send V2 during the transition', () => {
        expect(loadClient().client.callbackSignatureVersion(v1Body())).toBe(1);
        expect(loadClient({ DUITKU_SIGNATURE_VERSION: '2' }).client.callbackSignatureVersion(v1Body())).toBe(1);
        expect(loadClient({ DUITKU_SIGNATURE_VERSION: '2', DUITKU_CALLBACK_ACCEPT_V1: 'true' }).client.callbackSignatureVersion(v1Body())).toBe(1);
    });

    test('a V1-signed callback is refused once V1 is switched off', () => {
        const { client } = loadClient(V2_ONLY);
        expect(client.callbackSignatureVersion(v1Body())).toBe(0);
        expect(client.verifyCallbackSignature(v1Body())).toBe(false);
    });

    test('V1 cannot be switched off while we still send V1 requests', () => {
        expect(loadClient({ DUITKU_CALLBACK_ACCEPT_V1: 'false' }).client.callbackSignatureVersion(v1Body())).toBe(1);
        expect(loadClient({ DUITKU_SIGNATURE_VERSION: '1', DUITKU_CALLBACK_ACCEPT_V1: 'false' }).client.callbackSignatureVersion(v1Body())).toBe(1);
    });

    test.each([
        ['amount', '1000'],
        ['merchantOrderId', 'ORDER-2'],
        ['reference', 'DS2'],
        ['paymentCode', 'BR'],
        ['resultCode', '00'],
        ['publisherOrderId', 'PUB2']
    ])('a V2 callback whose %s was changed after signing is refused', (field, value) => {
        const { client } = loadClient(V2_ONLY);
        expect(client.callbackSignatureVersion({ ...v2Body(), [field]: value })).toBe(0);
    });

    test('a changed resultCode still passes as version 1 only while V1 is accepted (V1 does not sign it)', () => {
        const { client } = loadClient();
        expect(client.callbackSignatureVersion({ ...v1Body(), resultCode: '00' })).toBe(1);
        expect(client.callbackSignatureVersion({ ...v2Body(), resultCode: '00' })).toBe(0);
    });

    test('a V1 signature with the V2 fields emptied does not pass as V2', () => {
        const { client } = loadClient(V2_ONLY);
        const emptied = { reference: '', paymentCode: '', resultCode: '', publisherOrderId: '' };
        expect(client.callbackSignatureVersion(v1Body(emptied))).toBe(0);
        const body = v1Body();
        delete body.reference; delete body.paymentCode; delete body.resultCode; delete body.publisherOrderId;
        expect(client.callbackSignatureVersion(body)).toBe(0);
    });

    test.each([
        ['empty reference', { reference: '' }],
        ['empty resultCode', { resultCode: '' }],
        ['missing reference', { reference: undefined }],
        ['missing resultCode', { resultCode: undefined }]
    ])('a correctly V2-signed callback with %s is refused', (_name, overrides) => {
        const { client } = loadClient(V2_ONLY);
        expect(client.callbackSignatureVersion(v2Body(overrides))).toBe(0);
    });

    test.each([
        ['into paymentCode', { paymentCode: 'I10', resultCode: '0' }],
        ['into publisherOrderId', { resultCode: '0', publisherOrderId: '0PUB1' }],
        ['from paymentCode', { paymentCode: 'I', resultCode: '100' }]
    ])('a genuine success callback with a character shifted %s is refused', (_name, shifted) => {
        const { client } = loadClient(V2_ONLY);
        const genuine = v2Body({ resultCode: '00' });
        expect(client.callbackSignatureVersion(genuine)).toBe(2);
        expect(client.callbackSignatureVersion({ ...genuine, ...shifted })).toBe(0);
    });

    test('paymentCode and publisherOrderId may be absent or empty: they sign as empty strings', () => {
        const { client } = loadClient(V2_ONLY);
        const noPublisher = v2Body({ publisherOrderId: undefined });
        delete noPublisher.publisherOrderId;
        expect(client.callbackSignatureVersion(noPublisher)).toBe(2);
        expect(client.callbackSignatureVersion(v2Body({ paymentCode: '', publisherOrderId: '' }))).toBe(2);
    });

    test.each([
        ['paymentCode array', { paymentCode: ['I1'] }],
        ['publisherOrderId array', { publisherOrderId: ['PUB1'] }],
        ['reference array', { reference: ['DS1'] }],
        ['resultCode number', { resultCode: 1 }]
    ])('%s is refused as V2 without throwing', (_name, overrides) => {
        const { client } = loadClient(V2_ONLY);
        const body = { ...v2Body(), ...overrides };
        expect(() => client.callbackSignatureVersion(body)).not.toThrow();
        expect(client.callbackSignatureVersion(body)).toBe(0);
    });

    test('a non-string paymentCode only blocks V2: the V1 signature still decides while V1 is accepted', () => {
        const { client } = loadClient();
        expect(client.callbackSignatureVersion({ ...v1Body(), paymentCode: ['I1'] })).toBe(1);
    });

    test('keeps the old guards: other merchant, missing fields, no credentials, upper-case signature', () => {
        const { client } = loadClient();
        expect(client.callbackSignatureVersion(undefined)).toBe(0);
        expect(client.callbackSignatureVersion({})).toBe(0);
        expect(client.callbackSignatureVersion({ ...v2Body(), merchantCode: 'OTHER' })).toBe(0);
        expect(client.callbackSignatureVersion({ ...v2Body(), amount: { a: 1 } })).toBe(0);
        expect(client.callbackSignatureVersion({ ...v2Body(), signature: ['x'] })).toBe(0);
        const upper = v2Body();
        expect(client.callbackSignatureVersion({ ...upper, signature: ` ${upper.signature.toUpperCase()} ` })).toBe(2);
        expect(loadClient({ DUITKU_API_KEY: '' }).client.callbackSignatureVersion(v2Body())).toBe(0);
    });
});

describe('createTransaction', () => {
    test('posts the signed inquiry to the sandbox by default and maps the response', async () => {
        const { client, axios } = loadClient();
        axios.post.mockResolvedValue({ data: { statusCode: '00', statusMessage: 'SUCCESS', reference: 'DS123', qrString: '000201...', vaNumber: '', paymentUrl: 'https://pay', amount: '99000' } });

        const result = await client.createTransaction(BASE_ORDER);

        const [url, payload] = axios.post.mock.calls[0];
        expect(url).toBe('https://sandbox.duitku.com/webapi/api/merchant/v2/inquiry');
        expect(payload).toMatchObject({
            merchantCode: MERCHANT,
            paymentAmount: 99000,
            paymentMethod: 'NQ',
            merchantOrderId: BASE_ORDER.orderRef,
            email: 'pasien@example.com',
            expiryPeriod: 60,
            callbackUrl: 'https://dokterdibya.com/api/webhooks/duitku/callback'
        });
        expect(payload.signature).toBe(hmac(`${MERCHANT}${BASE_ORDER.orderRef}99000`));
        expect(payload.customerVaName.length).toBeLessThanOrEqual(20);
        expect(result).toMatchObject({ reference: 'DS123', qrString: '000201...', paymentUrl: 'https://pay' });
        expect(result.vaNumber).toBeNull();
    });

    test('signature V1 is the default: the payload has no signatureVersion and keeps its exact shape', async () => {
        const { client, axios } = loadClient();
        axios.post.mockResolvedValue({ data: { statusCode: '00', reference: 'R', qrString: 'q', amount: '99000' } });
        await client.createTransaction({ ...BASE_ORDER, phone: '0811' });

        const payload = axios.post.mock.calls[0][1];
        expect(payload).not.toHaveProperty('signatureVersion');
        expect(Object.keys(payload)).toEqual(['merchantCode', 'paymentAmount', 'paymentMethod', 'merchantOrderId', 'productDetails',
            'email', 'customerVaName', 'callbackUrl', 'returnUrl', 'signature', 'phoneNumber', 'expiryPeriod']);
        expect(payload.signature).toBe(hmac(`${MERCHANT}${BASE_ORDER.orderRef}99000`));
    });

    test.each(['1', '02', 'v2', ' 2', ''])('DUITKU_SIGNATURE_VERSION=%p falls back to V1', async version => {
        const { client, axios } = loadClient({ DUITKU_SIGNATURE_VERSION: version });
        axios.post.mockResolvedValue({ data: { statusCode: '00', reference: 'R', qrString: 'q', amount: '99000' } });
        await client.createTransaction(BASE_ORDER);

        const payload = axios.post.mock.calls[0][1];
        expect(payload).not.toHaveProperty('signatureVersion');
        expect(payload.signature).toBe(hmac(`${MERCHANT}${BASE_ORDER.orderRef}99000`));
    });

    test('DUITKU_SIGNATURE_VERSION=2 sends signatureVersion "2" and signs the email and paymentMethod of the payload', async () => {
        const { client, axios } = loadClient({ DUITKU_SIGNATURE_VERSION: '2' });
        axios.post.mockResolvedValue({ data: { statusCode: '00', reference: 'R', vaNumber: '8888', amount: '99000' } });
        await client.createTransaction({ ...BASE_ORDER, methodCode: 'I1' });

        const payload = axios.post.mock.calls[0][1];
        expect(payload.signatureVersion).toBe('2');
        expect(payload.signature).toBe(hmac(`${MERCHANT}${payload.merchantOrderId}${payload.paymentAmount}${payload.email}${payload.paymentMethod}`));
        expect(payload.signature).toBe(hmac(`${MERCHANT}${BASE_ORDER.orderRef}99000pasien@example.comI1`));
        expect(payload.signature).not.toBe(hmac(`${MERCHANT}${BASE_ORDER.orderRef}99000`));
        const logger = require('../../utils/logger');
        expect(logger.info).toHaveBeenCalledWith('[Duitku] Creating transaction', expect.objectContaining({ signatureVersion: 2 }));
    });

    test.each([
        ['empty', ''],
        ['missing', undefined],
        ['null', null]
    ])('signature V2 refuses an %s email before calling Duitku', async (_name, email) => {
        const { client, axios } = loadClient({ DUITKU_SIGNATURE_VERSION: '2' });
        await expect(client.createTransaction({ ...BASE_ORDER, email })).rejects.toThrow(/email/i);
        expect(axios.post).not.toHaveBeenCalled();
    });

    test('returns patients to the sisiwanita.id portal by default, or to the page the caller asks for', async () => {
        const { client, axios } = loadClient();
        axios.post.mockResolvedValue({ data: { statusCode: '00', reference: 'R', qrString: 'q', amount: '99000' } });
        await client.createTransaction(BASE_ORDER);
        expect(axios.post.mock.calls[0][1].returnUrl).toBe('https://sisiwanita.id/patient-menu.html');

        await client.createTransaction({ ...BASE_ORDER, returnUrl: 'https://sisiwanita.id/bayar-estimasi.html?order=DPK-1' });
        expect(axios.post.mock.calls[1][1].returnUrl).toBe('https://sisiwanita.id/bayar-estimasi.html?order=DPK-1');
    });

    test('DUITKU_RETURN_URL overrides the default return page', async () => {
        const { client, axios } = loadClient({ DUITKU_RETURN_URL: 'https://example.test/back' });
        axios.post.mockResolvedValue({ data: { statusCode: '00', reference: 'R', qrString: 'q', amount: '99000' } });
        await client.createTransaction(BASE_ORDER);
        expect(axios.post.mock.calls[0][1].returnUrl).toBe('https://example.test/back');
    });

    test('isProduction is true only for DUITKU_PRODUCTION=true', () => {
        expect(loadClient().client.isProduction()).toBe(false);
        expect(loadClient({ DUITKU_PRODUCTION: 'TRUE' }).client.isProduction()).toBe(false);
        expect(loadClient({ DUITKU_PRODUCTION: 'true' }).client.isProduction()).toBe(true);
    });

    test('uses the production host only when DUITKU_PRODUCTION is true', async () => {
        const { client, axios } = loadClient({ DUITKU_PRODUCTION: 'true' });
        axios.post.mockResolvedValue({ data: { statusCode: '00', reference: 'R', vaNumber: '8888', amount: '99000' } });
        await client.createTransaction({ ...BASE_ORDER, methodCode: 'I1' });
        expect(axios.post.mock.calls[0][0]).toBe('https://passport.duitku.com/webapi/api/merchant/v2/inquiry');
    });

    test('throws when Duitku does not answer statusCode 00', async () => {
        const { client, axios } = loadClient();
        axios.post.mockResolvedValue({ data: { statusCode: '02', statusMessage: 'Payment channel not available' } });
        await expect(client.createTransaction(BASE_ORDER)).rejects.toThrow('Payment channel not available');
    });

    test('throws a readable error when the HTTP call fails', async () => {
        const { client, axios } = loadClient();
        axios.post.mockRejectedValue(Object.assign(new Error('Request failed'), { response: { status: 400, data: { Message: 'Wrong signature' } } }));
        await expect(client.createTransaction(BASE_ORDER)).rejects.toThrow('Wrong signature');
    });

    test.each([
        ['amount below the Rp10.000 minimum', { amount: 9999 }],
        ['non integer amount', { amount: 99000.5 }],
        ['order reference longer than 50 characters', { orderRef: 'x'.repeat(51) }],
        ['empty order reference', { orderRef: '' }],
        ['missing payment method', { methodCode: '' }]
    ])('refuses %s before calling Duitku', async (_name, override) => {
        const { client, axios } = loadClient();
        await expect(client.createTransaction({ ...BASE_ORDER, ...override })).rejects.toThrow();
        expect(axios.post).not.toHaveBeenCalled();
    });

    test('refuses to run when credentials are missing', async () => {
        const { client, axios } = loadClient({ DUITKU_MERCHANT_CODE: '' });
        expect(client.isConfigured()).toBe(false);
        await expect(client.createTransaction(BASE_ORDER)).rejects.toThrow(/Duitku tidak dikonfigurasi/);
        expect(axios.post).not.toHaveBeenCalled();
    });
});

describe('checkTransaction', () => {
    test('posts the signed status request and reports paid only for statusCode 00', async () => {
        const { client, axios } = loadClient();
        axios.post.mockResolvedValue({ data: { merchantOrderId: 'ORDER-1', reference: 'DS1', amount: '99000', fee: '0', statusCode: '00', statusMessage: 'SUCCESS' } });

        const result = await client.checkTransaction('ORDER-1');

        const [url, payload] = axios.post.mock.calls[0];
        expect(url).toBe('https://sandbox.duitku.com/webapi/api/merchant/transactionStatus');
        expect(payload).toEqual({ merchantCode: MERCHANT, merchantOrderId: 'ORDER-1', signature: hmac(`${MERCHANT}ORDER-1`) });
        expect(result).toMatchObject({ paid: true, pending: false, statusCode: '00', amount: 99000, reference: 'DS1' });
    });

    test.each([
        ['01', false, true],
        ['02', false, false]
    ])('statusCode %s maps to paid=%s pending=%s', async (statusCode, paid, pending) => {
        const { client, axios } = loadClient();
        axios.post.mockResolvedValue({ data: { merchantOrderId: 'ORDER-1', amount: '99000', statusCode, statusMessage: 'x' } });
        const result = await client.checkTransaction('ORDER-1');
        expect(result.paid).toBe(paid);
        expect(result.pending).toBe(pending);
    });

    test('propagates network failures so the caller can retry later', async () => {
        const { client, axios } = loadClient();
        axios.post.mockRejectedValue(new Error('socket hang up'));
        await expect(client.checkTransaction('ORDER-1')).rejects.toThrow('socket hang up');
    });
});

describe('payment methods offered to patients', () => {
    test('QRIS uses Nusapay QRIS (SQ), the only QRIS the production Duitku project offers', () => {
        const { client } = loadClient();
        expect(client.PAYMENT_METHODS.qris).toEqual({ code: 'SQ', type: 'qris', label: 'QRIS' });
        expect(Object.values(client.PAYMENT_METHODS).map(method => method.code)).not.toContain('NQ');
    });

    test('every method is enabled when DUITKU_DISABLED_METHODS is not set', () => {
        delete process.env.DUITKU_DISABLED_METHODS;
        const { client } = loadClient();
        expect(Object.keys(client.enabledPaymentMethods())).toEqual(Object.keys(client.PAYMENT_METHODS).filter(key => key !== 'ovo'));
    });

    test('DUITKU_DISABLED_METHODS hides the listed keys (spaces and case ignored), read on every call', () => {
        const { client } = loadClient({ DUITKU_DISABLED_METHODS: ' QRIS , va_bca,unknown ' });
        expect(Object.keys(client.enabledPaymentMethods())).toEqual(['va_bni', 'va_bri', 'va_mandiri', 'va_bsi', 'va_cimb', 'va_permata', 'va_danamon', 'va_maybank', 'va_atm_bersama']);
        process.env.DUITKU_DISABLED_METHODS = 'va_bca';
        expect(Object.keys(client.enabledPaymentMethods())).toEqual(['qris', 'va_bni', 'va_bri', 'va_mandiri', 'va_bsi', 'va_cimb', 'va_permata', 'va_danamon', 'va_maybank', 'va_atm_bersama']);
        delete process.env.DUITKU_DISABLED_METHODS;
    });

    test('OVO is offered only with DUITKU_OVO_LIVE=true, to the pilot list when one is set', () => {
        const { client } = loadClient();
        const has = patientId => Object.keys(client.enabledPaymentMethods(patientId)).includes('ovo');
        const keys = ['DUITKU_OVO_LIVE', 'DUITKU_OVO_PATIENTS', 'DUITKU_DISABLED_METHODS'];
        try {
            expect(client.PAYMENT_METHODS.ovo).toEqual({ code: 'OV', type: 'ewallet', label: 'OVO' });
            keys.forEach(key => delete process.env[key]);
            expect(has('P1')).toBe(false);
            process.env.DUITKU_OVO_LIVE = 'true';
            expect(has('P1')).toBe(true);
            process.env.DUITKU_OVO_PATIENTS = ' P1 , P2';
            expect([has('P1'), has('P2'), has('P3'), has()]).toEqual([true, true, false, false]);
            process.env.DUITKU_DISABLED_METHODS = 'ovo';
            expect(has('P1')).toBe(false);
        } finally {
            keys.forEach(key => delete process.env[key]);
        }
    });

    test('an OVO transaction without a payment page is a failure; other methods do not need one', async () => {
        const { client, axios } = loadClient();
        const params = { orderRef: 'DPK-1', amount: 50000, productDetails: 'x', email: 'a@b.co' };
        axios.post.mockResolvedValue({ data: { statusCode: '00', reference: 'R1' } });
        await expect(client.createTransaction({ ...params, methodCode: 'OV' })).rejects.toThrow('halaman pembayaran');
        await expect(client.createTransaction({ ...params, methodCode: 'I1' })).resolves.toMatchObject({ paymentUrl: null });
        axios.post.mockResolvedValue({ data: { statusCode: '00', reference: 'R1', paymentUrl: 'https://passport.duitku.com/ovo/1' } });
        await expect(client.createTransaction({ ...params, methodCode: 'OV' })).resolves.toMatchObject({ paymentUrl: 'https://passport.duitku.com/ovo/1' });
    });

    test('publicPaymentUrl: only a pending e-wallet order with an https page', () => {
        const { client } = loadClient();
        const ovo = { type: 'ewallet' };
        const order = { status: 'pending', payment_url: 'https://passport.duitku.com/ovo/1' };
        expect(client.publicPaymentUrl(order, ovo)).toBe(order.payment_url);
        expect(client.publicPaymentUrl(order, { type: 'va' })).toBeNull();
        expect(client.publicPaymentUrl({ ...order, status: 'paid' }, ovo)).toBeNull();
        expect(client.publicPaymentUrl({ ...order, payment_url: 'javascript:alert(1)' }, ovo)).toBeNull();
        expect(client.publicPaymentUrl({ ...order, payment_url: null }, ovo)).toBeNull();
    });

    test('the Dec 2026 banks map to the Duitku codes, and only ATM Bersama is an interbank transfer to Maybank 016', () => {
        const { client } = loadClient();
        const codes = Object.fromEntries(Object.entries(client.PAYMENT_METHODS).map(([key, m]) => [key, m.code]));
        expect(codes).toMatchObject({ va_bsi: 'BV', va_cimb: 'B1', va_permata: 'BT', va_danamon: 'DM', va_maybank: 'VA', va_atm_bersama: 'A1' });
        for (const [key, method] of Object.entries(client.PAYMENT_METHODS)) {
            expect(key.length).toBeLessThanOrEqual(20); // payment_orders.payment_method VARCHAR(20)
            if (key === 'va_atm_bersama') expect(method.interbank).toEqual({ code: '016', bank: 'Maybank' });
            else expect(method.interbank).toBeUndefined();
        }
    });

    test('getPaymentFees posts the signed request to the active host and maps totalFee by method', async () => {
        const { client, axios } = loadClient();
        axios.post.mockResolvedValue({ data: { responseCode: '00', paymentFee: [
            { paymentMethod: 'I1', totalFee: '3000' },
            { paymentMethod: 'M2', totalFee: 4000 }
        ] } });

        const fees = await client.getPaymentFees(100000);

        expect(fees).toEqual({ I1: 3000, M2: 4000 });
        const [url, body] = axios.post.mock.calls[0];
        expect(url.startsWith('https://sandbox.duitku.com/')).toBe(true);
        expect(url.endsWith('/paymentmethod/getpaymentmethod')).toBe(true);
        expect(body.merchantcode).toBe(MERCHANT);
        expect(body.amount).toBe(100000);
        expect(body.datetime).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
        expect(body.signature).toBe(hmac(`${MERCHANT}100000${body.datetime}`));
    });

    test('getPaymentFees throws on a non-00 answer and on a request error', async () => {
        const { client, axios } = loadClient();
        axios.post.mockResolvedValueOnce({ data: { responseCode: '99', Message: 'bad' } });
        await expect(client.getPaymentFees(100000)).rejects.toThrow();
        axios.post.mockRejectedValueOnce(new Error('socket hang up'));
        await expect(client.getPaymentFees(100000)).rejects.toThrow('socket hang up');
    });
});
