'use strict';

// Riwayat Kunjungan: readable status and payment labels for the main bill, every additional bill
// and each list row's bill (spec sections 4 and 4a).

const { paymentLabel, statusLabel, createPatientVisitHistory } = require('../../services/PatientVisitHistory');

describe('statusLabel', () => {
    test('paid, confirmed and cancelled in words', () => {
        expect(statusLabel('paid')).toBe('Lunas');
        expect(statusLabel('confirmed')).toBe('Belum dibayar');
        expect(statusLabel('cancelled')).toBe('Dibatalkan');
    });
});

describe('paymentLabel', () => {
    const paid = extra => paymentLabel({ status: 'paid', saldoUsed: 0, ...extra });

    test('an unpaid or cancelled bill has no payment label', () => {
        expect(paymentLabel({ status: 'confirmed', paymentMethod: 'cash' })).toBeNull();
        expect(paymentLabel({ status: 'cancelled', paymentMethod: 'cash' })).toBeNull();
    });

    test('cash is Tunai', () => {
        expect(paid({ paymentMethod: 'cash' })).toBe('Tunai');
    });

    test('online uses the paid order label, VA X becomes Virtual Account X, QRIS stays', () => {
        expect(paid({ paymentMethod: 'online', paidOrderLabel: 'VA BNI', paidByOrder: true })).toBe('Virtual Account BNI');
        expect(paid({ paymentMethod: 'online', paidOrderLabel: 'QRIS', paidByOrder: true })).toBe('QRIS');
        expect(paid({ paymentMethod: 'online', paidOrderLabel: 'Virtual Account BCA', paidByOrder: true })).toBe('Virtual Account BCA');
    });

    test('an old bill with no method that a VA order paid is labelled by the order', () => {
        expect(paid({ paymentMethod: null, paidOrderLabel: 'VA Mandiri', paidByOrder: true })).toBe('Virtual Account Mandiri');
    });

    test('a bill with no method and no order is Dibayar di kasir', () => {
        expect(paid({ paymentMethod: null })).toBe('Dibayar di kasir');
    });

    test('additional bill methods', () => {
        expect(paid({ paymentMethod: 'debit' })).toBe('Kartu debit');
        expect(paid({ paymentMethod: 'transfer' })).toBe('Transfer bank');
        expect(paid({ paymentMethod: 'saldo', saldoUsed: 100000 })).toBe('Saldo');
    });

    test('part saldo shows both amounts when the total is known', () => {
        expect(paid({ paymentMethod: 'cash', saldoUsed: 50000, totalIdr: 205000 })).toBe('Saldo Rp50.000 + Tunai Rp155.000');
        expect(paid({ paymentMethod: null, saldoUsed: 50000, totalIdr: 205000 })).toBe('Saldo Rp50.000 + Dibayar di kasir Rp155.000');
        expect(paid({ paymentMethod: 'debit', saldoUsed: 100000, totalIdr: 150000 })).toBe('Saldo Rp100.000 + Kartu debit Rp50.000');
    });

    test('an online order that covered only part shows saldo and the order, both with amounts', () => {
        expect(paid({ paymentMethod: 'online', saldoUsed: 205000, totalIdr: 205000, paidOrderLabel: 'VA BNI', paidOrderAmount: 155000, paidByOrder: true }))
            .toBe('Saldo Rp50.000 + Virtual Account BNI Rp155.000');
        expect(paid({ paymentMethod: 'online', saldoUsed: 205000, totalIdr: 205000, paidOrderLabel: 'QRIS', paidOrderAmount: 205000, paidByOrder: true }))
            .toBe('QRIS');
    });

    test('online with no order label falls back to Pembayaran online', () => {
        expect(paid({ paymentMethod: 'online', totalIdr: 205000 })).toBe('Pembayaran online');
    });

    test('part saldo without a known total shows only the saldo amount', () => {
        expect(paid({ paymentMethod: 'cash', saldoUsed: 50000 })).toBe('Saldo Rp50.000 + Tunai');
        expect(paid({ paymentMethod: 'debit', saldoUsed: 1250000 })).toBe('Saldo Rp1.250.000 + Kartu debit');
    });

    test('a bill fully covered by saldo is Saldo whatever the column says', () => {
        expect(paymentLabel({ status: 'paid', paymentMethod: 'cash', saldoUsed: 205000, totalIdr: 205000 })).toBe('Saldo');
        expect(paymentLabel({ status: 'paid', paymentMethod: null, saldoUsed: 205000, totalIdr: 200000 })).toBe('Saldo');
    });

    test('a bill paid online by a VA keeps the order label even though the VA credit was spent as saldo', () => {
        expect(paymentLabel({ status: 'paid', paymentMethod: 'online', saldoUsed: 205000, totalIdr: 205000, paidOrderLabel: 'VA BNI', paidByOrder: true }))
            .toBe('Virtual Account BNI');
    });
});

describe('visit history labels', () => {
    const MAIN = { id: 9, mr_id: 'DRD1', total: '205000', status: 'paid', paid_at: new Date('2026-12-10T10:00:00'), portal_shown_at: new Date('2026-12-10T09:00:00'), payment_method: 'cash' };

    function build({ main = MAIN, additional = [], usage = {} } = {}) {
        const db = {
            query: jest.fn(async sql => {
                const query = String(sql).replace(/\s+/g, ' ');
                if (query.includes('FROM sunday_clinic_records') && query.includes('mr_id = ?')) return [[{ mr_id: 'DRD1', visit_location: 'klinik_private' }]];
                if (query.includes('FROM sunday_clinic_records')) return [[{ mr_id: 'DRD1', mr_category: 'obstetri', visit_location: 'klinik_private', status: 'finalized', visit_date: new Date(), finalized_at: null }]];
                if (query.includes('FROM sunday_clinic_additional_billings') && query.includes('SELECT id')) return [additional.map(a => ({ id: a.additional_billing_id, total: a.raw_total }))];
                if (query.includes('FROM sunday_clinic_additional_billings')) return [additional.map(a => ({ mr_id: 'DRD1', status: a.status, portal_shown_at: new Date() }))];
                if (query.includes('FROM sunday_clinic_billing_items')) return [[]];
                if (query.includes('FROM sunday_clinic_billings') && query.includes('portal_shown_at') && query.includes('IN (?)')) return [[main]];
                if (query.includes('FROM sunday_clinic_billings')) return [[main]];
                return [[]];
            })
        };
        const prepay = {
            usableLiveSaldo: jest.fn(async () => 0),
            billAmounts: jest.fn((row) => ({ total: Math.ceil(Number(row.total)), amountDue: 0 })),
            getBillForPatient: jest.fn(async () => ({
                status: main.status, total_idr: 205000, saldo_used_idr: 0, amount_due_idr: 0, paid_at: main.paid_at,
                va_allowed: false, va_reason: null, paid_order: null
            })),
            getAdditionalBillForPatient: jest.fn(async (_p, _m, id) => additional.find(a => a.additional_billing_id === id))
        };
        const ledger = {
            getUsageForBillings: jest.fn(async () => new Map(Object.entries(usage).map(([k, v]) => [k, { used_idr: v }])))
        };
        return { service: createPatientVisitHistory({ db, prepay, ledger, logger: { warn: jest.fn() } }), prepay, ledger };
    }

    test('main bill detail carries status_label and payment_label (cash)', async () => {
        const { service } = build();
        const { main } = await service.getVisitBill('P1', 'DRD1');
        expect(main.status_label).toBe('Lunas');
        expect(main.payment_label).toBe('Tunai');
    });

    test('main bill paid online by a VA shows the bank, and keeps payment_method_label', async () => {
        const { service, prepay } = build({ main: { ...MAIN, payment_method: 'online' }, usage: { 9: 205000 } });
        prepay.getBillForPatient.mockResolvedValue({
            status: 'paid', total_idr: 205000, saldo_used_idr: 0, amount_due_idr: 0, paid_at: MAIN.paid_at, va_allowed: false,
            paid_order: { method_label: 'VA BNI', paid_at: new Date('2026-12-10T09:59:00') }
        });
        const { main } = await service.getVisitBill('P1', 'DRD1');
        expect(main.payment_label).toBe('Virtual Account BNI');
        expect(main.payment_method_label).toBe('VA BNI');
    });

    test('an old paid bill (no method) is Dibayar di kasir', async () => {
        const { service } = build({ main: { ...MAIN, payment_method: null } });
        const { main } = await service.getVisitBill('P1', 'DRD1');
        expect(main.payment_label).toBe('Dibayar di kasir');
    });

    test('an unpaid main bill has status Belum dibayar and no payment label', async () => {
        const { service, prepay } = build({ main: { ...MAIN, status: 'confirmed', payment_method: null, paid_at: null } });
        prepay.getBillForPatient.mockResolvedValue({ status: 'confirmed', total_idr: 205000, saldo_used_idr: 0, amount_due_idr: 205000, paid_at: null, va_allowed: true, paid_order: null });
        const { main } = await service.getVisitBill('P1', 'DRD1');
        expect(main.status_label).toBe('Belum dibayar');
        expect(main.payment_label).toBeNull();
    });

    test('additional bills get status_label and payment_label (debit)', async () => {
        const { service } = build({
            additional: [{ additional_billing_id: 4, status: 'paid', payment_method: 'debit', total_idr: 50000, saldo_used_idr: 0, paid_at: new Date(), paid_order: null }]
        });
        const { additional } = await service.getVisitBill('P1', 'DRD1');
        expect(additional[0].status_label).toBe('Lunas');
        expect(additional[0].payment_label).toBe('Kartu debit');
    });

    test('list rows carry status_label and payment_label on the bill', async () => {
        const { service } = build({ usage: { 9: 50000 } });
        const rows = await service.listVisits('P1');
        expect(rows[0].bill.status_label).toBe('Lunas');
        expect(rows[0].bill.payment_label).toBe('Saldo Rp50.000 + Tunai Rp155.000');
    });

    test('list: when the paid order lookup fails the bill has no payment label instead of a guessed one', async () => {
        const { service, prepay } = build({ main: { ...MAIN, payment_method: 'online' } });
        prepay.getBillForPatient.mockRejectedValue(new Error('db down'));
        const rows = await service.listVisits('P1');
        expect(rows[0].bill.status_label).toBe('Lunas');
        expect(rows[0].bill.payment_label).toBeNull();
    });

    test('cents below Rp1 never show as "+ Tunai Rp1" (list, detail and additional bills)', async () => {
        // Bill 100.000,40: the cashier spent floor(total) = 100.000 from saldo and took the cents in cash.
        const main = { ...MAIN, total: '100000.40' };
        const { service, prepay } = build({
            main,
            usage: { 9: 100000 },
            additional: [{ additional_billing_id: 4, raw_total: '50000.40', status: 'paid', payment_method: 'cash', total_idr: 50001, saldo_used_idr: 50000, paid_at: new Date(), paid_order: null }]
        });
        prepay.getBillForPatient.mockResolvedValue({
            status: 'paid', total_idr: 100001, saldo_used_idr: 0, amount_due_idr: 0, paid_at: main.paid_at, va_allowed: false, paid_order: null
        });
        const rows = await service.listVisits('P1');
        expect(rows[0].bill.payment_label).toBe('Saldo');
        const detail = await service.getVisitBill('P1', 'DRD1');
        expect(detail.main.payment_label).toBe('Saldo');
        expect(detail.additional[0].payment_label).toBe('Saldo');
    });
});

describe('paymentLabel rounding of the rest amount', () => {
    test('the rest is floor(total) - saldo; nothing left means Saldo', () => {
        expect(paymentLabel({ status: 'paid', paymentMethod: 'cash', saldoUsed: 100000, totalIdr: 100000.4 })).toBe('Saldo');
        expect(paymentLabel({ status: 'paid', paymentMethod: null, saldoUsed: 100000, totalIdr: 100000.99 })).toBe('Saldo');
        expect(paymentLabel({ status: 'paid', paymentMethod: 'cash', saldoUsed: 50000, totalIdr: 205000.4 })).toBe('Saldo Rp50.000 + Tunai Rp155.000');
    });
});
