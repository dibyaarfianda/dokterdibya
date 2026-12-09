'use strict';

// The cashier bill response carries the newest VA order for this visit (read-only), so the panel can
// show "VA dibuat / dibayar" next to the bill total.

const mockDb = { query: jest.fn() };
const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

jest.mock('../../services/sunday-clinic/shared', () => ({
    db: mockDb,
    logger: mockLogger,
    findRecordByMrId: jest.fn(async () => ({ mr_id: 'DRD1700', patient_id: 'P0001' })),
    normalizeMrId: value => value,
    parseJson: (value, fallback) => (value ? (typeof value === 'string' ? JSON.parse(value) : value) : fallback),
    isPatientUser: () => false
}));
jest.mock('../../services/sunday-clinic/queue', () => ({ updateQueueStatus: jest.fn() }));
jest.mock('../../utils/pdf-generator', () => ({}));
jest.mock('../../services/r2Storage', () => ({}));
jest.mock('../../services/InventoryService', () => ({ deductStockFIFO: jest.fn() }));
jest.mock('../../services/PatientCreditLedger', () => ({}));
jest.mock('../../services/CheckupPrepayCoverage', () => ({ forBilling: jest.fn(async () => null) }));

const { getBillingByMrId } = require('../../services/sunday-clinic/billing');

function response() {
    return { statusCode: 200, status(code) { this.statusCode = code; return this; }, json: jest.fn() };
}

const CONFIRMED_BILL = { id: 5, mr_id: 'DRD1700', status: 'confirmed', total: 255000 };

function setup({ orders = [], bill = CONFIRMED_BILL } = {}) {
    mockDb.query.mockImplementation(async (sql, params) => {
        const text = String(sql);
        if (text.includes('FROM sunday_clinic_billings')) return [[bill]];
        if (text.includes('FROM sunday_clinic_billing_items')) return [[]];
        if (text.includes('FROM tagihan_payments')) return [[]];
        if (text.includes('FROM payment_orders')) return [orders];
        return [[]];
    });
}

async function run() {
    const res = response();
    await getBillingByMrId({ params: { mrId: 'DRD1700' } }, res, jest.fn());
    return res.json.mock.calls[0][0];
}

beforeEach(() => jest.clearAllMocks());

test('va_payment is null when the visit has no bill order', async () => {
    setup();
    const body = await run();
    expect(body.success).toBe(true);
    expect(body.data.va_payment).toBeNull();
});

test('va_payment carries the newest bill order of the visit', async () => {
    setup({ orders: [{
        order_ref: 'DPK-00000000-0000-4000-8000-000000000001', status: 'paid', payment_method: 'va_bni',
        amount_idr: 255000, created_at: new Date('2026-12-05T03:00:00Z'), paid_at: new Date('2026-12-05T03:05:00Z')
    }] });
    const body = await run();
    expect(body.data.va_payment).toEqual({
        status: 'paid',
        method_label: 'VA BNI',
        amount_idr: 255000,
        created_at: new Date('2026-12-05T03:00:00Z'),
        paid_at: new Date('2026-12-05T03:05:00Z'),
        bill_paid_by_va: false,
        order_ref: 'DPK-00000000-0000-4000-8000-000000000001',
        method_type: 'va',
        expires_at: null,
        qr_string: null
    });
    const orderQuery = mockDb.query.mock.calls.find(([sql]) => String(sql).includes('FROM payment_orders'));
    expect(orderQuery[0]).toContain("product_code = 'tagihan_klinik'");
    expect(orderQuery[0]).toContain("gateway_mode = 'live'");
    expect(orderQuery[0]).toContain("JSON_UNQUOTE(JSON_EXTRACT(item_snapshot, '$.mr_id')) = ?");
    expect(orderQuery[1]).toEqual(['DRD1700']);
});

describe('open QRIS (spec 6): qr_string only for a pending, unexpired QRIS order of this bill', () => {
    const future = () => new Date(Date.now() + 30 * 60 * 1000);
    const past = () => new Date(Date.now() - 60 * 1000);
    const order = overrides => ({
        order_ref: 'DPK-q', status: 'pending', payment_method: 'qris', amount_idr: 255000,
        created_at: new Date(), expires_at: future(), paid_at: null, qr_string: '00020101QRDATA',
        item_snapshot: JSON.stringify({ kind: 'clinic_bill', mr_id: 'DRD1700', credit_idr: 255000 }),
        ...overrides
    });

    test('pending unexpired QRIS order carries qr_string, method_type and expires_at', async () => {
        const open = order();
        setup({ orders: [open] });
        const va = (await run()).data.va_payment;
        expect(va.status).toBe('pending');
        expect(va.method_type).toBe('qris');
        expect(va.qr_string).toBe('00020101QRDATA');
        expect(va.expires_at).toEqual(open.expires_at);
    });

    test.each([
        ['expired', { expires_at: new Date(Date.now() - 1000) }],
        ['paid', { status: 'paid', paid_at: new Date() }],
        ['failed', { status: 'failed' }],
        ['no expiry', { expires_at: null }],
        ['a VA order', { payment_method: 'va_bni' }]
    ])('%s: no qr_string', async (_name, overrides) => {
        setup({ orders: [order(overrides)] });
        const va = (await run()).data.va_payment;
        expect(va.qr_string).toBeNull();
    });

    test('a VA order reports method_type va', async () => {
        setup({ orders: [order({ payment_method: 'va_bni', qr_string: null })] });
        expect((await run()).data.va_payment.method_type).toBe('va');
    });

    test('the main bill ignores orders of an additional bill of the same visit', async () => {
        const additional = order({ item_snapshot: JSON.stringify({ kind: 'clinic_bill', mr_id: 'DRD1700', additional_billing_id: 12, credit_idr: 1 }) });
        setup({ orders: [additional, order({ order_ref: 'DPK-main', status: 'paid', expires_at: past() })] });
        const va = (await run()).data.va_payment;
        expect(va.order_ref).toBe('DPK-main');
        expect(va.qr_string).toBeNull();
    });

    test('the bill view carries portal_shown_at and patient_cash_chosen_at', async () => {
        const shown = new Date('2026-12-10T03:00:00Z');
        const cash = new Date('2026-12-10T03:42:00Z');
        setup({ bill: { ...CONFIRMED_BILL, portal_shown_at: shown, patient_cash_chosen_at: cash } });
        const body = await run();
        expect(body.data.portal_shown_at).toEqual(shown);
        expect(body.data.patient_cash_chosen_at).toEqual(cash);
        const billQuery = mockDb.query.mock.calls.find(([sql]) => String(sql).includes('FROM sunday_clinic_billings'));
        expect(billQuery[0]).toContain('portal_shown_at');
        expect(billQuery[0]).toContain('patient_cash_chosen_at');
    });
});

describe('bill_paid_by_va: the bill was marked lunas at or after the VA was paid (R6)', () => {
    const paidOrder = paidAt => ({
        order_ref: 'DPK-x', status: 'paid', payment_method: 'va_bni', amount_idr: 255000,
        created_at: new Date('2026-12-05T03:00:00Z'), paid_at: paidAt
    });
    const paidBill = paidAt => ({ ...CONFIRMED_BILL, status: 'paid', paid_at: paidAt });

    test.each([
        ['auto-lunas after the callback', '2026-12-05T03:05:02Z', true],
        ['same second', '2026-12-05T03:05:00Z', true],
        ['order paid_at rounded up one second by DATETIME', '2026-12-05T03:04:59Z', true],
        ['cashier paid first, VA money arrived later', '2026-12-05T03:01:00Z', false]
    ])('%s', async (_name, billPaidAt, expected) => {
        setup({ orders: [paidOrder(new Date('2026-12-05T03:05:00Z'))], bill: paidBill(new Date(billPaidAt)) });
        const body = await run();
        expect(body.data.va_payment.bill_paid_by_va).toBe(expected);
    });

    test('false while the bill is not paid or a timestamp is missing', async () => {
        setup({ orders: [paidOrder(new Date('2026-12-05T03:05:00Z'))] });
        expect((await run()).data.va_payment.bill_paid_by_va).toBe(false);
        setup({ orders: [paidOrder(null)], bill: paidBill(new Date('2026-12-05T03:06:00Z')) });
        expect((await run()).data.va_payment.bill_paid_by_va).toBe(false);
        setup({ orders: [paidOrder(new Date('2026-12-05T03:05:00Z'))], bill: paidBill(null) });
        expect((await run()).data.va_payment.bill_paid_by_va).toBe(false);
    });
});

test('a pending order past its expiry is shown as expired', async () => {
    setup({ orders: [{ order_ref: 'DPK-x', status: 'pending', payment_method: 'va_bni', amount_idr: 100000, created_at: new Date('2020-01-01T00:00:00Z'), expires_at: new Date('2020-01-01T03:00:00Z'), paid_at: null }] });
    const body = await run();
    expect(body.data.va_payment.status).toBe('expired');
});

test('an unknown payment method falls back to its key as the label', async () => {
    setup({ orders: [{ order_ref: 'DPK-x', status: 'pending', payment_method: 'va_xyz', amount_idr: 100000, created_at: new Date(), paid_at: null }] });
    const body = await run();
    expect(body.data.va_payment.method_label).toBe('va_xyz');
    expect(body.data.va_payment.status).toBe('pending');
});

test('a failed order lookup does not break the bill response', async () => {
    mockDb.query.mockImplementation(async sql => {
        const text = String(sql);
        if (text.includes('FROM sunday_clinic_billings')) return [[{ id: 5, mr_id: 'DRD1700', status: 'confirmed', total: 255000 }]];
        if (text.includes('FROM payment_orders')) throw new Error('boom');
        return [[]];
    });
    const body = await run();
    expect(body.success).toBe(true);
    expect(body.data.va_payment).toBeNull();
    expect(mockLogger.warn).toHaveBeenCalled();
});

describe('staff UI copy', () => {
    const fs = require('fs');
    const path = require('path');
    const read = (...segments) => fs.readFileSync(path.join(__dirname, '../../..', ...segments), 'utf8').replace(/\r\n/g, '\n');
    const component = read('public', 'scripts', 'sunday-clinic', 'components', 'shared', 'billing.js');

    test('the bill panel shows the VA lines with escaped values', () => {
        const start = component.indexOf('const vaOrder');
        expect(start).toBeGreaterThan(-1);
        const block = component.slice(start, component.indexOf('const markPaidLabel', start));
        expect(block).toContain('dibuat ');
        expect(block).toContain(', menunggu pembayaran Rp');
        // Paid by the online payment: the portal status line says "Lunas otomatis, dibayar online (...) HH.MM".
        expect(block).toContain(': renderBillPortalStatus(billing);');
        expect(component).toContain('Lunas otomatis, dibayar online (');
        expect(block).toContain(' dibayar ');
        expect(block).toContain('— masuk saldo. Pakai "Pasien mengganti pembayaran", lalu Tandai Lunas.');
        expect(block).toContain('text-warning');
        expect(block).toContain("vaOrder.bill_paid_by_va === true");
        expect(block).toContain('setelah tagihan lunas — Rp');
        expect(block).toContain(' masuk saldo pasien</div>');
        expect(block).not.toMatch(/\$\{vaOrder\.[a-z_]+\}/);
        expect(component).toContain('${vaHtml}');
    });

    test('the shell toast text names the visit, or omits it when mrId is null', () => {
        const source = read('public', 'scripts', 'shell', 'prepay-paid-toast.js');
        expect(source).toContain("'clinic_bill_autopay_failed'");
        // The module is ESM; evaluate it as a function body with `export` stripped.
        const body = source.replace(/^export /gm, '') + '\nreturn { billAutopayFailedToastText };';
        const { billAutopayFailedToastText } = new Function(body)();
        expect(billAutopayFailedToastText({ mrId: 'DRD1700', reason: 'Saldo berubah' }))
            .toBe('Pembayaran online diterima untuk DRD1700, tagihan belum lunas otomatis: Saldo berubah. Tandai lunas di kasir.');
        expect(billAutopayFailedToastText({ mrId: null, reason: 'Saldo berubah' }))
            .toBe('Pembayaran online diterima, tagihan belum lunas otomatis: Saldo berubah. Tandai lunas di kasir.');
        // A reason that already ends with a period gets no second one (Minor 1).
        expect(billAutopayFailedToastText({ mrId: 'DRD1700', reason: 'Saldo pasien tidak cukup untuk melunasi tagihan.' }))
            .toBe('Pembayaran online diterima untuk DRD1700, tagihan belum lunas otomatis: Saldo pasien tidak cukup untuk melunasi tagihan. Tandai lunas di kasir.');
        expect(billAutopayFailedToastText({ mrId: 'DRD1700' }))
            .toBe('Pembayaran online diterima untuk DRD1700, tagihan belum lunas otomatis: Tagihan belum dapat dilunasi otomatis. Tandai lunas di kasir.');
        // A VA paid after the bill was already lunas never says "belum lunas" or "Tandai lunas".
        const already = billAutopayFailedToastText({ kind: 'already_paid', mrId: 'DRD1700', reason: 'Rp255.000 masuk saldo pasien. Tawarkan pencairan saldo.' });
        expect(already).toBe('Pembayaran online untuk DRD1700 diterima setelah tagihan lunas: Rp255.000 masuk saldo pasien. Tawarkan pencairan saldo.');
        expect(already).not.toMatch(/belum lunas|Tandai lunas/);
        expect(billAutopayFailedToastText({ kind: 'already_paid', mrId: null }))
            .toBe('Pembayaran online diterima setelah tagihan lunas: Periksa saldo pasien.');
    });

    test('the auto-pay failure toast is a warning that stays until clicked (Minor 1)', () => {
        const source = read('public', 'scripts', 'shell', 'prepay-paid-toast.js');
        expect(source).toContain('billAutopayFailedToastText(event || {}), { warning: true }');
        expect(source).toContain('if (!warning) setTimeout(() => toast.remove(), 10000);');
        expect(source).toContain("toast.addEventListener('click', () => toast.remove());");
        expect(source).toContain('toast.textContent = text;');
    });
});
