/**
 * Duitku payment gateway client (API v2, HMAC-SHA256 signatures).
 *
 * Used for premium patient packages and for the optional prepayment of the estimated cost of a
 * Klinik Privat visit (CheckupPrepayService). Clinic bills themselves stay on Xendit
 * (see xendit-payment.js). Written against docs.duitku.com/api/en (Apr 2026; signature V2 added
 * Dec 2026). Every signature is lowercase hex HMAC_SHA256(text, apiKey), fields joined without a
 * separator:
 *   - inquiry signature V1  = merchantCode + merchantOrderId + paymentAmount
 *   - inquiry signature V2  = V1 text + email + paymentMethod (request carries signatureVersion: '2')
 *   - callback signature V1 = merchantCode + amount + merchantOrderId
 *   - callback signature V2 = V1 text + reference + paymentCode + resultCode + publisherOrderId
 *   - check signature       = merchantCode + merchantOrderId (one version only)
 * DUITKU_SIGNATURE_VERSION=2 makes new requests use V2 (anything else: V1). Duitku signs a callback
 * with the version of its request and does not say which one, so callbacks are checked against V2
 * first and then V1. V1 callbacks are refused only when we send V2 and DUITKU_CALLBACK_ACCEPT_V1=false.
 * Check Transaction must not be called repeatedly (Duitku blocks the caller for
 * about an hour), so callers have to throttle it.
 */

const crypto = require('crypto');
const axios = require('axios');
const logger = require('./logger');

const MIN_AMOUNT_IDR = 10000;
const MAX_ORDER_ID_LENGTH = 50;
const MAX_VA_NAME_LENGTH = 20;
const MAX_PRODUCT_DETAILS_LENGTH = 255;
const REQUEST_TIMEOUT_MS = 30000;

const DEFAULT_CALLBACK_URL = 'https://dokterdibya.com/api/webhooks/duitku/callback';
// Patients use the portal on sisiwanita.id (dokterdibya.com "/" redirects there).
const DEFAULT_RETURN_URL = 'https://sisiwanita.id/patient-menu.html';

// Key the patient app sends -> Duitku paymentMethod code.
// QRIS = Nusapay QRIS (SQ; any QRIS app can pay it): the only QRIS the production project offers
// (Get Payment Method, 2026-12-07; a production inquiry returned a QR string). The sandbox project
// used ShopeePay QRIS (SP) until then. Expiry 60 minutes.
const PAYMENT_METHODS = Object.freeze({
    qris: { code: 'SQ', type: 'qris', label: 'QRIS' },
    // OVO (redirect): the patient pays on Duitku's page behind paymentUrl. Production offers it since Dec 2026.
    // Closed unless DUITKU_OVO_LIVE=true (see enabledPaymentMethods).
    ovo: { code: 'OV', type: 'ewallet', label: 'OVO' },
    va_bni: { code: 'I1', type: 'va', label: 'VA BNI' },
    va_bri: { code: 'BR', type: 'va', label: 'VA BRI' },
    va_mandiri: { code: 'M2', type: 'va', label: 'VA Mandiri' },
    va_bca: { code: 'BC', type: 'va', label: 'VA BCA' },
    // Added 2026-12-05 (codes from docs.duitku.com/api/id and the production Get Payment Method list).
    va_bsi: { code: 'BV', type: 'va', label: 'VA BSI' },
    va_cimb: { code: 'B1', type: 'va', label: 'VA CIMB Niaga' },
    va_permata: { code: 'BT', type: 'va', label: 'VA Permata' },
    va_danamon: { code: 'DM', type: 'va', label: 'VA Danamon' },
    // A Maybank VA also takes interbank transfers from other banks via Realtime Online (not BI-FAST), verified 2026-12-10.
    va_maybank: { code: 'VA', type: 'va', label: 'VA Maybank (bisa dari bank lain)' },
    // ATM Bersama: patients of any other bank pay by interbank transfer to Maybank (bank code 016)
    // followed by the VA number (Duitku hosted page, 2026-12-05).
    va_atm_bersama: { code: 'A1', type: 'va', label: 'ATM Bersama (bank lain)', interbank: { code: '016', bank: 'Maybank' } }
});

/**
 * Methods patients may pick now: PAYMENT_METHODS minus the keys in DUITKU_DISABLED_METHODS
 * (comma-separated, e.g. "qris,va_bca"). Read on every call, so a method switched on at Duitku
 * only needs an .env change and a reload. Production (Dec 2026): QRIS waits for Duitku's
 * provider approval and VA BCA needs a business account. Old orders keep their labels through
 * PAYMENT_METHODS.
 * OVO also needs DUITKU_OVO_LIVE=true; DUITKU_OVO_PATIENTS (comma-separated ids, empty = everyone)
 * is its pilot list, so with a list set a caller without a patient id never gets OVO.
 * @param {string} [patientId]
 */
function enabledPaymentMethods(patientId) {
    const disabled = new Set(String(process.env.DUITKU_DISABLED_METHODS || '')
        .split(',')
        .map(key => key.trim().toLowerCase())
        .filter(Boolean));
    return Object.fromEntries(Object.entries(PAYMENT_METHODS).filter(([key]) => !disabled.has(key)
        && (key !== 'ovo' || ovoOpenFor(patientId))));
}

function ovoOpenFor(patientId) {
    if (process.env.DUITKU_OVO_LIVE !== 'true') return false;
    const pilot = String(process.env.DUITKU_OVO_PATIENTS || '').split(',').map(id => id.trim()).filter(Boolean);
    return !pilot.length || pilot.includes(String(patientId || ''));
}

/** The page where the patient pays an e-wallet order (null for every other method, a closed order or a non-https URL). */
function publicPaymentUrl(order, method) {
    if (!method || method.type !== 'ewallet' || order.status !== 'pending') return null;
    return /^https:\/\//i.test(order.payment_url || '') ? order.payment_url : null;
}

function readConfig() {
    const isProduction = process.env.DUITKU_PRODUCTION === 'true';
    const host = isProduction ? 'https://passport.duitku.com' : 'https://sandbox.duitku.com';
    const signatureVersion = process.env.DUITKU_SIGNATURE_VERSION === '2' ? 2 : 1;
    return {
        merchantCode: String(process.env.DUITKU_MERCHANT_CODE || '').trim(),
        apiKey: String(process.env.DUITKU_API_KEY || '').trim(),
        isProduction,
        signatureVersion,
        // V1 callbacks cannot be switched off while we still send V1 requests (no self lock-out).
        acceptV1Callbacks: signatureVersion !== 2 || process.env.DUITKU_CALLBACK_ACCEPT_V1 !== 'false',
        inquiryUrl: `${host}/webapi/api/merchant/v2/inquiry`,
        statusUrl: `${host}/webapi/api/merchant/transactionStatus`,
        paymentMethodUrl: `${host}/webapi/api/merchant/paymentmethod/getpaymentmethod`,
        callbackUrl: process.env.DUITKU_CALLBACK_URL || DEFAULT_CALLBACK_URL,
        returnUrl: process.env.DUITKU_RETURN_URL || DEFAULT_RETURN_URL
    };
}

function isConfigured() {
    const { merchantCode, apiKey } = readConfig();
    return Boolean(merchantCode && apiKey);
}

/** True only when DUITKU_PRODUCTION is 'true' (real money). Read on every call. */
function isProduction() {
    return readConfig().isProduction;
}

function hmacHex(text, apiKey) {
    return crypto.createHmac('sha256', apiKey).update(text).digest('hex');
}

function signInquiry(merchantOrderId, paymentAmount) {
    const { merchantCode, apiKey } = readConfig();
    return hmacHex(`${merchantCode}${merchantOrderId}${paymentAmount}`, apiKey);
}

/**
 * Signature V2 of a Request Transaction (the request must also carry signatureVersion: '2').
 * email and paymentMethod must be exactly the values sent in the request body.
 * @param {string} merchantOrderId
 * @param {number} paymentAmount
 * @param {string} email
 * @param {string} paymentMethod - Duitku paymentMethod code
 * @returns {string}
 */
function signInquiryV2(merchantOrderId, paymentAmount, email, paymentMethod) {
    const { merchantCode, apiKey } = readConfig();
    return hmacHex(`${merchantCode}${merchantOrderId}${paymentAmount}${email}${paymentMethod}`, apiKey);
}

function signCallback(amount, merchantOrderId) {
    const { merchantCode, apiKey } = readConfig();
    return hmacHex(`${merchantCode}${amount}${merchantOrderId}`, apiKey);
}

/**
 * Signature V2 of a callback: the V1 fields plus reference, paymentCode, resultCode and
 * publisherOrderId, so the payment result itself is signed.
 * @param {Object} fields
 * @param {string} fields.amount
 * @param {string} fields.merchantOrderId
 * @param {string} fields.reference
 * @param {string} fields.paymentCode
 * @param {string} fields.resultCode
 * @param {string} fields.publisherOrderId
 * @returns {string}
 */
function signCallbackV2({ amount, merchantOrderId, reference, paymentCode, resultCode, publisherOrderId }) {
    const { merchantCode, apiKey } = readConfig();
    return hmacHex(`${merchantCode}${amount}${merchantOrderId}${reference}${paymentCode}${resultCode}${publisherOrderId}`, apiKey);
}

function signCheck(merchantOrderId) {
    const { merchantCode, apiKey } = readConfig();
    return hmacHex(`${merchantCode}${merchantOrderId}`, apiKey);
}

/**
 * The four extra fields a V2 callback signs, or null when the body cannot be a V2 callback.
 * reference and resultCode must be non-empty strings: with all four fields empty the V2 text
 * equals the V1 text, and a V1 signature would pass as V2. paymentCode and publisherOrderId may
 * be absent (signed as ''), but a value that is not a string is never signed.
 * resultCode must be exactly two digits (docs: "00 - Success 01 - Failed"). The fields are joined
 * without separators, so this stops a character being shifted across the paymentCode/resultCode
 * boundary of a genuine success callback to fake a failure (e.g. "I1"+"00" -> "I10"+"0").
 */
function callbackV2Fields(body) {
    const { reference, resultCode } = body;
    if (typeof reference !== 'string' || !reference || typeof resultCode !== 'string' || !/^\d{2}$/.test(resultCode)) return null;
    const optional = {};
    for (const name of ['paymentCode', 'publisherOrderId']) {
        const value = body[name];
        if (value === undefined || value === null) optional[name] = '';
        else if (typeof value === 'string') optional[name] = value;
        else return null;
    }
    return { reference, resultCode, paymentCode: optional.paymentCode, publisherOrderId: optional.publisherOrderId };
}

/**
 * Which signature version a callback Duitku posted to us was signed with. Never throws.
 * V2 is checked first; V1 only while it is still accepted (see readConfig).
 * @param {Object} body - parsed application/x-www-form-urlencoded body
 * @returns {0|1|2} 0 = no valid signature
 */
function callbackSignatureVersion(body) {
    try {
        const { merchantCode, apiKey, acceptV1Callbacks } = readConfig();
        if (!merchantCode || !apiKey || !body || typeof body !== 'object') return 0;
        if (typeof body.signature !== 'string' || typeof body.merchantOrderId !== 'string') return 0;
        if (String(body.merchantCode || '') !== merchantCode) return 0;
        if (body.amount === undefined || body.amount === null || typeof body.amount === 'object') return 0;

        const amount = String(body.amount);
        const received = Buffer.from(body.signature.trim().toLowerCase(), 'utf8');
        const matches = signature => {
            const expected = Buffer.from(signature, 'utf8');
            return expected.length === received.length && crypto.timingSafeEqual(expected, received);
        };

        const v2Fields = callbackV2Fields(body);
        if (v2Fields && matches(signCallbackV2({ amount, merchantOrderId: body.merchantOrderId, ...v2Fields }))) return 2;
        if (acceptV1Callbacks && matches(signCallback(amount, body.merchantOrderId))) return 1;
        return 0;
    } catch (_error) {
        return 0;
    }
}

/**
 * Verify the signature of a callback Duitku posted to us (V2, or V1 while accepted). Never throws.
 * @param {Object} body - parsed application/x-www-form-urlencoded body
 * @returns {boolean}
 */
function verifyCallbackSignature(body) {
    return callbackSignatureVersion(body) > 0;
}

function sanitizeVaName(name) {
    const cleaned = String(name || 'Pasien')
        .replace(/[^A-Za-z0-9 ]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .substring(0, MAX_VA_NAME_LENGTH)
        .trim();
    return cleaned || 'Pasien';
}

function describeError(error) {
    const data = error && error.response && error.response.data;
    if (data && typeof data === 'object') {
        if (data.Message) return String(data.Message);
        if (data.message) return String(data.message);
        if (data.statusMessage) return String(data.statusMessage);
    }
    return (error && error.message) || 'Permintaan ke Duitku gagal';
}

function requireConfigured() {
    if (!isConfigured()) {
        throw new Error('Duitku tidak dikonfigurasi. Set DUITKU_MERCHANT_CODE dan DUITKU_API_KEY di .env');
    }
}

/**
 * Create a QRIS, virtual account or OVO transaction.
 * @param {Object} params
 * @param {string} params.orderRef - our unique merchantOrderId (max 50 chars)
 * @param {number} params.amount - integer IDR, at least 10.000
 * @param {string} params.methodCode - Duitku paymentMethod code (see PAYMENT_METHODS)
 * @param {string} params.productDetails
 * @param {string} params.email - required (and signed) when DUITKU_SIGNATURE_VERSION=2
 * @param {string} [params.customerName]
 * @param {string} [params.phone]
 * @param {number} [params.expiryMinutes]
 * @param {string} [params.returnUrl] - where Duitku's hosted page sends the patient back; defaults to DUITKU_RETURN_URL
 * @returns {Promise<{reference:string, vaNumber:?string, qrString:?string, paymentUrl:?string, amount:number, raw:Object}>}
 */
async function createTransaction({ orderRef, amount, methodCode, productDetails, email, customerName, phone, expiryMinutes, returnUrl }) {
    requireConfigured();

    if (!orderRef || String(orderRef).length > MAX_ORDER_ID_LENGTH) {
        throw new Error('Referensi order tidak valid (maksimal 50 karakter)');
    }
    if (!Number.isInteger(amount) || amount < MIN_AMOUNT_IDR) {
        throw new Error(`Nominal minimal Rp${MIN_AMOUNT_IDR.toLocaleString('id-ID')} dan harus bilangan bulat`);
    }
    if (!methodCode) {
        throw new Error('Metode pembayaran Duitku tidak valid');
    }

    const config = readConfig();
    const useV2 = config.signatureVersion === 2;
    if (useV2 && (typeof email !== 'string' || !email)) {
        throw new Error('Email wajib diisi untuk transaksi Duitku');
    }

    const payload = {
        merchantCode: config.merchantCode,
        paymentAmount: amount,
        paymentMethod: methodCode,
        merchantOrderId: orderRef,
        productDetails: String(productDetails || 'Paket Premium').substring(0, MAX_PRODUCT_DETAILS_LENGTH),
        email,
        customerVaName: sanitizeVaName(customerName),
        callbackUrl: config.callbackUrl,
        returnUrl: returnUrl || config.returnUrl,
        signature: signInquiry(orderRef, amount)
    };
    if (phone) payload.phoneNumber = String(phone);
    if (expiryMinutes) payload.expiryPeriod = Math.round(expiryMinutes);
    if (useV2) {
        // Sign the very values that are sent; signatureVersion is a string in Duitku's docs.
        payload.signature = signInquiryV2(payload.merchantOrderId, payload.paymentAmount, payload.email, payload.paymentMethod);
        payload.signatureVersion = '2';
    }

    logger.info('[Duitku] Creating transaction', { orderRef, amount, methodCode, signatureVersion: config.signatureVersion });

    let data;
    try {
        const response = await axios.post(config.inquiryUrl, payload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: REQUEST_TIMEOUT_MS
        });
        data = response.data || {};
    } catch (error) {
        logger.error('[Duitku] Create transaction request failed', { orderRef, status: error.response && error.response.status, message: describeError(error) });
        throw new Error(describeError(error));
    }

    if (String(data.statusCode) !== '00') {
        logger.error('[Duitku] Create transaction rejected', { orderRef, statusCode: data.statusCode, statusMessage: data.statusMessage });
        throw new Error(data.statusMessage || data.Message || 'Duitku menolak transaksi');
    }
    // OVO can only be paid on that page: without it the order would stay open with no way to pay.
    if (methodCode === PAYMENT_METHODS.ovo.code && !/^https:\/\//i.test(data.paymentUrl || '')) {
        logger.error('[Duitku] OVO transaction without a payment page', { orderRef });
        throw new Error('Duitku tidak mengirim halaman pembayaran OVO');
    }

    return {
        reference: data.reference || null,
        vaNumber: data.vaNumber || null,
        qrString: data.qrString || null,
        paymentUrl: data.paymentUrl || null,
        amount: Number(data.amount) || amount,
        raw: data
    };
}

/**
 * Ask Duitku for the status of one transaction.
 * Do NOT call this in a loop: Duitku blocks callers that poll it.
 * @param {string} orderRef
 * @returns {Promise<{paid:boolean, pending:boolean, statusCode:string, reference:?string, amount:?number, fee:?number, raw:Object}>}
 */
async function checkTransaction(orderRef) {
    requireConfigured();
    const config = readConfig();
    const payload = {
        merchantCode: config.merchantCode,
        merchantOrderId: orderRef,
        signature: signCheck(orderRef)
    };

    let data;
    try {
        const response = await axios.post(config.statusUrl, payload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: REQUEST_TIMEOUT_MS
        });
        data = response.data || {};
    } catch (error) {
        logger.error('[Duitku] Check transaction request failed', { orderRef, status: error.response && error.response.status, message: describeError(error) });
        throw new Error(describeError(error));
    }

    const statusCode = String(data.statusCode === undefined ? '' : data.statusCode);
    const amount = Number(data.amount);
    const fee = Number(data.fee);
    return {
        paid: statusCode === '00',
        pending: statusCode === '01',
        statusCode,
        reference: data.reference || null,
        amount: Number.isFinite(amount) ? amount : null,
        fee: Number.isFinite(fee) ? fee : null,
        raw: data
    };
}

function formatLocalDateTime(date) {
    const pad = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
        `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Ask Duitku for the fee of every payment method at one amount (Get Payment Method).
 * signature = HMAC_SHA256(merchantCode + amount + datetime, apiKey); datetime is server local time.
 * @param {number} amount - integer IDR
 * @returns {Promise<Object<string, number>>} e.g. { I1: 3000, M2: 4000 }
 */
async function getPaymentFees(amount) {
    requireConfigured();
    const config = readConfig();
    const datetime = formatLocalDateTime(new Date());
    const payload = {
        merchantcode: config.merchantCode,
        amount,
        datetime,
        signature: hmacHex(`${config.merchantCode}${amount}${datetime}`, config.apiKey)
    };

    let data;
    try {
        const response = await axios.post(config.paymentMethodUrl, payload, {
            headers: { 'Content-Type': 'application/json' },
            timeout: REQUEST_TIMEOUT_MS
        });
        data = response.data || {};
    } catch (error) {
        logger.error('[Duitku] Get payment fees request failed', { amount, status: error.response && error.response.status, message: describeError(error) });
        throw new Error(describeError(error));
    }

    if (String(data.responseCode) !== '00') {
        logger.error('[Duitku] Get payment fees rejected', { amount, responseCode: data.responseCode, message: data.Message || data.responseMessage });
        throw new Error(data.Message || data.responseMessage || 'Duitku menolak permintaan biaya pembayaran');
    }

    const fees = {};
    for (const item of Array.isArray(data.paymentFee) ? data.paymentFee : []) {
        const fee = Number(item && item.totalFee);
        if (item && item.paymentMethod && Number.isFinite(fee)) fees[item.paymentMethod] = fee;
    }
    return fees;
}

module.exports = {
    MIN_AMOUNT_IDR,
    PAYMENT_METHODS,
    enabledPaymentMethods,
    publicPaymentUrl,
    isConfigured,
    isProduction,
    signInquiry,
    signInquiryV2,
    signCallback,
    signCallbackV2,
    signCheck,
    callbackSignatureVersion,
    verifyCallbackSignature,
    createTransaction,
    checkTransaction,
    getPaymentFees
};
