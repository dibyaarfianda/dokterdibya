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

const { isClinicBillOrder, clinicBillMrId } = require('../constants/clinicBillPay');

const LOCK_BUSY_RETRY_MS = 5000;
// Same action string the cashier route broadcasts (`${req.method} ${req.route.path}`).
const MARK_PAID_ACTION = 'POST /billing/:mrId/mark-paid';

function defaultAccountingGuard() {
    return {
        acquire: mrId => require('./SundayClinicClosingService').acquireSundayClinicAccountingDateGuard(
            require('../db'),
            { mrId, additionalBillingId: null }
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

const formatThousands = value => String(Math.trunc(Number(value) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

function methodLabel(order) {
    const { PAYMENT_METHODS } = require('../utils/duitku-payment');
    const method = PAYMENT_METHODS[order.payment_method];
    return (method && method.label) || String(order.payment_method || 'VA');
}

function createClinicBillAutoPay({
    markMainBillingPaid = (...args) => require('./sunday-clinic/billing').markMainBillingPaid(...args),
    realtime = require('../realtime-sync'),
    logger = require('../utils/logger'),
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    accountingGuard = defaultAccountingGuard(),
    readBillStatus = defaultReadBillStatus,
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

    function broadcastBillingUpdated(mrId) {
        safeBroadcast({
            type: 'billing_updated',
            mrId,
            action: MARK_PAID_ACTION,
            userId: null,
            timestamp: new Date().toISOString()
        });
    }

    function alertFailed(mrId, orderRef, reason) {
        safeBroadcast({
            type: 'clinic_bill_autopay_failed',
            mrId,
            orderRef,
            reason: reason || 'Tagihan belum dapat dilunasi otomatis.',
            timestamp: new Date().toISOString()
        });
    }

    /** One guarded call of the core. Throws guard errors (tagged) and core errors. */
    async function attempt(mrId, args, state) {
        let guard;
        try {
            guard = await accountingGuard.acquire(mrId);
        } catch (error) {
            error.autoPayStage = 'guard';
            throw error;
        }
        try {
            state.coreCalled = true;
            return await markMainBillingPaid(args);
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
            alertFailed(null, orderRef, 'Tagihan untuk pembayaran VA ini tidak ditemukan.');
            return { outcome: 'failed', code: 'NOT_FOUND' };
        }

        const label = methodLabel(order);
        const args = {
            mrId,
            user: { id: null, new_id: null, name: `Sistem (${label})`, role: 'system' },
            body: { payment_method: `saldo (${label})`, notes: `Lunas otomatis dari VA ${orderRef}` },
            requireFullSaldo: true
        };
        const state = { coreCalled: false };

        let result;
        try {
            result = await attempt(mrId, args, state);
            if (result && result.code === 'LOCK_BUSY') {
                await sleep(LOCK_BUSY_RETRY_MS);
                result = await attempt(mrId, args, state);
            }
        } catch (error) {
            logger.error('[clinic-bill-autopay] auto-lunas threw', {
                order_ref: orderRef,
                mr_id: mrId,
                stage: error && error.autoPayStage === 'guard' ? 'guard' : 'core',
                error: error && error.message
            });
            // The core may throw after its transaction committed: trust the bill row.
            let status = null;
            try {
                status = await readBillStatus(mrId);
            } catch (readError) {
                logger.warn('[clinic-bill-autopay] bill status re-read failed', { mr_id: mrId, error: readError && readError.message });
            }
            if (status === 'paid') {
                if (state.coreCalled) broadcastBillingUpdated(mrId);
                return { outcome: 'paid' };
            }
            alertFailed(mrId, orderRef, error && error.message);
            return error && error.autoPayStage === 'guard' && error.code
                ? { outcome: 'failed', code: error.code }
                : { outcome: 'failed' };
        }

        if (result && result.status === 200) {
            logger.info('[clinic-bill-autopay] bill marked paid from VA', { order_ref: orderRef, mr_id: mrId });
            broadcastBillingUpdated(mrId);
            return { outcome: 'paid' };
        }
        const code = (result && result.code) || undefined;
        if (code === 'ALREADY_PAID') {
            // Cashier marked it paid first (or a repeated callback): the VA money stays as saldo,
            // and staff are told so they can offer the patient a withdrawal.
            logger.info('[clinic-bill-autopay] bill already paid, VA money stays as saldo', { order_ref: orderRef, mr_id: mrId });
            alertFailed(mrId, orderRef,
                `Tagihan sudah lunas sebelumnya; pembayaran VA Rp${formatThousands(order.amount_idr)} masuk saldo pasien. Tawarkan pencairan saldo.`);
            return { outcome: 'skipped', code };
        }
        const reason = result && result.body && result.body.message;
        logger.warn('[clinic-bill-autopay] bill not marked paid', { order_ref: orderRef, mr_id: mrId, code, reason });
        alertFailed(mrId, orderRef, reason);
        return code ? { outcome: 'failed', code } : { outcome: 'failed' };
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

    return { handlePaidOrder, notifyBillConfirmed };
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
