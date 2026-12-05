'use strict';

// Live saldo usage rows for Klinik Privat additional bills (source_type 'sc_additional_billing').
const fs = require('fs');
const path = require('path');
const L = require('../../services/PatientCreditLedger');

function fakeExecutor(responders = []) {
    const calls = [];
    return {
        calls,
        query: jest.fn(async (sql, params) => {
            calls.push({ sql, params });
            const next = responders.shift();
            if (next instanceof Error) throw next;
            return next || [[]];
        })
    };
}

describe('additional bill usage rows', () => {
    test('exports the source type', () => {
        expect(L.SOURCE_ADDITIONAL_BILLING).toBe('sc_additional_billing');
    });

    test('recordAdditionalUsage inserts one negative live row per plan entry', async () => {
        const ex = fakeExecutor();
        const total = await L.recordAdditionalUsage(ex, {
            additionalBillingId: 12, patientId: 'P1', actor: 'system:test',
            plan: [{ category: 'tagihan', amount_idr: 30000 }, { category: 'obstetri', amount_idr: 5000 }]
        });
        expect(total).toBe(35000);
        expect(ex.calls).toHaveLength(2);
        expect(ex.calls[0].sql).toMatch(/INSERT INTO patient_credit_ledger/);
        expect(ex.calls[0].sql).toMatch(/'live'/);
        expect(ex.calls[0].params.slice(0, 6)).toEqual(['P1', 'tagihan', 'usage', -30000, 'sc_additional_billing', '12:tagihan']);
        expect(ex.calls[1].params[3]).toBe(-5000);
        expect(ex.calls[1].params[5]).toBe('12:obstetri');
    });

    test('recordAdditionalUsage returns the saved total on ER_DUP_ENTRY', async () => {
        const dup = Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
        const ex = fakeExecutor([dup, [[{ id: 1, source_id: '12:tagihan', category: 'tagihan', amount_idr: -40000 }]]]);
        const total = await L.recordAdditionalUsage(ex, {
            additionalBillingId: 12, patientId: 'P1', plan: [{ category: 'tagihan', amount_idr: 99000 }]
        });
        expect(total).toBe(40000);
        expect(ex.calls[1].sql).toMatch(/SELECT/);
        expect(ex.calls[1].params).toEqual(['12:%']);
    });

    test('recordAdditionalUsage rethrows other errors', async () => {
        const ex = fakeExecutor([new Error('boom')]);
        await expect(L.recordAdditionalUsage(ex, {
            additionalBillingId: 12, patientId: 'P1', plan: [{ category: 'tagihan', amount_idr: 1000 }]
        })).rejects.toThrow('boom');
    });

    test('getUsageForAdditionalBillings groups rows by id and sums positive used_idr', async () => {
        const ex = fakeExecutor([[[
            { id: 1, source_id: '12:tagihan', category: 'tagihan', amount_idr: -30000 },
            { id: 2, source_id: '12:obstetri', category: 'obstetri', amount_idr: -5000 },
            { id: 3, source_id: '13:tagihan', category: 'tagihan', amount_idr: -7000 }
        ]]]);
        const usage = await L.getUsageForAdditionalBillings(ex, [12, 13]);
        expect(usage.get('12').used_idr).toBe(35000);
        expect(usage.get('12').rows).toEqual([
            { id: 1, category: 'tagihan', amount_idr: 30000 },
            { id: 2, category: 'obstetri', amount_idr: 5000 }
        ]);
        expect(usage.get('13').used_idr).toBe(7000);
    });

    test('getUsageForAdditionalBillings uses a source_id prefix, live usage only, FOR UPDATE only on request', async () => {
        const plain = fakeExecutor();
        await L.getUsageForAdditionalBillings(plain, [12]);
        expect(plain.calls[0].params).toEqual(['12:%']);
        expect(plain.calls[0].sql).toMatch(/source_id LIKE \?/);
        expect(plain.calls[0].sql).toMatch(/source_type = 'sc_additional_billing'/);
        expect(plain.calls[0].sql).toMatch(/gateway_mode = 'live'/);
        expect(plain.calls[0].sql).not.toMatch(/FOR UPDATE/);

        const locked = fakeExecutor();
        await L.getUsageForAdditionalBillings(locked, [12, 14], { forUpdate: true });
        expect(locked.calls[0].sql).toMatch(/FOR UPDATE/);
        expect(locked.calls[0].params).toEqual(['12:%', '14:%']);
    });

    test('getUsageForAdditionalBillings ignores non-numeric ids and skips the query when empty', async () => {
        const ex = fakeExecutor();
        const usage = await L.getUsageForAdditionalBillings(ex, ['abc', null]);
        expect(usage.size).toBe(0);
        expect(ex.calls).toHaveLength(0);
    });

    test('main bill helpers still use the main bill source type', async () => {
        const ex = fakeExecutor();
        await L.recordUsage(ex, { billingId: 5, patientId: 'P1', plan: [{ category: 'obstetri', amount_idr: 1000 }] });
        expect(ex.calls[0].params[4]).toBe('sunday_clinic_billing');
        const ex2 = fakeExecutor();
        await L.getUsageForBillings(ex2, [5]);
        expect(ex2.calls[0].sql).toMatch(/source_type = 'sunday_clinic_billing'/);
    });
});

describe('migration 20261205_additional_billing_saldo.sql', () => {
    test('adds saldo to the additional bill payment_method enum', () => {
        const sql = fs.readFileSync(path.join(__dirname, '../../migrations/20261205_additional_billing_saldo.sql'), 'utf8');
        expect(sql).toMatch(/ALTER TABLE sunday_clinic_additional_billings\s+MODIFY payment_method ENUM\('cash','debit','transfer','saldo'\) NULL/);
    });
});

describe('assertNoPrepaySaldoEvidence with additional bills', () => {
    test('refuses a record whose additional bill was paid with saldo', async () => {
        const ex = fakeExecutor([[[]], [[{ id: 9 }]]]);
        await expect(L.assertNoPrepaySaldoEvidence(ex, { mrId: 'DRD1' }))
            .rejects.toMatchObject({ statusCode: 409, message: 'Tagihan ini dibayar dengan saldo di muka; tidak dapat dihapus.' });
        expect(ex.calls).toHaveLength(2);
        expect(ex.calls[1].sql).toMatch(/JOIN sunday_clinic_additional_billings/);
        expect(ex.calls[1].sql).toMatch(/source_type = 'sc_additional_billing'/);
        expect(ex.calls[1].sql).toMatch(/gateway_mode = 'live'/);
        expect(ex.calls[1].params).toEqual(['DRD1']);
    });

    test('allows a record with no saldo usage on its main or additional bills', async () => {
        const ex = fakeExecutor([[[]], [[]]]);
        await expect(L.assertNoPrepaySaldoEvidence(ex, { mrId: 'DRD1' })).resolves.toBeUndefined();
        expect(ex.calls).toHaveLength(2);
    });
});
