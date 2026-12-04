'use strict';

// Confirm and approve-changes tell the patient in the portal after their commit/update succeeded,
// without waiting for the notification and without changing their responses.

const mockDb = { query: jest.fn(), getConnection: jest.fn() };
const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

jest.mock('../../services/sunday-clinic/shared', () => ({
    db: mockDb,
    logger: mockLogger,
    normalizeMrId: value => value,
    isPatientUser: () => false,
    getActorFromRequest: () => ({ actorName: 'Staff' }),
    getBillingSnapshot: jest.fn(async () => ({})),
    writeBillingAudit: jest.fn(async () => {}),
    realtimeSync: { broadcast: jest.fn() },
    activityLogger: { logFromRequest: jest.fn(async () => {}), ACTIONS: {} }
}));
jest.mock('../../services/sunday-clinic/queue', () => ({ updateQueueStatus: jest.fn() }));
jest.mock('../../utils/pdf-generator', () => ({}));
jest.mock('../../services/r2Storage', () => ({}));
jest.mock('../../services/InventoryService', () => ({ deductStockFIFO: jest.fn() }));
jest.mock('../../services/PatientCreditLedger', () => ({}));

const mockNotify = jest.fn();
jest.mock('../../services/ClinicBillAutoPay', () => ({
    getClinicBillAutoPay: () => ({ notifyBillConfirmed: mockNotify })
}));

const { postBillingByMrIdConfirm, postBillingByMrIdApproveChanges } = require('../../services/sunday-clinic/billing');

function response() {
    return {
        statusCode: 200,
        status(code) { this.statusCode = code; return this; },
        json: jest.fn()
    };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

function confirmConnection({ billing = { id: 5, status: 'draft' } } = {}) {
    return {
        beginTransaction: jest.fn().mockResolvedValue(),
        commit: jest.fn().mockResolvedValue(),
        rollback: jest.fn().mockResolvedValue(),
        release: jest.fn(),
        query: jest.fn(async sql => (String(sql).includes('FOR UPDATE') ? [[billing]] : [{ affectedRows: 1 }]))
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    mockNotify.mockResolvedValue({ sent: true });
    mockDb.query.mockResolvedValue([[{ mr_id: 'DRD1700', patient_name: 'Ibu A' }]]);
});

describe('postBillingByMrIdConfirm', () => {
    test('notifies the patient after commit and answers 200', async () => {
        const connection = confirmConnection();
        mockDb.getConnection.mockResolvedValue(connection);
        const res = response();
        await postBillingByMrIdConfirm({ params: { mrId: 'DRD1700' }, user: { id: 1 } }, res, jest.fn());
        await flush();
        expect(connection.commit).toHaveBeenCalled();
        expect(mockNotify).toHaveBeenCalledWith('DRD1700');
        expect(res.statusCode).toBe(200);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, message: 'Billing berhasil dikonfirmasi' }));
    });

    test('still answers 200 when the notification rejects', async () => {
        mockDb.getConnection.mockResolvedValue(confirmConnection());
        mockNotify.mockRejectedValue(new Error('boom'));
        const res = response();
        const next = jest.fn();
        await postBillingByMrIdConfirm({ params: { mrId: 'DRD1700' }, user: { id: 1 } }, res, next);
        await flush();
        expect(res.statusCode).toBe(200);
        expect(next).not.toHaveBeenCalled();
        expect(mockLogger.warn).toHaveBeenCalled();
    });

    test('does not notify when the bill is already paid', async () => {
        mockDb.getConnection.mockResolvedValue(confirmConnection({ billing: { id: 5, status: 'paid' } }));
        const res = response();
        await postBillingByMrIdConfirm({ params: { mrId: 'DRD1700' }, user: { id: 1 } }, res, jest.fn());
        await flush();
        expect(res.statusCode).toBe(400);
        expect(mockNotify).not.toHaveBeenCalled();
    });
});

describe('postBillingByMrIdApproveChanges', () => {
    test('notifies the patient after a successful update', async () => {
        mockDb.query.mockResolvedValue([{ affectedRows: 1 }]);
        const res = response();
        await postBillingByMrIdApproveChanges({ params: { mrId: 'DRD1700' }, user: { name: 'Staff' } }, res, jest.fn());
        await flush();
        expect(mockNotify).toHaveBeenCalledWith('DRD1700');
        expect(res.json).toHaveBeenCalledWith({ success: true, message: 'Perubahan berhasil dikonfirmasi' });
    });

    test('does not notify when there was nothing to approve (404)', async () => {
        mockDb.query.mockResolvedValue([{ affectedRows: 0 }]);
        const res = response();
        await postBillingByMrIdApproveChanges({ params: { mrId: 'DRD1700' }, user: { name: 'Staff' } }, res, jest.fn());
        await flush();
        expect(res.statusCode).toBe(404);
        expect(mockNotify).not.toHaveBeenCalled();
    });
});
