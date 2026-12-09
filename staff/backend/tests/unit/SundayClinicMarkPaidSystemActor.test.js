'use strict';

// Klinik Privat bill paid by VA: the mark-paid core is callable without an HTTP request,
// by a system actor, in a mode that requires the live saldo to cover the whole bill.
// The cashier handler keeps answering exactly as before.

const mockDb = { query: jest.fn(), getConnection: jest.fn() };

jest.mock('../../services/sunday-clinic/shared', () => ({
    db: mockDb,
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    normalizeMrId: value => value,
    getBillingSnapshot: jest.fn(async () => ({})),
    writeBillingAudit: jest.fn(async () => {}),
    activityLogger: { logFromRequest: jest.fn(), ACTIONS: { FINALIZE_VISIT: 'finalize_visit' } }
}));
jest.mock('../../services/sunday-clinic/queue', () => ({ updateQueueStatus: jest.fn() }));
jest.mock('../../utils/pdf-generator', () => ({}));
jest.mock('../../services/r2Storage', () => ({}));
jest.mock('../../services/InventoryService', () => ({ deductStockFIFO: jest.fn() }));
jest.mock('../../services/PatientCreditLedger', () => ({
    lockLiveBalances: jest.fn(),
    planUsage: jest.fn(),
    recordUsage: jest.fn(),
    getLiveBalances: jest.fn(async () => []),
    getPendingRefundHold: jest.fn(async () => 0),
    getUsageForBillings: jest.fn(async () => new Map())
}));

const InventoryService = require('../../services/InventoryService');
const Ledger = require('../../services/PatientCreditLedger');
const { writeBillingAudit, activityLogger } = require('../../services/sunday-clinic/shared');
const { markMainBillingPaid, postBillingByMrIdMarkPaid } = require('../../services/sunday-clinic/billing');

const SYSTEM_USER = { id: null, new_id: null, name: 'Sistem (VA BNI)', role: 'system' };
const OBAT_LINE = { item_code: 'OB025199', item_name: 'Ossovit', quantity: 1, obat_id: 103 };
const sqlOf = sql => String(sql).replace(/\s+/g, ' ').trim();
let calls;

function setup({ total = 255000, status = 'confirmed', pendingChanges = 0, lines = [OBAT_LINE] } = {}) {
    calls = [];
    const billing = { id: 55, mr_id: 'DRD1600', patient_id: 'P1', status, total, pending_changes: pendingChanges };
    const lockConnection = {
        beginTransaction: jest.fn().mockResolvedValue(),
        commit: jest.fn(async () => { calls.push('commit'); }),
        rollback: jest.fn().mockResolvedValue(),
        release: jest.fn(),
        query: jest.fn(async sql => {
            const query = sqlOf(sql);
            if (query.startsWith('SELECT GET_LOCK')) return [[{ acquired: 1 }]];
            if (query.startsWith('SELECT patient_cash_chosen_at')) return [[{ patient_cash_chosen_at: new Date('2026-12-10T09:00:00+07:00') }]];
            if (query.includes('FROM sunday_clinic_billings') && query.includes('FOR UPDATE')) return [[billing]];
            if (query.startsWith('SELECT mr_category FROM sunday_clinic_records')) return [[{ mr_category: 'obstetri' }]];
            if (query.startsWith('UPDATE sunday_clinic_billings')) { calls.push('paid-update'); return [{ affectedRows: 1 }]; }
            return [[]];
        })
    };
    mockDb.getConnection.mockResolvedValue(lockConnection);
    mockDb.query.mockImplementation(async (sql, params) => {
        const query = sqlOf(sql);
        if (query.includes('FROM sunday_clinic_billings WHERE mr_id = ?')) return [[billing]];
        if (query.startsWith('SELECT bi.item_code')) return [lines];
        if (query.startsWith('SELECT id, name, stock FROM obat')) return [[{ id: 103, name: 'Ossovit', stock: 500 }]];
        if (query.startsWith('SELECT ABS(COALESCE(SUM(quantity), 0))')) return [[{ deducted_qty: 0 }]];
        if (query.startsWith('UPDATE sunday_clinic_records')) { calls.push(['finalize', params]); return [{ affectedRows: 1 }]; }
        return [[]];
    });
    Ledger.lockLiveBalances.mockImplementation(async () => { calls.push('lock-saldo'); return [{ category: 'obstetri', balance_idr: 255000 }]; });
    Ledger.recordUsage.mockImplementation(async (_connection, { plan }) => {
        calls.push('record-usage');
        return plan.reduce((sum, entry) => sum + entry.amount_idr, 0);
    });
    return lockConnection;
}

function runSystem() {
    return markMainBillingPaid({ mrId: 'DRD1600', user: SYSTEM_USER, body: { payment_method: 'va_bni' }, requireFullSaldo: true });
}

describe('markMainBillingPaid (system actor, full-saldo mode)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        InventoryService.deductStockFIFO.mockResolvedValue({ success: true, totalCost: 0 });
    });

    test('saldo covering the whole bill marks it paid as the system actor', async () => {
        const lockConnection = setup();
        Ledger.planUsage.mockImplementation((_balances, amount) => [{ category: 'obstetri', amount_idr: amount }]);

        const result = await runSystem();

        expect(result.status).toBe(200);
        expect(result.body).toEqual(expect.objectContaining({ success: true, prepay: { deduct_idr: 255000, remaining_due_idr: 0 } }));
        expect(calls).toEqual(expect.arrayContaining(['lock-saldo', 'record-usage', 'paid-update', 'commit']));
        expect(InventoryService.deductStockFIFO).toHaveBeenCalledWith(103, 1, 'sunday_clinic_billing', 55, 'Sistem (VA BNI)');
        expect(Ledger.recordUsage).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ actor: 'Sistem (VA BNI)' }));
        const paidUpdate = lockConnection.query.mock.calls.find(([sql]) => sqlOf(sql).startsWith('UPDATE sunday_clinic_billings'));
        expect(sqlOf(paidUpdate[0])).toContain('payment_method = ?');
        expect(paidUpdate[1]).toEqual(['online', 'Sistem (VA BNI)', 'Sistem (VA BNI)', 'DRD1600']);
        expect(writeBillingAudit).toHaveBeenCalledWith(expect.anything(),
            expect.objectContaining({ user: expect.objectContaining({ name: 'Sistem (VA BNI)' }) }),
            expect.objectContaining({ action: 'billing_marked_paid' }));
        // finalized_by is nullable: the record is finalized with a null user id.
        expect(calls).toContainEqual(['finalize', [null, 'DRD1600']]);
        // activity_logs.user_id is NOT NULL: no activity row for the system actor.
        expect(activityLogger.logFromRequest).not.toHaveBeenCalled();
        expect(lockConnection.release).toHaveBeenCalled();
    });

    test('the cashier path (no full-saldo requirement) records the main bill as cash', async () => {
        const lockConnection = setup();
        Ledger.lockLiveBalances.mockImplementation(async () => []);
        Ledger.planUsage.mockReturnValue([]);

        const result = await markMainBillingPaid({ mrId: 'DRD1600', user: { id: 7, name: 'Kasir' }, body: {} });

        expect(result.status).toBe(200);
        const paidUpdate = lockConnection.query.mock.calls.find(([sql]) => sqlOf(sql).startsWith('UPDATE sunday_clinic_billings'));
        expect(paidUpdate[1]).toEqual(['cash', 'Kasir', 'Kasir', 'DRD1600']);
    });

    test('a total with cents is paid with the rounded-up VA amount, nothing left due', async () => {
        // The VA charged ceil(total) - usable saldo, so the saldo holds ceil(total). No cashier can
        // collect the cents on this path, so the whole rounded-up amount is spent from saldo.
        setup({ total: '255000.40' });
        Ledger.lockLiveBalances.mockImplementation(async () => { calls.push('lock-saldo'); return [{ category: 'tagihan', balance_idr: 255001 }]; });
        Ledger.planUsage.mockImplementation((_balances, amount) => [{ category: 'tagihan', amount_idr: amount }]);

        const result = await runSystem();

        expect(result.status).toBe(200);
        expect(Ledger.planUsage).toHaveBeenCalledWith(expect.any(Array), 255001, 'obstetri');
        expect(result.body.prepay).toEqual({ deduct_idr: 255001, remaining_due_idr: 0 });
        expect(calls).toEqual(expect.arrayContaining(['record-usage', 'paid-update', 'commit']));
    });

    test('a total with cents is still refused when saldo is below the rounded-up amount', async () => {
        setup({ total: '255000.40' });
        Ledger.planUsage.mockImplementation((_balances, amount) => [{ category: 'obstetri', amount_idr: amount }]);

        const result = await runSystem();

        expect(result.code).toBe('SALDO_SHORT');
        expect(InventoryService.deductStockFIFO).not.toHaveBeenCalled();
        expect(Ledger.recordUsage).not.toHaveBeenCalled();
    });

    test('saldo below the total is refused before any stock movement', async () => {
        const lockConnection = setup({ total: 365000 });
        Ledger.planUsage.mockImplementation((_balances, amount) => [{ category: 'obstetri', amount_idr: amount }]);

        const result = await runSystem();

        expect(result).toEqual({
            status: 409,
            code: 'SALDO_SHORT',
            body: { success: false, message: 'Saldo pasien tidak cukup untuk melunasi tagihan.' }
        });
        expect(InventoryService.deductStockFIFO).not.toHaveBeenCalled();
        expect(Ledger.recordUsage).not.toHaveBeenCalled();
        expect(calls).not.toContain('paid-update');
        expect(lockConnection.rollback).toHaveBeenCalled();
        expect(lockConnection.release).toHaveBeenCalled();
    });

    test('a bill waiting for change approval is refused before any stock movement', async () => {
        setup({ pendingChanges: 1 });
        Ledger.planUsage.mockImplementation((_balances, amount) => [{ category: 'obstetri', amount_idr: amount }]);

        const result = await runSystem();

        expect(result).toEqual({
            status: 409,
            code: 'PENDING_CHANGES',
            body: { success: false, message: 'Tagihan sedang menunggu persetujuan perubahan.' }
        });
        expect(InventoryService.deductStockFIFO).not.toHaveBeenCalled();
        expect(calls).not.toContain('paid-update');
    });

    test('pending changes win over short saldo when both apply (Minor 2)', async () => {
        setup({ total: 365000, pendingChanges: 1 });
        Ledger.planUsage.mockImplementation((_balances, amount) => [{ category: 'obstetri', amount_idr: amount }]);

        const result = await runSystem();

        expect(result).toEqual({
            status: 409,
            code: 'PENDING_CHANGES',
            body: { success: false, message: 'Tagihan sedang menunggu persetujuan perubahan.' }
        });
        expect(InventoryService.deductStockFIFO).not.toHaveBeenCalled();
        expect(calls).not.toContain('paid-update');
    });

    test('an already paid bill returns ALREADY_PAID', async () => {
        setup({ status: 'paid' });

        const result = await runSystem();

        expect(result).toEqual({
            status: 400,
            code: 'ALREADY_PAID',
            body: { success: false, message: 'Billing sudah dibayar' }
        });
        expect(InventoryService.deductStockFIFO).not.toHaveBeenCalled();
    });

    test('the cashier handler still answers 409 when the expected saldo does not match', async () => {
        setup();
        Ledger.planUsage.mockReturnValue([{ category: 'obstetri', amount_idr: 255000 }]);
        const res = {
            statusCode: 200,
            status(code) { this.statusCode = code; return this; },
            json: jest.fn()
        };
        const next = jest.fn();

        await postBillingByMrIdMarkPaid({ params: { mrId: 'DRD1600' }, body: { expected_prepay_idr: 200000 }, user: { name: 'Kasir' } }, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.statusCode).toBe(409);
        expect(res.json).toHaveBeenCalledWith({ success: false, message: 'Saldo pasien berubah. Muat ulang tagihan.' });
        expect(InventoryService.deductStockFIFO).not.toHaveBeenCalled();
    });
});

describe('cashier mark-paid needs a recorded payment choice (spec 2026-12-10)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        InventoryService.deductStockFIFO.mockResolvedValue({ success: true, totalCost: 0 });
    });

    function withoutChoice(lockConnection) {
        const original = lockConnection.query.getMockImplementation();
        lockConnection.query.mockImplementation(async (sql, params) => (sqlOf(sql).startsWith('SELECT patient_cash_chosen_at')
            ? [[{ patient_cash_chosen_at: null }]]
            : original(sql, params)));
    }

    test('no choice: 409 CHOICE_REQUIRED before any saldo lock, stock or paid update', async () => {
        const lockConnection = setup();
        withoutChoice(lockConnection);
        const result = await markMainBillingPaid({ mrId: 'DRD1600', user: { id: 7, name: 'Kasir' }, body: {} });
        expect(result.status).toBe(409);
        expect(result.code).toBe('CHOICE_REQUIRED');
        expect(result.body.message).toBe('Pasien belum memilih cara bayar. Pakai "Pasien mengganti pembayaran" bila pasien membayar di kasir.');
        expect(calls).not.toContain('lock-saldo');
        expect(calls).not.toContain('paid-update');
        expect(InventoryService.deductStockFIFO).not.toHaveBeenCalled();
    });

    test('the system path (VA/QRIS/saldo auto-lunas) never needs a cash choice', async () => {
        const lockConnection = setup();
        withoutChoice(lockConnection);
        Ledger.planUsage.mockImplementation((_balances, amount) => [{ category: 'obstetri', amount_idr: amount }]);
        const result = await runSystem();
        expect(result.status).toBe(200);
        expect(lockConnection.query.mock.calls.some(([sql]) => sqlOf(sql).startsWith('SELECT patient_cash_chosen_at'))).toBe(false);
    });
});

describe('patient saldo payment from the portal', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        InventoryService.deductStockFIFO.mockResolvedValue({ success: true, totalCost: 0 });
    });

    test('the system path with payment_method saldo records the main bill as saldo, not online', async () => {
        const lockConnection = setup();
        Ledger.planUsage.mockImplementation((_balances, amount) => [{ category: 'obstetri', amount_idr: amount }]);
        const result = await markMainBillingPaid({
            mrId: 'DRD1600',
            user: { id: null, new_id: null, name: 'Sistem (Saldo)', role: 'system' },
            body: { payment_method: 'saldo', notes: 'Dibayar pasien dengan saldo dari portal' },
            requireFullSaldo: true
        });
        expect(result.status).toBe(200);
        const paidUpdate = lockConnection.query.mock.calls.find(([sql]) => sqlOf(sql).startsWith('UPDATE sunday_clinic_billings'));
        expect(paidUpdate[1]).toEqual(['saldo', 'Sistem (Saldo)', 'Sistem (Saldo)', 'DRD1600']);
    });
});
