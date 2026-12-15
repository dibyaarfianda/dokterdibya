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

// Default: cash at the cashier (bill lunas 08:00) before the VA was paid (08:30).
const CASH_FIRST = { billPaidAt: '2026-12-05T08:00:00+07:00', orderPaidAt: '2026-12-05T08:30:00+07:00' };

function setup({ results = [OK], billStatus = 'confirmed', guardError = null, paidTimes = CASH_FIRST } = {}) {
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
    const readPaidTimes = jest.fn(async () => {
        if (paidTimes instanceof Error) throw paidTimes;
        return paidTimes;
    });
    const autoPay = createClinicBillAutoPay({ markMainBillingPaid, realtime, logger, sleep, accountingGuard, readBillStatus, readPaidTimes });
    return { autoPay, markMainBillingPaid, accountingGuard, release, realtime, logger, sleep, readBillStatus, readPaidTimes };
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

    test('ALREADY_PAID with the bill lunas before the VA: money stays as saldo, staff told to offer a withdrawal', async () => {
        const alreadyPaid = { status: 400, code: 'ALREADY_PAID', body: { success: false, message: 'Tagihan sudah lunas' } };
        const { autoPay, realtime, readPaidTimes } = setup({ results: [alreadyPaid] });
        await expect(autoPay.handlePaidOrder(billOrder({ amount_idr: 1255000 }))).resolves.toEqual({ outcome: 'skipped', code: 'ALREADY_PAID' });
        expect(readPaidTimes).toHaveBeenCalledWith('DRD1700', ORDER_REF);
        expect(failedAlerts(realtime)).toEqual([{
            type: 'clinic_bill_autopay_failed',
            kind: 'already_paid',
            mrId: 'DRD1700',
            orderRef: ORDER_REF,
            reason: 'Rp1.255.000 masuk saldo pasien. Tawarkan pencairan saldo.',
            timestamp: expect.any(String)
        }]);
        expect(billingUpdates(realtime)).toEqual([]);
    });

    test('ALREADY_PAID with the bill lunas after the VA money landed (cashier used that saldo): no alert', async () => {
        const alreadyPaid = { status: 400, code: 'ALREADY_PAID', body: { success: false, message: 'Tagihan sudah lunas' } };
        const cashierAfter = { billPaidAt: '2026-12-05T08:30:02+07:00', orderPaidAt: '2026-12-05T08:30:00+07:00' };
        const { autoPay, realtime, logger } = setup({ results: [alreadyPaid], paidTimes: cashierAfter });
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'skipped', code: 'ALREADY_PAID' });
        expect(failedAlerts(realtime)).toEqual([]);
        expect(logger.info).toHaveBeenCalled();
    });

    test('ALREADY_PAID within the 1-second rounding counts as paid by the VA: no alert', async () => {
        const alreadyPaid = { status: 400, code: 'ALREADY_PAID', body: { success: false, message: 'Tagihan sudah lunas' } };
        const sameSecond = { billPaidAt: '2026-12-05T08:29:59+07:00', orderPaidAt: '2026-12-05T08:30:00+07:00' };
        const { autoPay, realtime } = setup({ results: [alreadyPaid], paidTimes: sameSecond });
        await autoPay.handlePaidOrder(billOrder());
        expect(failedAlerts(realtime)).toEqual([]);
    });

    test('ALREADY_PAID with unknown paid times asks staff to check the saldo', async () => {
        const alreadyPaid = { status: 400, code: 'ALREADY_PAID', body: { success: false, message: 'Tagihan sudah lunas' } };
        for (const paidTimes of [new Error('db down'), { billPaidAt: null, orderPaidAt: '2026-12-05T08:30:00+07:00' }]) {
            const { autoPay, realtime } = setup({ results: [alreadyPaid], paidTimes });
            await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'skipped', code: 'ALREADY_PAID' });
            expect(failedAlerts(realtime)).toEqual([expect.objectContaining({
                kind: 'already_paid',
                reason: 'Periksa saldo pasien untuk pembayaran online Rp255.000.'
            })]);
        }
    });

    test('ALREADY_PAID for a sandbox order is never reached and sends nothing', async () => {
        const alreadyPaid = { status: 400, code: 'ALREADY_PAID', body: { success: false, message: 'Tagihan sudah lunas' } };
        const { autoPay, realtime, markMainBillingPaid } = setup({ results: [alreadyPaid] });
        await expect(autoPay.handlePaidOrder(billOrder({ gateway_mode: 'sandbox' }))).resolves.toEqual({ outcome: 'skipped' });
        expect(markMainBillingPaid).not.toHaveBeenCalled();
        expect(realtime.broadcast).not.toHaveBeenCalled();
    });

    test('SALDO_SHORT fails and alerts staff with the reason', async () => {
        const short = { status: 409, code: 'SALDO_SHORT', body: { success: false, message: 'Saldo pasien tidak cukup untuk melunasi tagihan.' } };
        const { autoPay, realtime } = setup({ results: [short] });
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'failed', code: 'SALDO_SHORT' });
        expect(failedAlerts(realtime)).toEqual([{
            type: 'clinic_bill_autopay_failed',
            kind: 'failed',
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
        // The default times say cash came first, so the repeat alerts. (PremiumPaymentService runs
        // the hook only on the first paid callback, so a real repeat never gets here.)
        expect(failedAlerts(realtime)).toEqual([expect.objectContaining({
            kind: 'already_paid',
            reason: 'Rp255.000 masuk saldo pasien. Tawarkan pencairan saldo.'
        })]);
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
    function notifySetup({ rows = [{ patient_id: 'P0001' }], notifyError = null, created = 1 } = {}) {
        const db = { query: jest.fn(async () => [rows]) };
        const createPatientNotification = jest.fn(async () => {
            if (notifyError) throw notifyError;
            return created;
        });
        const prepay = { getBillForPatient: jest.fn(async () => ({ va_allowed: false, va_reason: 'not_available' })) };
        const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const autoPay = createClinicBillAutoPay({ db, createPatientNotification, prepay, logger, realtime: { broadcast: jest.fn() } });
        return { autoPay, db, createPatientNotification, prepay, logger };
    }

    test('a confirmed, shown bill gets one title-only pop up + push linking to the bill', async () => {
        const { autoPay, db, createPatientNotification } = notifySetup();
        await expect(autoPay.notifyBillConfirmed('DRD1')).resolves.toEqual({ sent: true });
        expect(createPatientNotification).toHaveBeenCalledTimes(1);
        expect(createPatientNotification).toHaveBeenCalledWith({
            patient_id: 'P0001',
            type: 'system',
            title: 'Tagihan Klinik Privat dr. Dibya',
            message: '',
            push_body: 'Tagihan Klinik Privat dr. Dibya',
            link: '/riwayat-kunjungan.html?tagihan=DRD1',
            icon: 'fa fa-file-invoice',
            popup_on_open: true,
            send_push: true
        });
        expect(db.query.mock.calls[0][1]).toEqual(['DRD1']);
    });

    test('reads the bill row directly: confirmed and shown in the portal', async () => {
        const { autoPay, db } = notifySetup();
        await autoPay.notifyBillConfirmed('DRD1');
        const sql = db.query.mock.calls[0][0];
        expect(sql).toMatch(/FROM sunday_clinic_billings/);
        expect(sql).toMatch(/status = 'confirmed'/);
        expect(sql).toMatch(/portal_shown_at IS NOT NULL/);
    });

    test('sent even when online payment is not allowed; never asks the portal view (va_allowed)', async () => {
        const { autoPay, createPatientNotification, prepay } = notifySetup();
        await expect(autoPay.notifyBillConfirmed('DRD1')).resolves.toEqual({ sent: true });
        expect(prepay.getBillForPatient).not.toHaveBeenCalled();
        expect(createPatientNotification).toHaveBeenCalledTimes(1);
    });

    test('a bill not yet shown (portal_shown_at null) or not confirmed sends nothing', async () => {
        const { autoPay, createPatientNotification } = notifySetup({ rows: [] });
        await expect(autoPay.notifyBillConfirmed('DRD1')).resolves.toEqual({ sent: false, reason: 'bill_not_shown' });
        expect(createPatientNotification).not.toHaveBeenCalled();
    });

    test('a failed insert (success false) resolves as not sent', async () => {
        const { autoPay } = notifySetup({ created: { success: false, error: 'enum' } });
        await expect(autoPay.notifyBillConfirmed('DRD1')).resolves.toEqual({ sent: false, reason: 'notification_failed' });
    });

    test('a failing notification resolves as not sent and logs a warning', async () => {
        const { autoPay, logger } = notifySetup({ notifyError: new Error('db down') });
        await expect(autoPay.notifyBillConfirmed('DRD1')).resolves.toEqual({ sent: false, reason: 'error' });
        expect(logger.warn).toHaveBeenCalled();
    });
});

describe('ClinicBillAutoPay.handlePaidOrder for an additional bill', () => {
    const ADDITIONAL_ACTION = 'POST /billing/:mrId/additional/:additionalBillingId/mark-paid';

    function additionalOrder(overrides = {}) {
        return billOrder({
            amount_idr: 150000,
            item_snapshot: JSON.stringify({
                kind: 'clinic_bill', mr_id: 'DRD1700', credit_idr: 150000,
                additional_billing_id: 12, reference_number: 'ADD-DRD1700-01'
            }),
            ...overrides
        });
    }

    function additionalSetup({ results = [OK], additionalStatus = 'confirmed', guardError = null, paidTimes = CASH_FIRST } = {}) {
        const queue = [...results];
        const markAdditionalBillingPaid = jest.fn(async () => {
            const next = queue.length > 1 ? queue.shift() : queue[0];
            if (next instanceof Error) throw next;
            return next;
        });
        const markMainBillingPaid = jest.fn(async () => OK);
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
        const readBillStatus = jest.fn(async () => 'paid');
        const readPaidTimes = jest.fn(async () => CASH_FIRST);
        const readAdditionalStatus = jest.fn(async () => additionalStatus);
        const readAdditionalPaidTimes = jest.fn(async () => {
            if (paidTimes instanceof Error) throw paidTimes;
            return paidTimes;
        });
        const autoPay = createClinicBillAutoPay({
            markMainBillingPaid, markAdditionalBillingPaid, realtime, logger, sleep, accountingGuard,
            readBillStatus, readPaidTimes, readAdditionalStatus, readAdditionalPaidTimes
        });
        return {
            autoPay, markMainBillingPaid, markAdditionalBillingPaid, accountingGuard, release, realtime, logger,
            sleep, readBillStatus, readPaidTimes, readAdditionalStatus, readAdditionalPaidTimes
        };
    }

    test('marks the additional bill paid from saldo, never the main bill', async () => {
        const { autoPay, markMainBillingPaid, markAdditionalBillingPaid, accountingGuard, release, realtime } = additionalSetup();
        await expect(autoPay.handlePaidOrder(additionalOrder())).resolves.toEqual({ outcome: 'paid' });
        expect(markMainBillingPaid).not.toHaveBeenCalled();
        expect(markAdditionalBillingPaid).toHaveBeenCalledTimes(1);
        expect(markAdditionalBillingPaid).toHaveBeenCalledWith({
            mrId: 'DRD1700',
            additionalBillingId: 12,
            user: { id: null, new_id: null, name: 'Sistem (VA BNI)', role: 'system' },
            body: { payment_method: 'saldo', notes: `Lunas otomatis dari VA ${ORDER_REF}` },
            requireFullSaldo: true
        });
        expect(accountingGuard.acquire).toHaveBeenCalledWith('DRD1700', 12);
        expect(release).toHaveBeenCalledTimes(1);
        expect(billingUpdates(realtime)).toEqual([{
            type: 'billing_updated',
            mrId: 'DRD1700',
            action: ADDITIONAL_ACTION,
            userId: null,
            timestamp: expect.any(String)
        }]);
        expect(failedAlerts(realtime)).toEqual([]);
    });

    test('a sandbox additional order is skipped', async () => {
        const { autoPay, markAdditionalBillingPaid, accountingGuard, realtime } = additionalSetup();
        await expect(autoPay.handlePaidOrder(additionalOrder({ gateway_mode: 'sandbox' }))).resolves.toEqual({ outcome: 'skipped' });
        expect(markAdditionalBillingPaid).not.toHaveBeenCalled();
        expect(accountingGuard.acquire).not.toHaveBeenCalled();
        expect(realtime.broadcast).not.toHaveBeenCalled();
    });

    test('a closed accounting day fails, alert names the additional reference', async () => {
        const closed = Object.assign(new Error('Transaksi Klinik Privat tanggal 2026-12-05 sudah di-closing dan tidak dapat diubah.'), { code: 'SUNDAY_CLINIC_CLOSED' });
        const { autoPay, markAdditionalBillingPaid, realtime } = additionalSetup({ guardError: closed, additionalStatus: 'confirmed' });
        await expect(autoPay.handlePaidOrder(additionalOrder())).resolves.toEqual({ outcome: 'failed', code: 'SUNDAY_CLINIC_CLOSED' });
        expect(markAdditionalBillingPaid).not.toHaveBeenCalled();
        expect(failedAlerts(realtime)).toEqual([{
            type: 'clinic_bill_autopay_failed',
            kind: 'failed',
            mrId: 'DRD1700',
            orderRef: ORDER_REF,
            reason: `Tagihan tambahan ADD-DRD1700-01: ${closed.message}`,
            timestamp: expect.any(String)
        }]);
    });

    test('LOCK_BUSY retries once after 5 seconds', async () => {
        const busy = { status: 409, code: 'LOCK_BUSY', body: { success: false, message: 'Tagihan tambahan sedang diproses.' } };
        const { autoPay, markAdditionalBillingPaid, sleep, accountingGuard } = additionalSetup({ results: [busy, OK] });
        await expect(autoPay.handlePaidOrder(additionalOrder())).resolves.toEqual({ outcome: 'paid' });
        expect(markAdditionalBillingPaid).toHaveBeenCalledTimes(2);
        expect(sleep).toHaveBeenCalledWith(5000);
        expect(accountingGuard.acquire).toHaveBeenNthCalledWith(2, 'DRD1700', 12);
    });

    test('INSUFFICIENT_SALDO fails with the reason prefixed by the reference', async () => {
        const short = { status: 409, code: 'INSUFFICIENT_SALDO', body: { success: false, message: 'Saldo pasien tidak cukup untuk tagihan tambahan ini.' } };
        const { autoPay, realtime } = additionalSetup({ results: [short] });
        await expect(autoPay.handlePaidOrder(additionalOrder())).resolves.toEqual({ outcome: 'failed', code: 'INSUFFICIENT_SALDO' });
        expect(failedAlerts(realtime)).toEqual([expect.objectContaining({
            kind: 'failed',
            reason: 'Tagihan tambahan ADD-DRD1700-01: Saldo pasien tidak cukup untuk tagihan tambahan ini.'
        })]);
    });

    test('ALREADY_PAID with cash before the VA: already_paid alert from the additional paid times', async () => {
        const alreadyPaid = { status: 400, code: 'ALREADY_PAID', body: { success: false, message: 'Tagihan tambahan sudah dibayar.' } };
        const { autoPay, realtime, readAdditionalPaidTimes, readPaidTimes } = additionalSetup({ results: [alreadyPaid] });
        await expect(autoPay.handlePaidOrder(additionalOrder())).resolves.toEqual({ outcome: 'skipped', code: 'ALREADY_PAID' });
        expect(readAdditionalPaidTimes).toHaveBeenCalledWith(12, ORDER_REF);
        expect(readPaidTimes).not.toHaveBeenCalled();
        expect(failedAlerts(realtime)).toEqual([{
            type: 'clinic_bill_autopay_failed',
            kind: 'already_paid',
            mrId: 'DRD1700',
            orderRef: ORDER_REF,
            reason: 'Tagihan tambahan ADD-DRD1700-01: Rp150.000 masuk saldo pasien. Tawarkan pencairan saldo.',
            timestamp: expect.any(String)
        }]);
    });

    test('ALREADY_PAID after the VA landed, paid from saldo (cashier used the VA money): no alert', async () => {
        const alreadyPaid = { status: 400, code: 'ALREADY_PAID', body: { success: false, message: 'Tagihan tambahan sudah dibayar.' } };
        const cashierAfter = { billPaidAt: '2026-12-05T08:30:02+07:00', orderPaidAt: '2026-12-05T08:30:00+07:00', paymentMethod: 'saldo' };
        const { autoPay, realtime } = additionalSetup({ results: [alreadyPaid], paidTimes: cashierAfter });
        await expect(autoPay.handlePaidOrder(additionalOrder())).resolves.toEqual({ outcome: 'skipped', code: 'ALREADY_PAID' });
        expect(failedAlerts(realtime)).toEqual([]);
    });

    test.each(['cash', 'debit', 'transfer', null])(
        'ALREADY_PAID after the VA landed but paid by %s (saldo untouched): already_paid alert', async paymentMethod => {
            const alreadyPaid = { status: 400, code: 'ALREADY_PAID', body: { success: false, message: 'Tagihan tambahan sudah dibayar.' } };
            const cashierAfter = { billPaidAt: '2026-12-05T08:30:02+07:00', orderPaidAt: '2026-12-05T08:30:00+07:00', paymentMethod };
            const { autoPay, realtime } = additionalSetup({ results: [alreadyPaid], paidTimes: cashierAfter });
            await expect(autoPay.handlePaidOrder(additionalOrder())).resolves.toEqual({ outcome: 'skipped', code: 'ALREADY_PAID' });
            expect(failedAlerts(realtime)).toEqual([expect.objectContaining({
                kind: 'already_paid',
                reason: 'Tagihan tambahan ADD-DRD1700-01: Rp150.000 masuk saldo pasien. Tawarkan pencairan saldo.'
            })]);
        });

    test('main path logs carry no additional_billing_id key', async () => {
        const short = { status: 409, code: 'SALDO_SHORT', body: { success: false, message: 'x' } };
        const { autoPay, logger } = setup({ results: [short] });
        await autoPay.handlePaidOrder(billOrder());
        for (const [, meta] of logger.warn.mock.calls) expect(meta).not.toHaveProperty('additional_billing_id');
    });

    test('a core error after the commit (additional bill paid) is paid with no alert', async () => {
        const { autoPay, realtime, readAdditionalStatus, readBillStatus } = additionalSetup({ results: [new Error('audit failed')], additionalStatus: 'paid' });
        await expect(autoPay.handlePaidOrder(additionalOrder())).resolves.toEqual({ outcome: 'paid' });
        expect(readAdditionalStatus).toHaveBeenCalledWith(12);
        expect(readBillStatus).not.toHaveBeenCalled();
        expect(failedAlerts(realtime)).toEqual([]);
        expect(billingUpdates(realtime)).toHaveLength(1);
    });

    test('a core error with the additional bill still confirmed fails with an alert', async () => {
        const { autoPay, realtime } = additionalSetup({ results: [new Error('db down')] });
        await expect(autoPay.handlePaidOrder(additionalOrder())).resolves.toEqual({ outcome: 'failed' });
        expect(failedAlerts(realtime)).toEqual([expect.objectContaining({ reason: 'Tagihan tambahan ADD-DRD1700-01: db down' })]);
    });

    test('a main bill order still goes to the main core with the main guard call', async () => {
        const { autoPay, markMainBillingPaid, markAdditionalBillingPaid, accountingGuard } = additionalSetup();
        await expect(autoPay.handlePaidOrder(billOrder())).resolves.toEqual({ outcome: 'paid' });
        expect(markAdditionalBillingPaid).not.toHaveBeenCalled();
        expect(markMainBillingPaid).toHaveBeenCalledTimes(1);
        expect(accountingGuard.acquire).toHaveBeenCalledWith('DRD1700');
        expect(accountingGuard.acquire.mock.calls[0]).toHaveLength(1);
    });
});

describe('ClinicBillAutoPay.notifyAdditionalBillConfirmed', () => {
    function notifySetup({ rows = [{ patient_id: 'P0001' }], notifyError = null, created = 1 } = {}) {
        const db = { query: jest.fn(async () => [rows]) };
        const createPatientNotification = jest.fn(async () => {
            if (notifyError) throw notifyError;
            return created;
        });
        const prepay = { getAdditionalBillForPatient: jest.fn(async () => ({ va_allowed: false, va_reason: 'day_closed' })) };
        const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const autoPay = createClinicBillAutoPay({ db, createPatientNotification, prepay, logger, realtime: { broadcast: jest.fn() } });
        return { autoPay, db, createPatientNotification, prepay, logger };
    }

    test('a confirmed, shown additional bill gets a title-only pop up + push with the tambahan link', async () => {
        const { autoPay, db, createPatientNotification, prepay } = notifySetup();
        await expect(autoPay.notifyAdditionalBillConfirmed('DRD1', 12)).resolves.toEqual({ sent: true });
        expect(db.query.mock.calls[0][1]).toEqual([12, 'DRD1']);
        const sql = db.query.mock.calls[0][0];
        expect(sql).toMatch(/FROM sunday_clinic_additional_billings/);
        expect(sql).toMatch(/status = 'confirmed'/);
        expect(sql).toMatch(/portal_shown_at IS NOT NULL/);
        expect(prepay.getAdditionalBillForPatient).not.toHaveBeenCalled();
        expect(createPatientNotification).toHaveBeenCalledWith({
            patient_id: 'P0001',
            type: 'system',
            title: 'Tagihan Tambahan Klinik Privat dr. Dibya',
            message: '',
            push_body: 'Tagihan Tambahan Klinik Privat dr. Dibya',
            link: '/riwayat-kunjungan.html?tagihan=DRD1&tambahan=12',
            icon: 'fa fa-file-invoice',
            popup_on_open: true,
            send_push: true
        });
    });

    test('an additional bill not yet shown or not confirmed sends nothing', async () => {
        const { autoPay, createPatientNotification } = notifySetup({ rows: [] });
        await expect(autoPay.notifyAdditionalBillConfirmed('DRD1', 12)).resolves.toEqual({ sent: false, reason: 'bill_not_shown' });
        expect(createPatientNotification).not.toHaveBeenCalled();
    });

    test('a failing insert resolves as not sent', async () => {
        const { autoPay } = notifySetup({ created: { success: false } });
        await expect(autoPay.notifyAdditionalBillConfirmed('DRD1', 12)).resolves.toEqual({ sent: false, reason: 'notification_failed' });
    });

    test('a throw resolves as not sent and logs a warning', async () => {
        const { autoPay, logger } = notifySetup({ notifyError: new Error('db down') });
        await expect(autoPay.notifyAdditionalBillConfirmed('DRD1', 12)).resolves.toEqual({ sent: false, reason: 'error' });
        expect(logger.warn).toHaveBeenCalled();
    });
});

describe('ClinicBillAutoPay.payWithSaldo (patient pays from saldo in the portal)', () => {
    const SALDO_USER = { id: null, new_id: null, name: 'Sistem (Saldo)', role: 'system' };
    const SALDO_BODY = { payment_method: 'saldo', notes: 'Dibayar pasien dengan saldo dari portal' };

    test('main bill: system actor "Sistem (Saldo)", full-saldo mode, guard released, billing_updated, no alert', async () => {
        const { autoPay, markMainBillingPaid, accountingGuard, release, realtime } = setup();
        await expect(autoPay.payWithSaldo({ mrId: 'DRD1700' })).resolves.toEqual({ outcome: 'paid' });
        expect(markMainBillingPaid).toHaveBeenCalledWith({ mrId: 'DRD1700', user: SALDO_USER, body: SALDO_BODY, requireFullSaldo: true });
        expect(accountingGuard.acquire).toHaveBeenCalledWith('DRD1700');
        expect(release).toHaveBeenCalledTimes(1);
        expect(billingUpdates(realtime)).toHaveLength(1);
        expect(failedAlerts(realtime)).toHaveLength(0);
    });

    test('additional bill: its own core with the additional id', async () => {
        const markAdditionalBillingPaid = jest.fn(async () => OK);
        const accountingGuard = { acquire: jest.fn(async () => ({ release: jest.fn() })) };
        const realtime = { broadcast: jest.fn() };
        const autoPay = createClinicBillAutoPay({ markAdditionalBillingPaid, accountingGuard, realtime, logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } });
        await expect(autoPay.payWithSaldo({ mrId: 'DRD1700', additionalId: 7 })).resolves.toEqual({ outcome: 'paid' });
        expect(markAdditionalBillingPaid).toHaveBeenCalledWith({ mrId: 'DRD1700', additionalBillingId: 7, user: SALDO_USER, body: SALDO_BODY, requireFullSaldo: true });
        expect(accountingGuard.acquire).toHaveBeenCalledWith('DRD1700', 7);
    });

    test('saldo short is refused with its code and no alert', async () => {
        const { autoPay, realtime } = setup({ results: [{ status: 409, code: 'SALDO_SHORT', body: { success: false } }] });
        await expect(autoPay.payWithSaldo({ mrId: 'DRD1700' })).resolves.toEqual({ outcome: 'refused', code: 'SALDO_SHORT' });
        expect(realtime.broadcast).not.toHaveBeenCalled();
    });

    test('LOCK_BUSY is retried once', async () => {
        const { autoPay, markMainBillingPaid, sleep } = setup({ results: [{ status: 409, code: 'LOCK_BUSY', body: {} }, OK] });
        await expect(autoPay.payWithSaldo({ mrId: 'DRD1700' })).resolves.toEqual({ outcome: 'paid' });
        expect(markMainBillingPaid).toHaveBeenCalledTimes(2);
        expect(sleep).toHaveBeenCalledTimes(1);
    });

    test('a closed day (guard error) is refused with the guard code and the core is never called', async () => {
        const { autoPay, markMainBillingPaid } = setup({ guardError: Object.assign(new Error('closed'), { code: 'SUNDAY_CLINIC_CLOSED' }) });
        await expect(autoPay.payWithSaldo({ mrId: 'DRD1700' })).resolves.toEqual({ outcome: 'refused', code: 'SUNDAY_CLINIC_CLOSED' });
        expect(markMainBillingPaid).not.toHaveBeenCalled();
    });

    test('the core throwing after commit counts as paid when the bill row says paid', async () => {
        const { autoPay, realtime } = setup({ results: [new Error('socket closed')], billStatus: 'paid' });
        await expect(autoPay.payWithSaldo({ mrId: 'DRD1700' })).resolves.toEqual({ outcome: 'paid' });
        expect(billingUpdates(realtime)).toHaveLength(1);
    });
});

describe('ClinicBillAutoPay WhatsApp notice', () => {
    function waSetup({ rows, whatsappNotify = jest.fn() } = {}) {
        const db = { query: jest.fn(async () => [rows]) };
        const createPatientNotification = jest.fn(async () => 1);
        const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
        const autoPay = createClinicBillAutoPay({ db, createPatientNotification, logger, whatsappNotify, realtime: { broadcast: jest.fn() } });
        return { autoPay, whatsappNotify, db };
    }

    test('main bill: whatsappNotify with refId main:<id>', async () => {
        const { autoPay, whatsappNotify, db } = waSetup({ rows: [{ id: 7, patient_id: 'P1' }] });
        await autoPay.notifyBillConfirmed('DRD1');
        expect(whatsappNotify).toHaveBeenCalledWith({
            patientId: 'P1', purpose: 'tagihan_terbit', refType: 'sc_billing', refId: 'main:7'
        });
        expect(db.query.mock.calls[0][0]).toMatch(/SELECT id, patient_id/);
    });

    test('additional bill: refId additional:<id>', async () => {
        const { autoPay, whatsappNotify } = waSetup({ rows: [{ id: 9, patient_id: 'P1' }] });
        await autoPay.notifyAdditionalBillConfirmed('DRD1', 9);
        expect(whatsappNotify).toHaveBeenCalledWith({
            patientId: 'P1', purpose: 'tagihan_terbit', refType: 'sc_additional_billing', refId: 'additional:9'
        });
    });

    test('a bill not shown never calls whatsappNotify', async () => {
        const { autoPay, whatsappNotify } = waSetup({ rows: [] });
        await autoPay.notifyBillConfirmed('DRD1');
        await autoPay.notifyAdditionalBillConfirmed('DRD1', 9);
        expect(whatsappNotify).not.toHaveBeenCalled();
    });

    test('a throwing whatsappNotify does not change the result', async () => {
        const whatsappNotify = jest.fn(() => { throw new Error('wa down'); });
        const { autoPay } = waSetup({ rows: [{ id: 7, patient_id: 'P1' }], whatsappNotify });
        await expect(autoPay.notifyBillConfirmed('DRD1')).resolves.toEqual({ sent: true });
        await expect(autoPay.notifyAdditionalBillConfirmed('DRD1', 9)).resolves.toEqual({ sent: true });
    });
});
