'use strict';

/**
 * Klinik Privat bill paid by Duitku VA: after the paid callback has credited the VA money as
 * live saldo (category 'tagihan'), mark the bill lunas by spending all of the patient's live
 * saldo (markMainBillingPaid with a system actor and requireFullSaldo).
 *
 * Runs after the payment commit (PremiumPaymentService onPrepayPaid) and never throws: when the
 * bill cannot be closed the money stays as saldo and staff get a 'clinic_bill_autopay_failed'
 * alert to mark it lunas at the cashier. Sandbox orders never touch a real bill.
 *
 * The core skips the route middleware, so this path takes the same accounting-date guard as
 * requireOpenAccountingDate and sends the same 'billing_updated' event as the cashier route.
 */

const {
    isClinicBillOrder,
    clinicBillMrId,
    clinicBillAdditionalId,
    billPaidByVa
} = require('../constants/clinicBillPay');
const { parseOrderSnapshot } = require('../constants/checkupPrepayProducts');

const LOCK_BUSY_RETRY_MS = 5000;
// Same action string the cashier route broadcasts (`${req.method} ${req.route.path}`).
const MARK_PAID_ACTION = 'POST /billing/:mrId/mark-paid';
const ADDITIONAL_MARK_PAID_ACTION = 'POST /billing/:mrId/additional/:additionalBillingId/mark-paid';
const DEFAULT_FAILED_REASON = 'Tagihan belum dapat dilunasi otomatis.';

function defaultAccountingGuard() {
    return {
        acquire: (mrId, additionalBillingId = null) => require('./SundayClinicClosingService').acquireSundayClinicAccountingDateGuard(
            require('../db'),
            { mrId, additionalBillingId }
        )
    };
}

async function defaultReadBillStatus(mrId) {
    const [rows] = await require('../db').query(
        'SELECT status FROM sunday_clinic_billings WHERE mr_id = ? LIMIT 1',
        [mrId]
    );
    return rows && rows[0] ? rows[0].status : null;
}

/** Paid times of the bill and of this VA order; either is null when unknown. */
async function defaultReadPaidTimes(mrId, orderRef) {
    const db = require('../db');
    const [bills] = await db.query('SELECT paid_at FROM sunday_clinic_billings WHERE mr_id = ? LIMIT 1', [mrId]);
    const [orders] = await db.query('SELECT paid_at FROM payment_orders WHERE order_ref = ? LIMIT 1', [orderRef]);
    return {
        billPaidAt: bills && bills[0] ? bills[0].paid_at || null : null,
        orderPaidAt: orders && orders[0] ? orders[0].paid_at || null : null
    };
}

async function defaultReadAdditionalStatus(additionalId) {
    const [rows] = await require('../db').query(
        'SELECT status FROM sunday_clinic_additional_billings WHERE id = ? LIMIT 1',
        [additionalId]
    );
    return rows && rows[0] ? rows[0].status : null;
}

/**
 * Paid times and payment method of the additional bill, and paid time of this VA order; each is
 * null when unknown. payment_method is 'cash' | 'debit' | 'transfer' | 'saldo'.
 */
async function defaultReadAdditionalPaidTimes(additionalId, orderRef) {
    const db = require('../db');
    const [bills] = await db.query('SELECT paid_at, payment_method FROM sunday_clinic_additional_billings WHERE id = ? LIMIT 1', [additionalId]);
    const [orders] = await db.query('SELECT paid_at FROM payment_orders WHERE order_ref = ? LIMIT 1', [orderRef]);
    return {
        billPaidAt: bills && bills[0] ? bills[0].paid_at || null : null,
        orderPaidAt: orders && orders[0] ? orders[0].paid_at || null : null,
        paymentMethod: bills && bills[0] ? bills[0].payment_method || null : null
    };
}

const formatThousands = value => String(Math.trunc(Number(value) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

function methodLabel(order) {
    const { PAYMENT_METHODS } = require('../utils/duitku-payment');
    const method = PAYMENT_METHODS[order.payment_method];
    return (method && method.label) || String(order.payment_method || 'VA');
}

function createClinicBillAutoPay({
    markMainBillingPaid = (...args) => require('./sunday-clinic/billing').markMainBillingPaid(...args),
    markAdditionalBillingPaid = (...args) => require('./sunday-clinic/billing').markAdditionalBillingPaid(...args),
    realtime = require('../realtime-sync'),
    logger = require('../utils/logger'),
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    accountingGuard = defaultAccountingGuard(),
    readBillStatus = defaultReadBillStatus,
    readPaidTimes = defaultReadPaidTimes,
    readAdditionalStatus = defaultReadAdditionalStatus,
    readAdditionalPaidTimes = defaultReadAdditionalPaidTimes,
    normalizeMrId = require('./SundayClinicRouteHelpers').normalizeMrId,
    db = null,
    createPatientNotification = (...args) => require('../routes/patient-notifications').createPatientNotification(...args),
    prepay = null
} = {}) {
    function safeBroadcast(event) {
        try {
            realtime.broadcast(event);
        } catch (error) {
            logger.warn('[clinic-bill-autopay] broadcast failed', { type: event.type, error: error && error.message });
        }
    }

    function broadcastBillingUpdated(mrId, action = MARK_PAID_ACTION) {
        safeBroadcast({
            type: 'billing_updated',
            mrId,
            action,
            userId: null,
            timestamp: new Date().toISOString()
        });
    }

    function alertFailed(mrId, orderRef, reason, kind = 'failed') {
        safeBroadcast({
            type: 'clinic_bill_autopay_failed',
            kind,
            mrId,
            orderRef,
            reason: reason || DEFAULT_FAILED_REASON,
            timestamp: new Date().toISOString()
        });
    }

    /** One guarded call of the core. Throws guard errors (tagged) and core errors. */
    async function attempt(target, state) {
        let guard;
        try {
            guard = await target.acquireGuard();
        } catch (error) {
            error.autoPayStage = 'guard';
            throw error;
        }
        try {
            state.coreCalled = true;
            return await target.markPaid();
        } finally {
            try {
                await guard.release();
            } catch (_releaseError) {
                // Releasing the connection also drops the named lock.
            }
        }
    }

    async function run(order) {
        if (!isClinicBillOrder(order)) return { outcome: 'skipped' };
        const orderRef = order.order_ref;
        if (order.gateway_mode !== 'live') {
            logger.info('[clinic-bill-autopay] sandbox bill order, bill left untouched', { order_ref: orderRef });
            return { outcome: 'skipped' };
        }
        const mrId = normalizeMrId(clinicBillMrId(order) || '');
        if (!mrId) {
            logger.warn('[clinic-bill-autopay] bill order without mr_id', { order_ref: orderRef });
            alertFailed(null, orderRef, 'Tagihan untuk pembayaran online ini tidak ditemukan.');
            return { outcome: 'failed', code: 'NOT_FOUND' };
        }

        const label = methodLabel(order);
        const user = { id: null, new_id: null, name: `Sistem (${label})`, role: 'system' };
        const notes = `Lunas otomatis dari VA ${orderRef}`;
        const additionalId = clinicBillAdditionalId(order);
        const target = additionalId
            ? additionalTarget(order, mrId, additionalId, user, notes)
            : mainTarget(mrId, user, notes, label, orderRef);
        const state = { coreCalled: false };

        let result;
        try {
            result = await attempt(target, state);
            if (result && result.code === 'LOCK_BUSY') {
                await sleep(LOCK_BUSY_RETRY_MS);
                result = await attempt(target, state);
            }
        } catch (error) {
            logger.error('[clinic-bill-autopay] auto-lunas threw', {
                order_ref: orderRef,
                mr_id: mrId,
                ...(additionalId ? { additional_billing_id: additionalId } : {}),
                stage: error && error.autoPayStage === 'guard' ? 'guard' : 'core',
                error: error && error.message
            });
            // The core may throw after its transaction committed: trust the bill row.
            let status = null;
            try {
                status = await target.readStatus();
            } catch (readError) {
                logger.warn('[clinic-bill-autopay] bill status re-read failed', { mr_id: mrId, error: readError && readError.message });
            }
            if (status === 'paid') {
                if (state.coreCalled) broadcastBillingUpdated(mrId, target.action);
                return { outcome: 'paid' };
            }
            alertFailed(mrId, orderRef, target.describe(error && error.message));
            return error && error.autoPayStage === 'guard' && error.code
                ? { outcome: 'failed', code: error.code }
                : { outcome: 'failed' };
        }

        if (result && result.status === 200) {
            logger.info('[clinic-bill-autopay] bill marked paid from VA', { order_ref: orderRef, mr_id: mrId, ...(additionalId ? { additional_billing_id: additionalId } : {}) });
            broadcastBillingUpdated(mrId, target.action);
            return { outcome: 'paid' };
        }
        const code = (result && result.code) || undefined;
        if (code === 'ALREADY_PAID') {
            return handleAlreadyPaid(order, mrId, orderRef, code, target);
        }
        const reason = result && result.body && result.body.message;
        logger.warn('[clinic-bill-autopay] bill not marked paid', { order_ref: orderRef, mr_id: mrId, ...(additionalId ? { additional_billing_id: additionalId } : {}), code, reason });
        alertFailed(mrId, orderRef, target.describe(reason));
        return code ? { outcome: 'failed', code } : { outcome: 'failed' };
    }

    /** Main bill: the original path (payment method label, main guard call, main status/paid times). */
    function mainTarget(mrId, user, notes, label, orderRef) {
        const args = {
            mrId,
            user,
            body: { payment_method: `saldo (${label})`, notes },
            requireFullSaldo: true
        };
        return {
            action: MARK_PAID_ACTION,
            acquireGuard: () => accountingGuard.acquire(mrId),
            markPaid: () => markMainBillingPaid(args),
            readStatus: () => readBillStatus(mrId),
            readPaidTimes: () => readPaidTimes(mrId, orderRef),
            // Cashier mark-paid of a main bill always spends all live saldo, VA money included.
            paidByVa: times => billPaidByVa(times.billPaidAt, times.orderPaidAt),
            describe: reason => reason
        };
    }

    /** Additional bill: its own core, guard on its visit date, alerts naming its reference. */
    function additionalTarget(order, mrId, additionalId, user, notes) {
        const snapshot = parseOrderSnapshot(order);
        const reference = (snapshot && typeof snapshot.reference_number === 'string' && snapshot.reference_number)
            || `#${additionalId}`;
        const args = {
            mrId,
            additionalBillingId: additionalId,
            user,
            body: { payment_method: 'saldo', notes },
            requireFullSaldo: true
        };
        return {
            action: ADDITIONAL_MARK_PAID_ACTION,
            acquireGuard: () => accountingGuard.acquire(mrId, additionalId),
            markPaid: () => markAdditionalBillingPaid(args),
            readStatus: () => readAdditionalStatus(additionalId),
            readPaidTimes: () => readAdditionalPaidTimes(additionalId, order.order_ref),
            // An additional bill paid by cash/debit/transfer never touches saldo, so the VA money
            // was used only when the cashier paid it from saldo after the VA landed.
            paidByVa: times => times.paymentMethod === 'saldo' && billPaidByVa(times.billPaidAt, times.orderPaidAt),
            describe: reason => `Tagihan tambahan ${reference}: ${reason || DEFAULT_FAILED_REASON}`
        };
    }

    /**
     * The bill was already lunas when the auto-pay ran. Two cases:
     * - the cashier marked it lunas after the VA money landed, spending that saldo: nothing to do;
     * - the bill was lunas before the VA was paid (cash at the cashier): the VA money stays as
     *   saldo, so staff are told to offer the patient a withdrawal.
     * When the paid times cannot be read, staff are asked to check the saldo instead.
     */
    async function handleAlreadyPaid(order, mrId, orderRef, code, target) {
        const amount = `Rp${formatThousands(order.amount_idr)}`;
        let times = null;
        try {
            times = await target.readPaidTimes();
        } catch (error) {
            logger.warn('[clinic-bill-autopay] paid times re-read failed', { mr_id: mrId, error: error && error.message });
        }
        const known = Boolean(times && times.billPaidAt && times.orderPaidAt);
        if (known && target.paidByVa(times)) {
            logger.info('[clinic-bill-autopay] bill lunas after the VA money landed, saldo already used', { order_ref: orderRef, mr_id: mrId });
            return { outcome: 'skipped', code };
        }
        logger.info('[clinic-bill-autopay] bill already lunas before the VA, money stays as saldo', { order_ref: orderRef, mr_id: mrId, known });
        alertFailed(mrId, orderRef, target.describe(known
            ? `${amount} masuk saldo pasien. Tawarkan pencairan saldo.`
            : `Periksa saldo pasien untuk pembayaran online ${amount}.`), 'already_paid');
        return { outcome: 'skipped', code };
    }

    async function handlePaidOrder(order) {
        try {
            return await run(order);
        } catch (error) {
            // Last resort: run() already guards every step.
            try {
                logger.error('[clinic-bill-autopay] unexpected failure', { error: error && error.message });
            } catch (_logError) {
                // ignore
            }
            return { outcome: 'failed' };
        }
    }

    /**
     * Tells the patient in the portal that her confirmed bill can be paid by VA. Called after the
     * confirm / approve-changes commit; never throws, so the staff response is never affected.
     */
    async function notifyBillConfirmed(mrId) {
        try {
            const database = db || require('../db');
            const [rows] = await database.query(
                `SELECT patient_id FROM sunday_clinic_billings
                  WHERE mr_id = ? AND status = 'confirmed' LIMIT 1`,
                [mrId]
            );
            const bill = rows && rows[0];
            if (!bill || !bill.patient_id) return { sent: false, reason: 'bill_not_confirmed' };
            const service = prepay || require('./CheckupPrepayService').getCheckupPrepayService();
            // Same view the portal shows: amount due after saldo, and whether a VA may be opened.
            const view = await service.getBillForPatient(bill.patient_id, mrId);
            if (!view || !view.va_allowed) {
                return { sent: false, reason: (view && view.va_reason) || 'not_available' };
            }
            const created = await createPatientNotification({
                patient_id: bill.patient_id,
                type: 'system',
                title: 'Tagihan Klinik Privat',
                message: `Sisa tagihan Rp${formatThousands(view.amount_due_idr)}. Bayar sekarang dari portal sebelum meninggalkan klinik.`,
                link: `/bayar-estimasi.html?tagihan=${mrId}`,
                icon: 'fa fa-file-invoice',
                popup_on_open: true,
                send_push: true
            });
            if (created && created.success === false) return { sent: false, reason: 'notification_failed' };
            return { sent: true };
        } catch (error) {
            try {
                logger.warn('[clinic-bill-autopay] bill notification failed', { mr_id: mrId, error: error && error.message });
            } catch (_logError) {
                // ignore
            }
            return { sent: false, reason: 'error' };
        }
    }

    /**
     * Tells the patient in the portal (pop up + push) that an additional bill was confirmed. Sent for
     * every confirmed additional bill: with the VA link when the portal lets her pay it by VA, else
     * pointing to the cashier. Called after the confirm commit; never throws.
     */
    async function notifyAdditionalBillConfirmed(mrId, additionalId) {
        try {
            const database = db || require('../db');
            const [rows] = await database.query(
                `SELECT patient_id FROM sunday_clinic_additional_billings
                  WHERE id = ? AND mr_id = ? AND status = 'confirmed' LIMIT 1`,
                [additionalId, mrId]
            );
            const bill = rows && rows[0];
            if (!bill || !bill.patient_id) return { sent: false, reason: 'bill_not_confirmed' };
            const service = prepay || require('./CheckupPrepayService').getCheckupPrepayService();
            const view = await service.getAdditionalBillForPatient(bill.patient_id, mrId, additionalId);
            if (!view) return { sent: false, reason: 'not_available' };
            const payload = view.va_allowed
                ? {
                    message: `Tagihan tambahan Rp${formatThousands(view.amount_due_idr)}. Bayar dari portal dengan virtual account atau QRIS.`,
                    link: `/bayar-estimasi.html?tagihan=${mrId}&tambahan=${additionalId}`
                }
                : {
                    message: `Tagihan tambahan Rp${formatThousands(view.total_idr)}. Silakan bayar di kasir.`,
                    link: `/riwayat-kunjungan.html?mr=${mrId}`
                };
            const created = await createPatientNotification({
                patient_id: bill.patient_id,
                type: 'system',
                title: 'Tagihan Tambahan Klinik Privat',
                message: payload.message,
                link: payload.link,
                icon: 'fa fa-file-invoice',
                popup_on_open: true,
                send_push: true
            });
            if (created && created.success === false) return { sent: false, reason: 'notification_failed' };
            return { sent: true };
        } catch (error) {
            try {
                logger.warn('[clinic-bill-autopay] additional bill notification failed', {
                    mr_id: mrId,
                    additional_billing_id: additionalId,
                    error: error && error.message
                });
            } catch (_logError) {
                // ignore
            }
            return { sent: false, reason: 'error' };
        }
    }

    return { handlePaidOrder, notifyBillConfirmed, notifyAdditionalBillConfirmed };
}

let defaultInstance = null;
function getClinicBillAutoPay() {
    if (!defaultInstance) defaultInstance = createClinicBillAutoPay();
    return defaultInstance;
}

module.exports = {
    createClinicBillAutoPay,
    getClinicBillAutoPay,
    LOCK_BUSY_RETRY_MS
};
