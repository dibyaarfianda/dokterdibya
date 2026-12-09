'use strict';

// The portal bill is sent at confirm (portal_shown_at); the first invoice print stays a fallback for bills
// confirmed before that. Approve-changes sends it again only for a bill already shown. Notifying never waits
// and never changes a response.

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
    postBillingByMrIdConfirm,
    postBillingByMrIdApproveChanges,
    postBillingByMrIdAdditionalByAdditionalBillingIdConfirm,
    postBillingByMrIdPrintInvoice,
    postBillingByMrIdAdditionalByAdditionalBillingIdPrintInvoice
} = require('../../services/sunday-clinic/billing');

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
    mockNotifyAdditional.mockResolvedValue({ sent: true });
    mockDb.query.mockResolvedValue([[{ mr_id: 'DRD1700', patient_name: 'Ibu A' }]]);
});

describe('postBillingByMrIdConfirm', () => {
    test('first confirm shows the bill in the portal and notifies the patient after commit', async () => {
        const connection = confirmConnection();
        connection.commit.mockImplementation(async () => { connection.notifiedBeforeCommit = mockNotify.mock.calls.length > 0; });
        mockDb.getConnection.mockResolvedValue(connection);
        const res = response();
        await postBillingByMrIdConfirm({ params: { mrId: 'DRD1700' }, user: { id: 1 } }, res, jest.fn());
        await flush();
        const update = connection.query.mock.calls.find(([sql]) => /SET status = 'confirmed'/.test(String(sql)));
        expect(String(update[0])).toMatch(/portal_shown_at = COALESCE\(portal_shown_at, NOW\(\)\)/);
        expect(String(connection.query.mock.calls.find(([sql]) => /FOR UPDATE/.test(String(sql)))[0])).toMatch(/portal_shown_at/);
        expect(connection.notifiedBeforeCommit).toBe(false);
        expect(mockNotify).toHaveBeenCalledTimes(1);
        expect(mockNotify).toHaveBeenCalledWith('DRD1700');
        expect(res.statusCode).toBe(200);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, message: 'Billing berhasil dikonfirmasi', portal_sent: true }));
    });

    test('a bill already shown (confirmed again) is not sent twice', async () => {
        const connection = confirmConnection({ billing: { id: 5, status: 'confirmed', portal_shown_at: new Date('2026-12-10T09:00:00+07:00') } });
        mockDb.getConnection.mockResolvedValue(connection);
        const res = response();
        await postBillingByMrIdConfirm({ params: { mrId: 'DRD1700' }, user: { id: 1 } }, res, jest.fn());
        await flush();
        expect(mockNotify).not.toHaveBeenCalled();
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, portal_sent: false }));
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
    function approveQueries({ shownAt }) {
        mockDb.query.mockImplementation(async sql => {
            if (/^\s*UPDATE/.test(String(sql))) return [{ affectedRows: 1 }];
            if (/portal_shown_at/.test(String(sql))) return [[{ portal_shown_at: shownAt }]];
            return [[]];
        });
    }

    test('a bill already shown in the portal is sent again after the update (amount changed)', async () => {
        approveQueries({ shownAt: new Date('2026-12-10T10:00:00+07:00') });
        const res = response();
        await postBillingByMrIdApproveChanges({ params: { mrId: 'DRD1700' }, user: { name: 'Staff' } }, res, jest.fn());
        await flush();
        const selectCall = mockDb.query.mock.calls.find(([sql]) => /SELECT[\s\S]*portal_shown_at[\s\S]*FROM sunday_clinic_billings/.test(String(sql)));
        expect(selectCall).toBeTruthy();
        expect(selectCall[1]).toEqual(['DRD1700']);
        expect(mockNotify).toHaveBeenCalledTimes(1);
        expect(mockNotify).toHaveBeenCalledWith('DRD1700');
        expect(res.json).toHaveBeenCalledWith({ success: true, message: 'Perubahan berhasil dikonfirmasi' });
    });

    test('a bill not yet shown (no invoice printed) is not sent', async () => {
        approveQueries({ shownAt: null });
        const res = response();
        await postBillingByMrIdApproveChanges({ params: { mrId: 'DRD1700' }, user: { name: 'Staff' } }, res, jest.fn());
        await flush();
        expect(mockNotify).not.toHaveBeenCalled();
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

describe('postBillingByMrIdAdditionalByAdditionalBillingIdConfirm', () => {
    function additionalConnection() {
        const connection = {
            beginTransaction: jest.fn().mockResolvedValue(),
            commit: jest.fn().mockResolvedValue(),
            rollback: jest.fn().mockResolvedValue(),
            release: jest.fn(),
            query: jest.fn(async sql => (String(sql).includes('COUNT(*)') ? [[{ count: 2 }]] : [{ affectedRows: 1 }]))
        };
        connection.commit.mockImplementation(async () => {
            connection.committedBeforeNotify = mockNotifyAdditional.mock.calls.length === 0;
        });
        return connection;
    }
    const request = () => ({ params: { mrId: 'DRD1700', additionalBillingId: '12' }, user: { id: 1 } });

    test('confirm shows the additional bill in the portal and notifies after commit', async () => {
        shared.getAdditionalBillingRecordForUpdate.mockResolvedValue({ id: 12, status: 'draft', reference_number: 'ADD-1', portal_shown_at: null });
        const connection = additionalConnection();
        mockDb.getConnection.mockResolvedValue(connection);
        const res = response();
        await postBillingByMrIdAdditionalByAdditionalBillingIdConfirm(request(), res, jest.fn());
        await flush();
        expect(connection.committedBeforeNotify).toBe(true);
        expect(mockNotifyAdditional).toHaveBeenCalledWith('DRD1700', 12);
        const update = connection.query.mock.calls.find(([sql]) => /SET status = 'confirmed'/.test(String(sql)));
        expect(String(update[0])).toMatch(/portal_shown_at = COALESCE\(portal_shown_at, NOW\(\)\)/);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ portal_sent: true }));
        expect(res.statusCode).toBe(200);
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, message: 'Tagihan tambahan berhasil dikonfirmasi.' }));
    });

    test('a bill that is not a draft is refused and nobody is notified', async () => {
        shared.getAdditionalBillingRecordForUpdate.mockResolvedValue({ id: 12, status: 'confirmed', reference_number: 'ADD-1' });
        mockDb.getConnection.mockResolvedValue(additionalConnection());
        const res = response();
        await postBillingByMrIdAdditionalByAdditionalBillingIdConfirm(request(), res, jest.fn());
        await flush();
        expect(res.statusCode).toBe(400);
        expect(mockNotifyAdditional).not.toHaveBeenCalled();
    });
});

const SHOWN_UPDATE = /UPDATE sunday_clinic_billings\s+SET portal_shown_at = NOW\(\)\s+WHERE mr_id = \? AND portal_shown_at IS NULL AND status = 'confirmed'/;
const ADDITIONAL_SHOWN_UPDATE = /UPDATE sunday_clinic_additional_billings\s+SET portal_shown_at = NOW\(\)\s+WHERE id = \? AND portal_shown_at IS NULL AND status = 'confirmed'/;

function printConnection({ billing, shownAffected = 1, onCommit = null }) {
    const connection = {
        beginTransaction: jest.fn().mockResolvedValue(),
        rollback: jest.fn().mockResolvedValue(),
        release: jest.fn(),
        events: [],
        query: jest.fn(async sql => {
            const text = String(sql);
            if (text.includes('FOR UPDATE')) return [[billing]];
            if (/SET portal_shown_at/.test(text)) {
                connection.events.push('shown_update');
                return [{ affectedRows: shownAffected }];
            }
            if (text.includes('FROM sunday_clinic_records')) return [[{ full_name: 'Ibu A', birth_date: null, phone: null }]];
            if (/^\s*SELECT/.test(text)) return [[]];
            return [{ affectedRows: 1 }];
        })
    };
    connection.commit = jest.fn(async () => {
        connection.events.push('commit');
        connection.notifiedBeforeCommit = mockNotify.mock.calls.length + mockNotifyAdditional.mock.calls.length > 0;
        if (onCommit) onCommit();
    });
    return connection;
}

describe('postBillingByMrIdPrintInvoice (main bill)', () => {
    const req = () => ({ params: { mrId: 'DRD1700' }, user: { id: 1, name: 'Kasir' } });

    test('first print of a confirmed bill marks it shown inside the lock and notifies once after commit', async () => {
        const connection = printConnection({ billing: { id: 5, status: 'confirmed', portal_shown_at: null } });
        mockDb.getConnection.mockResolvedValue(connection);
        const res = response();
        await postBillingByMrIdPrintInvoice(req(), res, jest.fn());
        await flush();
        const shownCall = connection.query.mock.calls.find(([sql]) => SHOWN_UPDATE.test(String(sql)));
        expect(shownCall).toBeTruthy();
        expect(shownCall[1]).toEqual(['DRD1700']);
        expect(connection.events).toEqual(['shown_update', 'commit']);
        expect(connection.notifiedBeforeCommit).toBe(false);
        expect(mockNotify).toHaveBeenCalledTimes(1);
        expect(mockNotify).toHaveBeenCalledWith('DRD1700');
        expect(res.json).toHaveBeenCalledWith({
            success: true,
            downloadUrl: 'https://r2.example/signed',
            filename: 'DRD1700inv.pdf',
            portal_sent: true
        });
    });

    test('a reprint (already shown: UPDATE affects 0 rows) does not notify, portal_sent false', async () => {
        const connection = printConnection({ billing: { id: 5, status: 'confirmed' }, shownAffected: 0 });
        mockDb.getConnection.mockResolvedValue(connection);
        const res = response();
        await postBillingByMrIdPrintInvoice(req(), res, jest.fn());
        await flush();
        expect(mockNotify).not.toHaveBeenCalled();
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, portal_sent: false }));
    });

    test.each(['paid', 'cancelled'])('printing a %s bill never sets portal_shown_at and never notifies', async status => {
        const connection = printConnection({ billing: { id: 5, status, invoice_url: 'x' } });
        mockDb.getConnection.mockResolvedValue(connection);
        const res = response();
        await postBillingByMrIdPrintInvoice(req(), res, jest.fn());
        await flush();
        expect(connection.query.mock.calls.some(([sql]) => /portal_shown_at/.test(String(sql)))).toBe(false);
        expect(mockNotify).not.toHaveBeenCalled();
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, portal_sent: false }));
    });

    test('a failing notifier never changes the print response', async () => {
        mockDb.getConnection.mockResolvedValue(printConnection({ billing: { id: 5, status: 'confirmed' } }));
        mockNotify.mockRejectedValue(new Error('boom'));
        const res = response();
        const next = jest.fn();
        await postBillingByMrIdPrintInvoice(req(), res, next);
        await flush();
        expect(next).not.toHaveBeenCalled();
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, portal_sent: true }));
        expect(mockLogger.warn).toHaveBeenCalled();
    });
});

describe('postBillingByMrIdAdditionalByAdditionalBillingIdPrintInvoice', () => {
    const req = () => ({ params: { mrId: 'DRD1700', additionalBillingId: '12' }, user: { id: 1, name: 'Kasir' } });
    function additionalDocument(status) {
        shared.loadAdditionalBillingDocument.mockResolvedValue({
            billing: { id: 12, status, reference_number: 'ADD-DRD1700-01', items: [] },
            record: { full_name: 'Ibu A', birth_date: null, phone: null }
        });
    }

    test('first print of a confirmed additional bill marks it shown and notifies once after commit', async () => {
        additionalDocument('confirmed');
        const connection = printConnection({ billing: { id: 5, status: 'paid' } });
        mockDb.getConnection.mockResolvedValue(connection);
        const res = response();
        await postBillingByMrIdAdditionalByAdditionalBillingIdPrintInvoice(req(), res, jest.fn());
        await flush();
        const shownCall = connection.query.mock.calls.find(([sql]) => ADDITIONAL_SHOWN_UPDATE.test(String(sql)));
        expect(shownCall).toBeTruthy();
        expect(shownCall[1]).toEqual([12]);
        expect(connection.events).toEqual(['shown_update', 'commit']);
        expect(connection.notifiedBeforeCommit).toBe(false);
        expect(mockNotifyAdditional).toHaveBeenCalledTimes(1);
        expect(mockNotifyAdditional).toHaveBeenCalledWith('DRD1700', 12);
        expect(res.json).toHaveBeenCalledWith({
            success: true,
            downloadUrl: 'https://r2.example/signed',
            filename: 'DRD1700inv.pdf',
            portal_sent: true
        });
    });

    test('a reprint does not notify, portal_sent false', async () => {
        additionalDocument('confirmed');
        mockDb.getConnection.mockResolvedValue(printConnection({ billing: { id: 5, status: 'paid' }, shownAffected: 0 }));
        const res = response();
        await postBillingByMrIdAdditionalByAdditionalBillingIdPrintInvoice(req(), res, jest.fn());
        await flush();
        expect(mockNotifyAdditional).not.toHaveBeenCalled();
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, portal_sent: false }));
    });

    test.each(['paid', 'cancelled'])('printing a %s additional bill never sets portal_shown_at and never notifies', async status => {
        additionalDocument(status);
        const connection = printConnection({ billing: { id: 5, status: 'paid' } });
        mockDb.getConnection.mockResolvedValue(connection);
        const res = response();
        await postBillingByMrIdAdditionalByAdditionalBillingIdPrintInvoice(req(), res, jest.fn());
        await flush();
        expect(connection.query.mock.calls.some(([sql]) => /portal_shown_at/.test(String(sql)))).toBe(false);
        expect(mockNotifyAdditional).not.toHaveBeenCalled();
        expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true, portal_sent: false }));
    });
});

describe('print passes the open QRIS to the invoice PDF (spec 6)', () => {
    const pdfGenerator = require('../../utils/pdf-generator');
    const future = () => new Date(Date.now() + 30 * 60 * 1000);
    const qrisOrder = (overrides = {}) => ({
        order_ref: 'DPK-q', status: 'pending', payment_method: 'qris', amount_idr: 255000,
        created_at: new Date(), expires_at: future(), paid_at: null, qr_string: '00020101QRDATA',
        item_snapshot: JSON.stringify({ kind: 'clinic_bill', mr_id: 'DRD1700', credit_idr: 255000, ...(overrides.snapshot || {}) }),
        ...overrides
    });
    function withOrders(connection, orders) {
        const base = connection.query.getMockImplementation();
        connection.query.mockImplementation(async (sql, params) => (String(sql).includes('FROM payment_orders') ? [orders] : base(sql, params)));
        return connection;
    }
    const mainReq = () => ({ params: { mrId: 'DRD1700' }, user: { id: 1, name: 'Kasir' } });
    const additionalReq = () => ({ params: { mrId: 'DRD1700', additionalBillingId: '12' }, user: { id: 1, name: 'Kasir' } });

    test('main bill with a pending unexpired QRIS order: generateInvoice gets record.qris', async () => {
        const order = qrisOrder();
        mockDb.getConnection.mockResolvedValue(withOrders(printConnection({ billing: { id: 5, status: 'confirmed' }, shownAffected: 0 }), [order]));
        await postBillingByMrIdPrintInvoice(mainReq(), response(), jest.fn());
        expect(pdfGenerator.generateInvoice.mock.calls[0][2].qris).toEqual({
            qrString: '00020101QRDATA', amountIdr: 255000, expiresAt: order.expires_at
        });
    });

    test.each([
        ['a VA order', { payment_method: 'va_bni' }],
        ['an expired QRIS', { expires_at: new Date(Date.now() - 1000) }],
        ['a paid QRIS', { status: 'paid', paid_at: new Date() }],
        ['a failed QRIS', { status: 'failed' }]
    ])('main bill with %s: no qris', async (_name, overrides) => {
        mockDb.getConnection.mockResolvedValue(withOrders(printConnection({ billing: { id: 5, status: 'confirmed' }, shownAffected: 0 }), [qrisOrder(overrides)]));
        await postBillingByMrIdPrintInvoice(mainReq(), response(), jest.fn());
        expect(pdfGenerator.generateInvoice.mock.calls[0][2].qris).toBeUndefined();
    });

    test.each(['paid', 'cancelled'])('a %s main bill never gets the QR', async status => {
        mockDb.getConnection.mockResolvedValue(withOrders(printConnection({ billing: { id: 5, status, invoice_url: 'x' } }), [qrisOrder()]));
        await postBillingByMrIdPrintInvoice(mainReq(), response(), jest.fn());
        expect(pdfGenerator.generateInvoice.mock.calls[0][2].qris).toBeUndefined();
    });

    test('main bill ignores the open QRIS of an additional bill', async () => {
        mockDb.getConnection.mockResolvedValue(withOrders(printConnection({ billing: { id: 5, status: 'confirmed' }, shownAffected: 0 }),
            [qrisOrder({ snapshot: { additional_billing_id: 12 } })]));
        await postBillingByMrIdPrintInvoice(mainReq(), response(), jest.fn());
        expect(pdfGenerator.generateInvoice.mock.calls[0][2].qris).toBeUndefined();
    });

    test('additional bill with its own open QRIS: record.qris; another bill\'s QRIS: none', async () => {
        shared.loadAdditionalBillingDocument.mockResolvedValue({
            billing: { id: 12, status: 'confirmed', reference_number: 'ADD-DRD1700-01', items: [] },
            record: { full_name: 'Ibu A', birth_date: null, phone: null }
        });
        const own = qrisOrder({ snapshot: { additional_billing_id: 12 } });
        mockDb.getConnection.mockResolvedValue(withOrders(printConnection({ billing: { id: 5, status: 'paid' }, shownAffected: 0 }), [own]));
        await postBillingByMrIdAdditionalByAdditionalBillingIdPrintInvoice(additionalReq(), response(), jest.fn());
        expect(pdfGenerator.generateInvoice.mock.calls[0][2].qris).toEqual({ qrString: '00020101QRDATA', amountIdr: 255000, expiresAt: own.expires_at });

        pdfGenerator.generateInvoice.mockClear();
        mockDb.getConnection.mockResolvedValue(withOrders(printConnection({ billing: { id: 5, status: 'paid' }, shownAffected: 0 }), [qrisOrder()]));
        await postBillingByMrIdAdditionalByAdditionalBillingIdPrintInvoice(additionalReq(), response(), jest.fn());
        expect(pdfGenerator.generateInvoice.mock.calls[0][2].qris).toBeUndefined();
    });
});
