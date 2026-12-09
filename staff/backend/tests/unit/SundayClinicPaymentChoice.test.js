'use strict';

// "Pasien mengganti pembayaran": staff record a cash choice on a confirmed bill (spec 2026-12-10).

const mockDb = { query: jest.fn(), getConnection: jest.fn() };
const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

jest.mock('../../services/sunday-clinic/shared', () => ({
    db: mockDb,
    logger: mockLogger,
    normalizeMrId: value => value,
    isPatientUser: user => Boolean(user && user.role === "patient"),
    getActorFromRequest: () => ({ actorName: 'Staff' }),
    getBillingSnapshot: jest.fn(async () => ({})),
    writeBillingAudit: jest.fn(async () => {}),
    realtimeSync: { broadcast: jest.fn() },
    activityLogger: { logFromRequest: jest.fn(async () => {}), ACTIONS: {} },
    parseAdditionalBillingId: value => Number(value),
    getAdditionalBillingRecordForUpdate: jest.fn(),
    loadAdditionalBillingDocument: jest.fn(),
    getAdditionalBillingSnapshot: jest.fn(async () => ({ billing: { id: 12, status: 'confirmed' }, items: [] })),
    writeAdditionalBillingAudit: jest.fn(async () => {}),
    createAdditionalBillingError: (message, statusCode = 400) => Object.assign(new Error(message), { statusCode })
}));
jest.mock('../../services/sunday-clinic/queue', () => ({ updateQueueStatus: jest.fn() }));
jest.mock('../../utils/pdf-generator', () => ({
    generateInvoice: jest.fn(async () => ({ r2Key: 'invoices/10122026/DRD1700inv.pdf', filename: 'DRD1700inv.pdf' }))
}));
jest.mock('../../services/r2Storage', () => ({ getSignedDownloadUrl: jest.fn(async () => 'https://r2.example/signed') }));
jest.mock('../../services/CheckupPrepayCoverage', () => ({ forBilling: jest.fn(async () => null) }));
jest.mock('../../services/InventoryService', () => ({ deductStockFIFO: jest.fn() }));
jest.mock('../../services/PatientCreditLedger', () => ({}));

const mockNotify = jest.fn();
const mockNotifyAdditional = jest.fn();
jest.mock('../../services/ClinicBillAutoPay', () => ({
    getClinicBillAutoPay: () => ({ notifyBillConfirmed: mockNotify, notifyAdditionalBillConfirmed: mockNotifyAdditional })
}));

const shared = require('../../services/sunday-clinic/shared');
const {
    postBillingByMrIdPaymentChoice,
    postBillingByMrIdAdditionalByAdditionalBillingIdPaymentChoice
} = require('../../services/sunday-clinic/billing');

const CHOSEN = new Date('2026-12-10T10:00:00+07:00');
function response() {
    return { statusCode: 200, status(code) { this.statusCode = code; return this; }, json: jest.fn() };
}
function connection(row) {
    return {
        beginTransaction: jest.fn().mockResolvedValue(),
        commit: jest.fn().mockResolvedValue(),
        rollback: jest.fn().mockResolvedValue(),
        release: jest.fn(),
        query: jest.fn(async sql => {
            const text = String(sql);
            if (text.includes('FOR UPDATE')) return [row ? [row] : []];
            if (text.startsWith('SELECT patient_cash_chosen_at')) return [[{ patient_cash_chosen_at: CHOSEN }]];
            return [{ affectedRows: 1 }];
        })
    };
}
const staff = { id: 3, name: 'Kasir A', role: 'admin' };

beforeEach(() => jest.clearAllMocks());

describe('postBillingByMrIdPaymentChoice', () => {
    test('a confirmed bill records cash now and writes a billing audit with the staff', async () => {
        const conn = connection({ id: 5, status: 'confirmed' });
        mockDb.getConnection.mockResolvedValue(conn);
        const res = response();
        await postBillingByMrIdPaymentChoice({ params: { mrId: 'DRD1700' }, body: { choice: 'cash' }, user: staff }, res, jest.fn());
        const update = conn.query.mock.calls.find(([sql]) => /^UPDATE sunday_clinic_billings SET patient_cash_chosen_at = NOW\(\) WHERE id = \? AND status = 'confirmed'/.test(String(sql)));
        expect(update[1]).toEqual([5]);
        expect(shared.writeBillingAudit).toHaveBeenCalledWith(conn, expect.objectContaining({ user: staff }),
            expect.objectContaining({ billingId: 5, mrId: 'DRD1700', action: 'payment_choice_cash' }));
        expect(conn.commit).toHaveBeenCalled();
        expect(res.statusCode).toBe(200);
        expect(res.json).toHaveBeenCalledWith({ success: true, cash_chosen_at: CHOSEN });
    });

    test.each(['paid', 'draft', 'cancelled'])('a %s bill is refused with 409 and nothing is written', async status => {
        const conn = connection({ id: 5, status });
        mockDb.getConnection.mockResolvedValue(conn);
        const res = response();
        await postBillingByMrIdPaymentChoice({ params: { mrId: 'DRD1700' }, body: { choice: 'cash' }, user: staff }, res, jest.fn());
        expect(res.statusCode).toBe(409);
        expect(res.json).toHaveBeenCalledWith({ success: false, message: 'Tagihan tidak menunggu pembayaran.' });
        expect(conn.query.mock.calls.some(([sql]) => /^UPDATE/.test(String(sql)))).toBe(false);
        expect(conn.release).toHaveBeenCalled();
    });

    test('a choice other than cash is 400; a patient is 403', async () => {
        const res = response();
        await postBillingByMrIdPaymentChoice({ params: { mrId: 'DRD1700' }, body: { choice: 'va' }, user: staff }, res, jest.fn());
        expect(res.statusCode).toBe(400);
        const res2 = response();
        await postBillingByMrIdPaymentChoice({ params: { mrId: 'DRD1700' }, body: { choice: 'cash' }, user: { id: 'P1', role: 'patient' } }, res2, jest.fn());
        expect(res2.statusCode).toBe(403);
        expect(mockDb.getConnection).not.toHaveBeenCalled();
    });

    test('an unknown bill is 404', async () => {
        mockDb.getConnection.mockResolvedValue(connection(null));
        const res = response();
        await postBillingByMrIdPaymentChoice({ params: { mrId: 'DRD9999' }, body: { choice: 'cash' }, user: staff }, res, jest.fn());
        expect(res.statusCode).toBe(404);
    });
});

describe('postBillingByMrIdAdditionalByAdditionalBillingIdPaymentChoice', () => {
    test('a confirmed additional bill records cash and an additional audit', async () => {
        const conn = connection({ id: 12, status: 'confirmed', reference_number: 'DRD1700-T01' });
        mockDb.getConnection.mockResolvedValue(conn);
        const res = response();
        await postBillingByMrIdAdditionalByAdditionalBillingIdPaymentChoice(
            { params: { mrId: 'DRD1700', additionalBillingId: '12' }, body: { choice: 'cash' }, user: staff }, res, jest.fn());
        const lock = conn.query.mock.calls.find(([sql]) => String(sql).includes('FOR UPDATE'));
        expect(lock[1]).toEqual([12, 'DRD1700']);
        expect(conn.query.mock.calls.some(([sql]) => /^UPDATE sunday_clinic_additional_billings SET patient_cash_chosen_at = NOW\(\)/.test(String(sql)))).toBe(true);
        expect(shared.writeAdditionalBillingAudit).toHaveBeenCalledWith(conn, expect.anything(),
            expect.objectContaining({ additionalBillingId: 12, action: 'payment_choice_cash' }));
        expect(res.json).toHaveBeenCalledWith({ success: true, cash_chosen_at: CHOSEN });
    });
});
