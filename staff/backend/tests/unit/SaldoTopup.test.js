'use strict';

const T = require('../../constants/saldoTopup');
const { orderLabel } = require('../../constants/checkupPrepayProducts');
const { creditFromPaidOrder } = require('../../services/PatientCreditLedger');

const topupOrder = (overrides = {}) => ({
    id: 77, order_ref: 'DPK-77', order_type: 'checkup_prepay', product_code: 'isi_saldo',
    patient_id: 'P0001', amount_idr: 104000, gateway_mode: 'live',
    item_snapshot: '{"kind":"topup","credit_idr":100000}',
    ...overrides
});

describe('top-up constants', () => {
    test('values', () => {
        expect(T.TOPUP_PRODUCT_CODE).toBe('isi_saldo');
        expect(T.TOPUP_CATEGORY).toBe('isi_saldo');
        expect(T.TOPUP_LABEL).toBe('Isi saldo');
        expect(T.TOPUP_MIN_IDR).toBe(50000);
        expect(T.TOPUP_STEP_IDR).toBe(1000);
        expect(T.TOPUP_MAX_BALANCE_IDR).toBe(5000000);
    });
});

describe('isTopupOrder', () => {
    test('needs both the code and kind topup', () => {
        expect(T.isTopupOrder(topupOrder())).toBe(true);
        expect(T.isTopupOrder(topupOrder({ item_snapshot: '{}' }))).toBe(false);
        expect(T.isTopupOrder(topupOrder({ item_snapshot: null }))).toBe(false);
        expect(T.isTopupOrder(topupOrder({ product_code: 'obstetri' }))).toBe(false);
        expect(T.isTopupOrder(null)).toBe(false);
    });
});

describe('topupCredit', () => {
    test('returns credit_idr only when a valid integer within the amount', () => {
        expect(T.topupCredit(topupOrder())).toBe(100000);
        expect(T.topupCredit(topupOrder({ amount_idr: 100000 }))).toBe(100000);
        expect(T.topupCredit(topupOrder({ item_snapshot: '{"kind":"topup","credit_idr":0}' }))).toBeNull();
        expect(T.topupCredit(topupOrder({ item_snapshot: '{"kind":"topup","credit_idr":104001}' }))).toBeNull();
        expect(T.topupCredit(topupOrder({ item_snapshot: '{"kind":"topup","credit_idr":"100000"}' }))).toBeNull();
        expect(T.topupCredit(topupOrder({ item_snapshot: '{"kind":"topup"}' }))).toBeNull();
        expect(T.topupCredit(topupOrder({ item_snapshot: '{"kind":"topup","credit_idr":1000.5}' }))).toBeNull();
    });
});

describe('labels', () => {
    test('saldoCategoryLabel', () => {
        expect(T.saldoCategoryLabel('isi_saldo')).toBe('Isi saldo');
        expect(T.saldoCategoryLabel('obstetri')).toBe('Kehamilan (Obstetri)');
        expect(T.saldoCategoryLabel('lain')).toBe('lain');
    });
    test('orderLabel of a top-up order', () => {
        expect(orderLabel(topupOrder())).toBe('Isi saldo');
    });
});

describe('creditFromPaidOrder for top-ups', () => {
    const executor = () => ({ calls: [], query: jest.fn(async function (sql, params) { this.calls.push({ sql, params }); return [{}]; }) });

    test('a paid top-up credits credit_idr to isi_saldo', async () => {
        const ex = executor();
        const result = await creditFromPaidOrder(ex, topupOrder());
        expect(result).toEqual({ category: 'isi_saldo', product: 'isi_saldo', credit_idr: 100000, gateway_mode: 'live' });
        const params = ex.query.mock.calls[0][1];
        expect(params.slice(0, 6)).toEqual(['P0001', 'isi_saldo', 100000, 'live', 'payment_order', '77']);
    });

    test('a top-up without a valid credit_idr throws', async () => {
        const ex = executor();
        await expect(creditFromPaidOrder(ex, topupOrder({ item_snapshot: '{"kind":"topup","credit_idr":999999}' })))
            .rejects.toThrow('Order isi saldo tanpa nominal saldo yang valid');
        expect(ex.query).not.toHaveBeenCalled();
    });

    test('an isi_saldo order without kind topup throws and inserts nothing', async () => {
        const ex = executor();
        await expect(creditFromPaidOrder(ex, topupOrder({ item_snapshot: '{"category":"obstetri"}' })))
            .rejects.toThrow('Order isi saldo tanpa nominal saldo yang valid');
        expect(ex.query).not.toHaveBeenCalled();
    });

    test('a package order still credits amount_idr to its category', async () => {
        const ex = executor();
        const result = await creditFromPaidOrder(ex, topupOrder({
            product_code: 'obstetri', amount_idr: 150000, item_snapshot: '{"category":"obstetri"}'
        }));
        expect(result).toEqual({ category: 'obstetri', product: 'obstetri', credit_idr: 150000, gateway_mode: 'live' });
    });
});
