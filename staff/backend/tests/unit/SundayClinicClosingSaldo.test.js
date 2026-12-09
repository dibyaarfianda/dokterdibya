'use strict';

// Tahap 2: a bill stays counted in full on its visit date; closing adds how much of it was
// paid from prepay saldo and how much of the day's returns went back to saldo, so the cashier
// knows the cash/transfer that really moved. Days without saldo keep their fingerprint.

const {
    buildClosingPreview,
    loadFinancialSources,
    insertClosingEntries
} = require('../../services/SundayClinicClosingService');

const DATE = '2026-11-22';
const record = { mr_id: 'DRD9001', patient_id: 'P1', patient_name: 'Pasien Uji', billing_id: 55 };
const paidMain = {
    id: 55, mr_id: 'DRD9001', patient_id: 'P1', patient_name: 'Pasien Uji', total: '365000',
    status: 'paid', paid_at: `${DATE} 10:00:00`, paid_by: 'Kasir', payment_method: null
};
const mainItems = [
    { id: 1, billing_id: 55, item_type: 'tindakan', item_code: 'T40', item_name: 'Konsultasi', quantity: 1, price: 150000, total: 150000 },
    { id: 2, billing_id: 55, item_type: 'tindakan', item_code: 'T09', item_name: 'USG 4D', quantity: 1, price: 190000, total: 190000 },
    { id: 3, billing_id: 55, item_type: 'admin', item_code: 'S01', item_name: 'Biaya Admin', quantity: 1, price: 25000, total: 25000 }
];
const saldoReturn = {
    id: 7, billing_id: 55, mr_id: 'DRD9001', patient_id: 'P1', patient_name: 'Pasien Uji', amount: '20000', saldo_amount: '20000',
    kind: 'money', item_name: null, quantity: 0, payment_method: 'saldo', actor_name: 'Kasir',
    created_at: `${DATE} 11:00:00`, accounting_date: DATE
};
const base = { clinicDate: DATE, records: [record], mainBillings: [paidMain], mainItems };

test('a day without saldo keeps its fingerprint and summary keys', () => {
    const before = buildClosingPreview(base);
    const after = buildClosingPreview({ ...base, saldoUsage: new Map() });
    expect(after.fingerprint).toBe(before.fingerprint);
    expect(after.summary).toEqual(before.summary);
    expect(after.summary).not.toHaveProperty('saldo_paid_total');
    expect(after.transactions[0]).not.toHaveProperty('saldo_amount');
});

test('a bill paid partly from saldo: cash expected is the total minus the saldo part', () => {
    const preview = buildClosingPreview({ ...base, saldoUsage: new Map([['55', 255000]]) });
    expect(preview.can_close).toBe(true);
    expect(preview.summary).toMatchObject({ grand_total: 365000, saldo_paid_total: 255000, cash_expected_total: 110000 });
    expect(preview.summary).not.toHaveProperty('saldo_returned_total');
    expect(preview.transactions[0]).toMatchObject({ source_type: 'main', total: 365000, saldo_amount: 255000 });
    expect(preview.fingerprint).not.toBe(buildClosingPreview(base).fingerprint);
});

test('a return to saldo on the same day keeps the cash expected at zero', () => {
    const preview = buildClosingPreview({ ...base, saldoUsage: new Map([['55', 365000]]), returns: [saldoReturn] });
    expect(preview.summary).toMatchObject({
        grand_total: 345000, saldo_paid_total: 365000, saldo_returned_total: 20000, cash_expected_total: 0
    });
    expect(preview.transactions.find(entry => entry.source_type === 'return')).toMatchObject({ total: -20000, saldo_amount: 20000 });
});

test('a return to saldo on a later day leaves no cash to hand over that day', () => {
    const preview = buildClosingPreview({ clinicDate: DATE, returns: [saldoReturn] });
    expect(preview.summary).toMatchObject({ grand_total: -20000, saldo_returned_total: 20000, cash_expected_total: 0 });
    expect(preview.summary).not.toHaveProperty('saldo_paid_total');
});

test('loading sources reads live saldo usage, locked when closing', async () => {
    const statements = [];
    const client = {
        query: jest.fn(async (sql, params) => {
            statements.push(String(sql).replace(/\s+/g, ' '));
            if (/FROM sunday_clinic_billings b JOIN/.test(String(sql).replace(/\s+/g, ' '))) return [[paidMain]];
            if (/FROM patient_credit_ledger/.test(sql)) {
                expect(params).toEqual(['55:%']);
                return [[{ id: 1, source_id: '55:obstetri', category: 'obstetri', amount_idr: -255000 }]];
            }
            return [[]];
        })
    };
    const sources = await loadFinancialSources(client, DATE, { forUpdate: true });
    expect(sources.saldoUsage).toEqual(new Map([['55', 255000]]));
    const usageSql = statements.find(sql => sql.includes('FROM patient_credit_ledger'));
    expect(usageSql).toMatch(/FOR UPDATE/);
    expect(usageSql).toMatch(/gateway_mode = 'live'/);
});

test('the closing screen shows the saldo lines only when the summary has them', () => {
    const source = require('fs').readFileSync(require('path').join(__dirname, '../../../public/scripts/sunday-clinic/components/shared/closing.js'), 'utf8');
    expect(source).toContain("'saldo_paid_total' in summary || 'online_paid_total' in summary || 'saldo_returned_total' in summary");
    expect(source).toContain('Dibayar dari saldo di muka');
    expect(source).toContain('Retur ke saldo');
    expect(source).toContain('Perkiraan tunai/transfer');
    expect(source).toContain('formatCurrency(summary.cash_expected_total)');
    // Each transaction row says how much of it was saldo, and a full saldo retur reads as such.
    expect(source).toContain("transaction.payment_method === 'saldo' ? 'Kembali ke saldo'");
    expect(source).toContain('formatCurrency(Number(transaction.saldo_amount) - (Number(transaction.online_amount) || 0))');
    // Online (VA/QRIS) money has its own summary line and its own method in the row.
    expect(source).toContain("'online_paid_total' in summary");
    expect(source).toContain('Dibayar online (VA/QRIS)');
    expect(source).toContain("`Online (${transaction.online_method || 'VA/QRIS'})`");
});

test('closed entries keep the saldo part in their snapshot', async () => {
    const connection = { query: jest.fn(async () => [{ insertId: 1 }]) };
    const preview = buildClosingPreview({ ...base, saldoUsage: new Map([['55', 255000]]) });
    await insertClosingEntries(connection, 9, preview.transactions);
    const snapshot = JSON.parse(connection.query.mock.calls[0][1][13]);
    expect(snapshot.saldo_amount).toBe(255000);
});

describe('saldo used by additional bills', () => {
    const paidAdditional = {
        id: 9, parent_billing_id: 55, mr_id: 'DRD9001', patient_id: 'P1', patient_name: 'Pasien Uji', total: '120000',
        status: 'paid', paid_at: `${DATE} 12:00:00`, paid_by: 'Kasir', payment_method: 'saldo'
    };
    const additionalItems = [
        { id: 1, additional_billing_id: 9, item_type: 'tindakan', item_code: 'T10', item_name: 'Tindakan', quantity: 1, price: 120000, total: 120000 }
    ];
    const withAdditional = { ...base, additionalBillings: [paidAdditional], additionalItems };

    test('counts the saldo part of a paid additional bill and subtracts it from expected cash', () => {
        const preview = buildClosingPreview({ ...withAdditional, additionalSaldoUsage: new Map([['9', 120000]]) });
        expect(preview.summary).toMatchObject({ grand_total: 485000, saldo_paid_total: 120000, cash_expected_total: 365000 });
        const source = preview.transactions.find(entry => entry.source_type === 'additional');
        expect(source.saldo_amount).toBe(120000);
    });

    test('sums main and additional saldo together', () => {
        const preview = buildClosingPreview({
            ...withAdditional,
            saldoUsage: new Map([['55', 255000]]),
            additionalSaldoUsage: new Map([['9', 120000]])
        });
        expect(preview.summary).toMatchObject({ saldo_paid_total: 375000, cash_expected_total: 110000 });
    });

    test('an additional bill with cents paid from saldo (usage = ceil) never makes expected cash negative (M4)', () => {
        const fractional = { ...paidAdditional, total: '60000.40' };
        const items = [{ ...additionalItems[0], price: '60000.40', total: '60000.40' }];
        const preview = buildClosingPreview({
            clinicDate: DATE, records: [record], additionalBillings: [fractional], additionalItems: items,
            additionalSaldoUsage: new Map([['9', 60001]])
        });
        expect(preview.summary.cash_expected_total).toBeGreaterThanOrEqual(0);
        expect(preview.summary).toMatchObject({ additional_total: 60000.4, saldo_paid_total: 60000.4, cash_expected_total: 0 });
        expect(preview.transactions.find(entry => entry.source_type === 'additional').saldo_amount).toBe(60000.4);

        // Main bill with cents: saldo pays floor(total), the cents stay cash, and nothing is capped.
        const mainCents = buildClosingPreview({
            clinicDate: DATE, records: [record],
            mainBillings: [{ ...paidMain, total: '365000.40' }],
            mainItems: [...mainItems.slice(0, 2), { ...mainItems[2], price: 25000.4, total: 25000.4 }],
            saldoUsage: new Map([['55', 365000]])
        });
        expect(mainCents.summary).toMatchObject({ saldo_paid_total: 365000, cash_expected_total: 0.4 });

        // Main bill with cents auto-paid by VA: saldo pays ceil(total); closing counts at most the total.
        const mainByVa = buildClosingPreview({
            clinicDate: DATE, records: [record],
            mainBillings: [{ ...paidMain, total: '365000.40' }],
            mainItems: [...mainItems.slice(0, 2), { ...mainItems[2], price: 25000.4, total: 25000.4 }],
            saldoUsage: new Map([['55', 365001]])
        });
        expect(mainByVa.summary).toMatchObject({ saldo_paid_total: 365000.4, cash_expected_total: 0 });
    });

    test('without additional usage there is no saldo key and the fingerprint is unchanged', () => {
        const before = buildClosingPreview(withAdditional);
        const after = buildClosingPreview({ ...withAdditional, additionalSaldoUsage: new Map() });
        expect(after.fingerprint).toBe(before.fingerprint);
        expect(after.summary).not.toHaveProperty('saldo_paid_total');
        expect(after.transactions.find(entry => entry.source_type === 'additional')).not.toHaveProperty('saldo_amount');
    });

    test('loading sources reads additional usage with the same lock option and tolerates a missing table', async () => {
        const statements = [];
        const client = {
            query: jest.fn(async (sql, params) => {
                const text = String(sql).replace(/\s+/g, ' ');
                statements.push(text);
                if (/FROM sunday_clinic_additional_billings ab/.test(text)) return [[paidAdditional]];
                if (/FROM patient_credit_ledger/.test(text)) {
                    expect(params).toEqual(['9:%']);
                    return [[{ id: 1, source_id: '9:obstetri', category: 'obstetri', amount_idr: -120000 }]];
                }
                return [[]];
            })
        };
        const sources = await loadFinancialSources(client, DATE, { forUpdate: true });
        expect(sources.additionalSaldoUsage).toEqual(new Map([['9', 120000]]));
        expect(statements.find(sql => sql.includes('FROM patient_credit_ledger'))).toMatch(/FOR UPDATE/);

        const missing = {
            query: jest.fn(async (sql) => {
                const text = String(sql).replace(/\s+/g, ' ');
                if (/FROM sunday_clinic_additional_billings ab/.test(text)) return [[paidAdditional]];
                if (/FROM patient_credit_ledger/.test(text)) throw Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
                return [[]];
            })
        };
        const none = await loadFinancialSources(missing, DATE);
        expect(none.additionalSaldoUsage).toEqual(new Map());
    });
});

test('closing rows label a saldo-paid bill as Saldo pasien and only a return as Kembali ke saldo', () => {
    const source = require('fs').readFileSync(require('path').join(__dirname, '../../../public/scripts/sunday-clinic/components/shared/closing.js'), 'utf8');
    expect(source).toContain("transaction.source_type !== 'return' && transaction.payment_method === 'saldo' ? 'Saldo pasien'");
    expect(source).toContain("transaction.payment_method === 'saldo' ? 'Kembali ke saldo'");
    expect(source).toContain("(transaction.payment_method !== 'saldo' || transaction.source_type !== 'return')");
});

describe('online (VA/QRIS) bill payments are counted apart from saldo di muka', () => {
    const qrisOrder = (amount, paidAt) => ({
        id: 14, product_code: 'tagihan_klinik', payment_method: 'qris', amount_idr: amount, paid_at: paidAt,
        item_snapshot: JSON.stringify({ kind: 'clinic_bill', mr_id: 'DRD9001' })
    });
    const autoPaid = { ...paidMain, payment_method: 'online', paid_at: `${DATE} 10:00:01` };

    test('a bill paid fully by QRIS: online line, no saldo line, no cash expected', () => {
        const preview = buildClosingPreview({
            ...base, mainBillings: [autoPaid], saldoUsage: new Map([['55', 365000]]),
            paidBillOrders: [qrisOrder(365000, `${DATE} 10:00:00`)]
        });
        expect(preview.summary).toMatchObject({ grand_total: 365000, online_paid_total: 365000, cash_expected_total: 0 });
        expect(preview.summary).not.toHaveProperty('saldo_paid_total');
        expect(preview.transactions[0]).toMatchObject({ saldo_amount: 365000, online_amount: 365000, online_method: 'QRIS' });
    });

    test('saldo the patient already had plus a VA: each on its own line', () => {
        const order = { ...qrisOrder(115000, `${DATE} 10:00:00`), payment_method: 'va_maybank' };
        const preview = buildClosingPreview({
            ...base, mainBillings: [autoPaid], saldoUsage: new Map([['55', 365000]]), paidBillOrders: [order]
        });
        expect(preview.summary).toMatchObject({ saldo_paid_total: 250000, online_paid_total: 115000, cash_expected_total: 0 });
        expect(preview.transactions[0].online_method).toBe('VA Maybank');
    });

    test('VA money that arrived after the bill was paid at the cashier is not the bill payment', () => {
        const preview = buildClosingPreview({
            ...base, saldoUsage: new Map([['55', 255000]]), paidBillOrders: [qrisOrder(30000, `${DATE} 12:00:00`)]
        });
        expect(preview.summary).toMatchObject({ saldo_paid_total: 255000, cash_expected_total: 110000 });
        expect(preview.summary).not.toHaveProperty('online_paid_total');
        expect(preview.fingerprint).toBe(buildClosingPreview({ ...base, saldoUsage: new Map([['55', 255000]]) }).fingerprint);
    });

    test('closed entries keep the online part in their snapshot', async () => {
        const connection = { query: jest.fn(async () => [{ insertId: 1 }]) };
        const preview = buildClosingPreview({
            ...base, mainBillings: [autoPaid], saldoUsage: new Map([['55', 365000]]),
            paidBillOrders: [qrisOrder(365000, `${DATE} 10:00:00`)]
        });
        await insertClosingEntries(connection, 9, preview.transactions);
        const snapshot = JSON.parse(connection.query.mock.calls[0][1][13]);
        expect(snapshot).toMatchObject({ saldo_amount: 365000, online_amount: 365000, online_method: 'QRIS' });
    });

    test('loading sources reads paid bill orders of the day', async () => {
        const client = {
            query: jest.fn(async (sql, params) => {
                const text = String(sql).replace(/\s+/g, ' ');
                if (/FROM sunday_clinic_billings b JOIN/.test(text)) return [[paidMain]];
                if (/FROM patient_credit_ledger/.test(text)) return [[{ id: 1, source_id: '55:tagihan', category: 'tagihan', amount_idr: -30000 }]];
                if (/FROM payment_orders/.test(text)) {
                    expect(params).toEqual(['tagihan_klinik', ['DRD9001']]);
                    expect(text).toMatch(/status = 'paid'/);
                    return [[qrisOrder(30000, `${DATE} 10:00:00`)]];
                }
                return [[]];
            })
        };
        const sources = await loadFinancialSources(client, DATE);
        expect(sources.paidBillOrders).toHaveLength(1);
    });
});
