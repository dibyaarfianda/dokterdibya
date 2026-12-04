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
    test('QRIS uses ShopeePay QRIS (SP): Nobu QRIS (NQ) could not generate a QR in the Duitku sandbox', () => {
        const { client } = loadClient();
        expect(client.PAYMENT_METHODS.qris).toEqual({ code: 'SP', type: 'qris', label: 'QRIS' });
        expect(Object.values(client.PAYMENT_METHODS).map(method => method.code)).not.toContain('NQ');
    });

    test('every method is enabled when DUITKU_DISABLED_METHODS is not set', () => {
        delete process.env.DUITKU_DISABLED_METHODS;
        const { client } = loadClient();
        expect(Object.keys(client.enabledPaymentMethods())).toEqual(Object.keys(client.PAYMENT_METHODS));
    });

    test('DUITKU_DISABLED_METHODS hides the listed keys (spaces and case ignored), read on every call', () => {
        const { client } = loadClient({ DUITKU_DISABLED_METHODS: ' QRIS , va_bca,unknown ' });
        expect(Object.keys(client.enabledPaymentMethods())).toEqual(['va_bni', 'va_bri', 'va_mandiri', 'va_bsi', 'va_cimb', 'va_permata', 'va_danamon', 'va_maybank', 'va_atm_bersama']);
        process.env.DUITKU_DISABLED_METHODS = 'va_bca';
        expect(Object.keys(client.enabledPaymentMethods())).toEqual(['qris', 'va_bni', 'va_bri', 'va_mandiri', 'va_bsi', 'va_cimb', 'va_permata', 'va_danamon', 'va_maybank', 'va_atm_bersama']);
        delete process.env.DUITKU_DISABLED_METHODS;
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
