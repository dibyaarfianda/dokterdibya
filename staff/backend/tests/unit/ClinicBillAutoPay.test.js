'use strict';

// Klinik Privat bill paid by VA: after the paid callback the bill is marked lunas automatically
// by spending the patient's live saldo (system actor, full-saldo mode). Never throws.

const { createClinicBillAutoPay } = require('../../services/ClinicBillAutoPay');
const { createPrepayPaidHook } = require('../../services/PremiumPaymentService');

const ORDER_REF = 'DPK-00000000-0000-4000-8000-000000000077';

function billOrder(overrides = {}) {
    return {
        id: 77,
        order_ref: ORDER_REF,
        order_type: 'checkup_prepay',
        product_code: 'tagihan_klinik',
        patient_id: 'P0001',
        amount_idr: 255000,
        payment_method: 'va_bni',
        gateway_mode: 'live',
        item_snapshot: JSON.stringify({ kind: 'clinic_bill', mr_id: 'DRD1700', credit_idr: 255000 }),
        ...overrides
    };
}

const OK = { status: 200, body: { success: true, message: 'Tagihan ditandai lunas' } };

function setup({ results = [OK], billStatus = 'confirmed', guardError = null } = {}) {
    const queue = [...results];
    const markMainBillingPaid = jest.fn(async () => {
        const next = queue.length > 1 ? queue.shift() : queue[0];
        if (next instanceof Error) throw next;
        return next;
    });
    const release = jest.fn(async () => {});
    const accountingGuard = {
        acquire: jest.fn(async () => {
            if (guardError) throw guardError;
            return { release };
        })
    };
    const realtime = { broadcast: jest.fn() };
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const sleep = jest.fn(async () => {});
    const readBillStatus = jest.fn(async () => billStatus);
    const autoPay = createClinicBillAutoPay({ markMainBillingPaid, realtime, logger, sleep, accountingGuard, readBillStatus });
    return { autoPay, markMainBillingPaid, accountingGuard, release, realtime, logger, sleep, readBillStatus };
}

const failedAlerts = realtime => realtime.broadcast.mock.calls
    .map(([event]) => event)
    .filter(event => event.type === 'clinic_bill_autopay_failed');
const billingUpdates = realtime => realtime.broadcast.mock.calls
    .map(([event]) => event)
    .filter(event => event.type === 'billing_updated');

describe('ClinicBillAutoPay.handlePaidOrder', () => {
    test('a live bill order is marked paid with the system actor and full-saldo mode', async () => {
        const { autoPay, markMainBillingPaid, accountingGuard, release, realtime } = setup();
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'paid' });
        expect(markMainBillingPaid).toHaveBeenCalledTimes(1);
        expect(markMainBillingPaid).toHaveBeenCalledWith({
            mrId: 'DRD1700',
            user: { id: null, new_id: null, name: 'Sistem (VA BNI)', role: 'system' },
            body: { payment_method: 'saldo (VA BNI)', notes: `Lunas otomatis dari VA ${ORDER_REF}` },
            requireFullSaldo: true
        });
        // Same accounting-date guard the route middleware takes, released afterwards.
        expect(accountingGuard.acquire).toHaveBeenCalledWith('DRD1700');
        expect(release).toHaveBeenCalledTimes(1);
        // Open cashier screens refresh exactly as after the cashier route.
        expect(billingUpdates(realtime)).toEqual([{
            type: 'billing_updated',
            mrId: 'DRD1700',
            action: 'POST /billing/:mrId/mark-paid',
            userId: null,
            timestamp: expect.any(String)
        }]);
        expect(failedAlerts(realtime)).toEqual([]);
    });

    test('a sandbox order never touches a real bill', async () => {
        const { autoPay, markMainBillingPaid, accountingGuard, realtime, logger } = setup();
        await expect(autoPay.handlePaidOrder(billOrder({ gateway_mode: 'sandbox' }))).resolves.toEqual({ outcome: 'skipped' });
        expect(markMainBillingPaid).not.toHaveBeenCalled();
        expect(accountingGuard.acquire).not.toHaveBeenCalled();
        expect(realtime.broadcast).not.toHaveBeenCalled();
        expect(logger.info).toHaveBeenCalled();
    });

    test('an order that is not a bill order is skipped', async () => {
        const { autoPay, markMainBillingPaid } = setup();
        const pkg = billOrder({ product_code: 'obstetri', item_snapshot: null });
        await expect(autoPay.handlePaidOrder(pkg)).resolves.toEqual({ outcome: 'skipped' });
        await expect(autoPay.handlePaidOrder(null)).resolves.toEqual({ outcome: 'skipped' });
        expect(markMainBillingPaid).not.toHaveBeenCalled();
    });

    test('LOCK_BUSY waits 5 seconds and tries once more', async () => {
        const busy = { status: 409, code: 'LOCK_BUSY', body: { success: false, message: 'Tagihan sedang diproses.' } };
        const { autoPay, markMainBillingPaid, sleep, release, realtime } = setup({ results: [busy, OK] });
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'paid' });
        expect(markMainBillingPaid).toHaveBeenCalledTimes(2);
        expect(sleep).toHaveBeenCalledTimes(1);
        expect(sleep).toHaveBeenCalledWith(5000);
        expect(release).toHaveBeenCalledTimes(2);
        expect(failedAlerts(realtime)).toEqual([]);
    });

    test('LOCK_BUSY twice fails with a staff alert', async () => {
        const busy = { status: 409, code: 'LOCK_BUSY', body: { success: false, message: 'Tagihan sedang diproses.' } };
        const { autoPay, markMainBillingPaid, sleep, realtime } = setup({ results: [busy, busy] });
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'failed', code: 'LOCK_BUSY' });
        expect(markMainBillingPaid).toHaveBeenCalledTimes(2);
        expect(sleep).toHaveBeenCalledTimes(1);
        expect(failedAlerts(realtime)).toHaveLength(1);
    });

    test('ALREADY_PAID (cashier paid first) is a quiet skip: the money stays as saldo', async () => {
        const alreadyPaid = { status: 400, code: 'ALREADY_PAID', body: { success: false, message: 'Tagihan sudah lunas' } };
        const { autoPay, realtime } = setup({ results: [alreadyPaid] });
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'skipped', code: 'ALREADY_PAID' });
        expect(realtime.broadcast).not.toHaveBeenCalled();
    });

    test('SALDO_SHORT fails and alerts staff with the reason', async () => {
        const short = { status: 409, code: 'SALDO_SHORT', body: { success: false, message: 'Saldo pasien tidak cukup untuk melunasi tagihan.' } };
        const { autoPay, realtime } = setup({ results: [short] });
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'failed', code: 'SALDO_SHORT' });
        expect(failedAlerts(realtime)).toEqual([{
            type: 'clinic_bill_autopay_failed',
            mrId: 'DRD1700',
            orderRef: ORDER_REF,
            reason: 'Saldo pasien tidak cukup untuk melunasi tagihan.',
            timestamp: expect.any(String)
        }]);
        expect(billingUpdates(realtime)).toEqual([]);
    });

    test('a thrown core error is caught: failed, alert sent, never throws', async () => {
        const { autoPay, realtime, logger, release, readBillStatus } = setup({ results: [new Error('db down')] });
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'failed' });
        expect(readBillStatus).toHaveBeenCalledWith('DRD1700');
        expect(failedAlerts(realtime)).toEqual([expect.objectContaining({ mrId: 'DRD1700', orderRef: ORDER_REF, reason: 'db down' })]);
        expect(logger.error).toHaveBeenCalled();
        expect(release).toHaveBeenCalledTimes(1);
    });

    test('a core error thrown after the commit (bill already paid) is paid with no alert', async () => {
        const { autoPay, realtime } = setup({ results: [new Error('audit write failed')], billStatus: 'paid' });
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'paid' });
        expect(failedAlerts(realtime)).toEqual([]);
        expect(billingUpdates(realtime)).toHaveLength(1);
    });

    test('the status re-read failing as well still fails quietly with an alert', async () => {
        const { autoPay, realtime, readBillStatus } = setup({ results: [new Error('db down')] });
        readBillStatus.mockRejectedValueOnce(new Error('still down'));
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'failed' });
        expect(failedAlerts(realtime)).toHaveLength(1);
    });

    test('a closed accounting day fails with a clear reason and the core is not called', async () => {
        const closed = Object.assign(new Error('Transaksi Klinik Privat tanggal 2026-12-05 sudah di-closing dan tidak dapat diubah.'), { code: 'SUNDAY_CLINIC_CLOSED' });
        const { autoPay, markMainBillingPaid, realtime } = setup({ guardError: closed });
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'failed', code: 'SUNDAY_CLINIC_CLOSED' });
        expect(markMainBillingPaid).not.toHaveBeenCalled();
        expect(failedAlerts(realtime)).toEqual([expect.objectContaining({ reason: closed.message })]);
    });

    test('a repeated callback for an already auto-paid bill takes the ALREADY_PAID path (no double spend)', async () => {
        const alreadyPaid = { status: 400, code: 'ALREADY_PAID', body: { success: false, message: 'Tagihan sudah lunas' } };
        const { autoPay, markMainBillingPaid, realtime } = setup({ results: [OK, alreadyPaid] });
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'paid' });
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'skipped', code: 'ALREADY_PAID' });
        expect(markMainBillingPaid).toHaveBeenCalledTimes(2);
        expect(billingUpdates(realtime)).toHaveLength(1);
        expect(failedAlerts(realtime)).toEqual([]);
    });

    test('a broadcast failure does not turn a paid bill into a throw', async () => {
        const { autoPay, realtime } = setup();
        realtime.broadcast.mockImplementation(() => { throw new Error('socket gone'); });
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'paid' });
    });
});

describe('default onPrepayPaid hook', () => {
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

    test('runs the notifier and, for a bill order, the auto-pay', async () => {
        const notify = jest.fn(async () => true);
        const handlePaidOrder = jest.fn(async () => ({ outcome: 'paid' }));
        const hook = createPrepayPaidHook({ notify, getAutoPay: () => ({ handlePaidOrder }), logger });
        const order = billOrder();
        await expect(hook(order, { category: 'tagihan' })).resolves.toBeUndefined();
        expect(notify).toHaveBeenCalledWith(order, { category: 'tagihan' });
        expect(handlePaidOrder).toHaveBeenCalledWith(order);
    });

    test('a package order only notifies', async () => {
        const notify = jest.fn(async () => true);
        const handlePaidOrder = jest.fn();
        const hook = createPrepayPaidHook({ notify, getAutoPay: () => ({ handlePaidOrder }), logger });
        await hook(billOrder({ product_code: 'obstetri', item_snapshot: null }), null);
        expect(notify).toHaveBeenCalledTimes(1);
        expect(handlePaidOrder).not.toHaveBeenCalled();
    });

    test('the notifier throwing does not block the auto-pay', async () => {
        const notify = jest.fn(() => { throw new Error('notify broke'); });
        const handlePaidOrder = jest.fn(async () => ({ outcome: 'paid' }));
        const hook = createPrepayPaidHook({ notify, getAutoPay: () => ({ handlePaidOrder }), logger });
        await expect(hook(billOrder(), null)).resolves.toBeUndefined();
        expect(handlePaidOrder).toHaveBeenCalledTimes(1);
    });

    test('the auto-pay throwing does not block the notifier', async () => {
        const notify = jest.fn(async () => true);
        const hook = createPrepayPaidHook({
            notify,
            getAutoPay: () => { throw new Error('module load failed'); },
            logger
        });
        await expect(hook(billOrder(), null)).resolves.toBeUndefined();
        expect(notify).toHaveBeenCalledTimes(1);
    });
});

describe('realtime wiring', () => {
    test('the failure alert reaches the same staff as the prepay paid toast', () => {
        const { EVENT_PERMISSIONS } = require('../../security/realtimePermissions');
        expect(EVENT_PERMISSIONS.clinic_bill_autopay_failed).toBe(EVENT_PERMISSIONS.checkup_prepay_paid);
    });
});

describe('ClinicBillAutoPay.notifyBillConfirmed', () => {
    function notifySetup({ rows = [{ patient_id: 'P0001', total: '255000.00' }], available = { available: true, mode: 'live' }, notifyError = null } = {}) {
        const db = { query: jest.fn(async () => [rows]) };
        const createPatientNotification = jest.fn(async () => {
            if (notifyError) throw notifyError;
            return 1;
        });
        const prepay = { getBillPayAvailability: jest.fn(async () => available) };
        const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const autoPay = createClinicBillAutoPay({ db, createPatientNotification, prepay, logger, realtime: { broadcast: jest.fn() } });
        return { autoPay, db, createPatientNotification, prepay, logger };
    }

    test('an available patient gets one portal notification with the agreed text and link', async () => {
        const { autoPay, createPatientNotification, prepay } = notifySetup({ rows: [{ patient_id: 'P0001', total: '1255000.00' }] });
        await expect(autoPay.notifyBillConfirmed('DRD1700')).resolves.toEqual({ sent: true });
        expect(prepay.getBillPayAvailability).toHaveBeenCalledWith('P0001');
        expect(createPatientNotification).toHaveBeenCalledTimes(1);
        expect(createPatientNotification).toHaveBeenCalledWith({
            patient_id: 'P0001',
            type: 'system',
            title: 'Tagihan Klinik Privat',
            message: 'Total Rp1.255.000. Bayar sekarang dari portal sebelum meninggalkan klinik.',
            link: '/bayar-estimasi.html?tagihan=DRD1700',
            icon: 'fa fa-file-invoice',
            popup_on_open: true,
            send_push: true
        });
    });

    test('a closed gate sends nothing', async () => {
        const { autoPay, createPatientNotification } = notifySetup({ available: { available: false, mode: 'live', reason: 'bill_pay_not_open_yet' } });
        await expect(autoPay.notifyBillConfirmed('DRD1700')).resolves.toEqual({ sent: false, reason: 'bill_pay_not_open_yet' });
        expect(createPatientNotification).not.toHaveBeenCalled();
    });

    test('a bill that is not confirmed sends nothing', async () => {
        const { autoPay, createPatientNotification } = notifySetup({ rows: [] });
        const result = await autoPay.notifyBillConfirmed('DRD1700');
        expect(result.sent).toBe(false);
        expect(createPatientNotification).not.toHaveBeenCalled();
    });

    test('a failing notification resolves as not sent and logs a warning', async () => {
        const { autoPay, logger } = notifySetup({ notifyError: new Error('db down') });
        await expect(autoPay.notifyBillConfirmed('DRD1700')).resolves.toEqual({ sent: false, reason: 'error' });
        expect(logger.warn).toHaveBeenCalled();
    });
});

test('notifyBillConfirmed reports a failed insert (success false) as not sent', async () => {
    const createPatientNotification = jest.fn(async () => ({ success: false, error: 'enum' }));
    const autoPay = createClinicBillAutoPay({
        db: { query: jest.fn(async () => [[{ patient_id: 'P0001', total: '255000' }]]) },
        createPatientNotification,
        prepay: { getBillPayAvailability: jest.fn(async () => ({ available: true, mode: 'live' })) },
        logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        realtime: { broadcast: jest.fn() }
    });
    await expect(autoPay.notifyBillConfirmed('DRD1700')).resolves.toEqual({ sent: false, reason: 'notification_failed' });
});
