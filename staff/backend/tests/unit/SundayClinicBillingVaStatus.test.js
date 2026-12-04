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

function setup({ orders = [] } = {}) {
    mockDb.query.mockImplementation(async (sql, params) => {
        const text = String(sql);
        if (text.includes('FROM sunday_clinic_billings')) return [[{ id: 5, mr_id: 'DRD1700', status: 'confirmed', total: 255000 }]];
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
        order_ref: 'DPK-00000000-0000-4000-8000-000000000001'
    });
    const orderQuery = mockDb.query.mock.calls.find(([sql]) => String(sql).includes('FROM payment_orders'));
    expect(orderQuery[0]).toContain("product_code = 'tagihan_klinik'");
    expect(orderQuery[0]).toContain("JSON_UNQUOTE(JSON_EXTRACT(item_snapshot, '$.mr_id')) = ?");
    expect(orderQuery[1]).toEqual(['DRD1700']);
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

    test('the bill panel shows the three VA lines with escaped values', () => {
        const start = component.indexOf('const vaOrder');
        expect(start).toBeGreaterThan(-1);
        const block = component.slice(start, component.indexOf('const markPaidLabel', start));
        expect(block).toContain('dibuat ');
        expect(block).toContain(', menunggu pembayaran Rp');
        expect(block).toContain('Dibayar via VA ');
        expect(block).toContain('(lunas otomatis)');
        expect(block).toContain(' dibayar ');
        expect(block).toContain('— masuk saldo, tandai lunas di kasir');
        expect(block).toContain('text-warning');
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
            .toBe('Pembayaran VA diterima untuk DRD1700, tagihan belum lunas otomatis: Saldo berubah. Tandai lunas di kasir.');
        expect(billAutopayFailedToastText({ mrId: null, reason: 'Saldo berubah' }))
            .toBe('Pembayaran VA diterima, tagihan belum lunas otomatis: Saldo berubah. Tandai lunas di kasir.');
    });
});
