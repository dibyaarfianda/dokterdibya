'use strict';

const B = require('../../constants/clinicBillPay');
const { saldoCategoryLabel } = require('../../constants/saldoTopup');
const { orderLabel } = require('../../constants/checkupPrepayProducts');
const { CONSULTATION_CATEGORIES } = require('../../constants/consultationCategories');
const { creditFromPaidOrder } = require('../../services/PatientCreditLedger');
const { savePackage } = require('../../services/PrepayPackageRepository');

const billOrder = (overrides = {}) => ({
    id: 88, order_ref: 'DPK-88', order_type: 'checkup_prepay', product_code: 'tagihan_klinik',
    patient_id: 'P0001', amount_idr: 100000, gateway_mode: 'live',
    item_snapshot: '{"kind":"clinic_bill","mr_id":"DRD1700","credit_idr":100000}',
    ...overrides
});

describe('clinic bill constants', () => {
    test('values', () => {
        expect(B.BILL_PRODUCT_CODE).toBe('tagihan_klinik');
        expect(B.BILL_CATEGORY).toBe('tagihan');
        expect(B.BILL_LABEL).toBe('Bayar tagihan');
        expect(B.BILL_EXPIRY_MINUTES).toBe(180);
        expect(B.BILL_MIN_IDR).toBe(10000);
    });
    test('tagihan is not a consultation category', () => {
        expect(CONSULTATION_CATEGORIES.tagihan).toBeUndefined();
    });
});

describe('isClinicBillOrder / clinicBillCredit / clinicBillMrId', () => {
    test('valid snapshot', () => {
        expect(B.isClinicBillOrder(billOrder())).toBe(true);
        expect(B.clinicBillCredit(billOrder())).toBe(100000);
        expect(B.clinicBillMrId(billOrder())).toBe('DRD1700');
    });
    test('wrong kind or code is not a bill order', () => {
        expect(B.isClinicBillOrder(billOrder({ item_snapshot: '{"kind":"topup","credit_idr":1}' }))).toBe(false);
        expect(B.isClinicBillOrder(billOrder({ item_snapshot: null }))).toBe(false);
        expect(B.isClinicBillOrder(billOrder({ product_code: 'isi_saldo' }))).toBe(false);
        expect(B.isClinicBillOrder(null)).toBe(false);
    });
    test('credit must be an integer in (0, amount]', () => {
        expect(B.clinicBillCredit(billOrder({ item_snapshot: '{"kind":"clinic_bill","credit_idr":0}' }))).toBeNull();
        expect(B.clinicBillCredit(billOrder({ item_snapshot: '{"kind":"clinic_bill","credit_idr":100001}' }))).toBeNull();
        expect(B.clinicBillCredit(billOrder({ item_snapshot: '{"kind":"clinic_bill","credit_idr":"5"}' }))).toBeNull();
        expect(B.clinicBillCredit(billOrder({ item_snapshot: '{"kind":"clinic_bill","credit_idr":99999.5}' }))).toBeNull();
        expect(B.clinicBillCredit(billOrder({ item_snapshot: '{"kind":"clinic_bill"}' }))).toBeNull();
        expect(B.clinicBillCredit(billOrder({ item_snapshot: '{"kind":"clinic_bill","credit_idr":90000}' }))).toBe(90000);
    });
    test('mr id missing gives null', () => {
        expect(B.clinicBillMrId(billOrder({ item_snapshot: '{"kind":"clinic_bill","credit_idr":1}' }))).toBeNull();
        expect(B.clinicBillMrId(billOrder({ item_snapshot: null }))).toBeNull();
    });
});

describe('labels', () => {
    test('saldoCategoryLabel and orderLabel', () => {
        expect(saldoCategoryLabel('tagihan')).toBe('Bayar tagihan');
        expect(orderLabel(billOrder())).toBe('Bayar tagihan DRD1700');
    });
});

describe('creditFromPaidOrder for bills', () => {
    const executor = () => ({ query: jest.fn(async () => [{}]) });

    test('credits the bill amount to tagihan', async () => {
        const ex = executor();
        const result = await creditFromPaidOrder(ex, billOrder());
        expect(result).toEqual({ category: 'tagihan', product: 'tagihan_klinik', credit_idr: 100000, gateway_mode: 'live', mr_id: 'DRD1700' });
        const [sql, params] = ex.query.mock.calls[0];
        expect(sql).toMatch(/'prepay'/);
        expect(params).toEqual(['P0001', 'tagihan', 100000, 'live', 'payment_order', '88', 'Bayar tagihan DRD1700 DPK-88']);
    });
    test('an invalid bill snapshot throws and inserts nothing', async () => {
        const ex = executor();
        await expect(creditFromPaidOrder(ex, billOrder({ item_snapshot: '{"category":"obstetri"}' })))
            .rejects.toThrow('Order bayar tagihan tanpa nominal yang valid');
        await expect(creditFromPaidOrder(ex, billOrder({ item_snapshot: '{"kind":"clinic_bill","credit_idr":999999}' })))
            .rejects.toThrow('Order bayar tagihan tanpa nominal yang valid');
        expect(ex.query).not.toHaveBeenCalled();
    });
});

describe('reserved package code', () => {
    test('savePackage refuses tagihan_klinik', async () => {
        const connection = { query: jest.fn() };
        await expect(savePackage(connection, { name: 'X', category: 'obstetri', code: 'tagihan_klinik', items: [] }, null))
            .rejects.toMatchObject({ code: 'RESERVED_CODE' });
        expect(connection.query).not.toHaveBeenCalled();
    });
});

describe('clinicBillAdditionalId / isSameClinicBill', () => {
    const additional = (id) => billOrder({
        item_snapshot: JSON.stringify({ kind: 'clinic_bill', mr_id: 'DRD1700', credit_idr: 100000, additional_billing_id: id })
    });
    test('clinicBillAdditionalId accepts only positive integers', () => {
        expect(B.clinicBillAdditionalId(additional(7))).toBe(7);
        expect(B.clinicBillAdditionalId(billOrder())).toBeNull();
        expect(B.clinicBillAdditionalId(additional(0))).toBeNull();
        expect(B.clinicBillAdditionalId(additional('7'))).toBeNull();
        expect(B.clinicBillAdditionalId(additional(-1))).toBeNull();
        expect(B.clinicBillAdditionalId(null)).toBeNull();
    });
    test('isSameClinicBill separates main and additional bills', () => {
        expect(B.isSameClinicBill(billOrder(), 'DRD1700', null)).toBe(true);
        expect(B.isSameClinicBill(billOrder(), 'DRD1700', undefined)).toBe(true);
        expect(B.isSameClinicBill(billOrder(), 'DRD1700', 0)).toBe(true);
        expect(B.isSameClinicBill(billOrder(), 'DRD1700', 7)).toBe(false);
        expect(B.isSameClinicBill(additional(7), 'DRD1700', null)).toBe(false);
        expect(B.isSameClinicBill(additional(7), 'DRD1700', 7)).toBe(true);
        expect(B.isSameClinicBill(additional(7), 'DRD1701', 7)).toBe(false);
        expect(B.isSameClinicBill(billOrder({ product_code: 'isi_saldo' }), 'DRD1700', null)).toBe(false);
    });
});
