'use strict';

/**
 * Optional prepayment ("bayar di muka") of the estimated cost of one Klinik Privat visit,
 * through Duitku QRIS or virtual account. A paid order becomes patient credit (saldo) for its
 * category through PatientCreditLedger; Tahap 2 deducts that credit from the visit bill.
 *
 * Who may pay (read on every request):
 *  - gateway not configured          -> nobody
 *  - sandbox (DUITKU_PRODUCTION != true) -> only active review accounts (payment-gateway reviewers)
 *  - production                      -> everybody, but only once CHECKUP_PREPAY_LIVE=true, which is
 *                                       switched on after Tahap 2 (automatic deduction) ships
 *
 * The amount always comes from CheckupEstimateService (live tindakan prices), never from the
 * request. Orders live in payment_orders with order_type 'checkup_prepay'; callbacks and
 * reconciliation are handled by PremiumPaymentService, which calls the ledger when one is paid.
 */

const crypto = require('crypto');
const {
    PremiumError,
    QRIS_EXPIRY_MINUTES,
    VA_EXPIRY_MINUTES,
    MAX_PENDING_ORDERS_PER_PATIENT,
    FALLBACK_EMAIL
} = require('./PremiumPaymentService');
const { CONSULTATION_CATEGORIES } = require('../constants/consultationCategories');
const { isPackageCodeFormat, productCategory, orderLabel, parseOrderSnapshot } = require('../constants/checkupPrepayProducts');
const { publicPaymentUrl } = require('../utils/duitku-payment');
const { toPublicEstimate } = require('./CheckupEstimateService');
const { PORTAL_VISIBLE_SQL, portalVisibleSql } = require('../constants/clinicBillPortal');
const {
    TOPUP_PRODUCT_CODE,
    TOPUP_CATEGORY,
    TOPUP_MIN_IDR,
    TOPUP_STEP_IDR,
    TOPUP_MAX_BALANCE_IDR,
    isTopupOrder,
    topupCredit,
    saldoCategoryLabel
} = require('../constants/saldoTopup');

const {
    BILL_PRODUCT_CODE,
    BILL_CATEGORY,
    BILL_EXPIRY_MINUTES,
    BILL_MIN_IDR,
    isClinicBillOrder,
    clinicBillMrId,
    clinicBillAdditionalId,
    isSameClinicBill
} = require('../constants/clinicBillPay');

const ORDER_TYPE = 'checkup_prepay';
const ORDER_PREFIX = 'DPK-';
const DEFAULT_PORTAL_ORIGIN = 'https://sisiwanita.id';
const MS_PER_MINUTE = 60 * 1000;
const TOPUP_PRODUCT_DETAILS = 'Isi saldo Klinik Privat';

function formatRupiah(amount) {
    return `Rp${String(Math.max(0, Math.trunc(amount))).replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

function positiveIntegerOrZero(value) {
    const number = Math.trunc(Number(value) || 0);
    return number > 0 ? number : 0;
}

function toPublicOrder(order, methods) {
    if (!order) return null;
    const method = methods[order.payment_method] || {};
    const snapshot = parseOrderSnapshot(order);
    const topup = isTopupOrder(order);
    const bill = isClinicBillOrder(order);
    const saldoCategory = topup
        ? TOPUP_CATEGORY
        : bill
            ? BILL_CATEGORY
            : (snapshot && typeof snapshot.category === 'string' && snapshot.category)
            || productCategory(order.product_code)
            || order.product_code;
    const label = orderLabel(order);
    const amount = Number(order.amount_idr);
    const fee = topup && Number.isInteger(snapshot.fee_charged_idr) && snapshot.fee_charged_idr > 0 ? snapshot.fee_charged_idr : 0;
    return {
        order_ref: order.order_ref,
        kind: bill ? 'clinic_bill' : (topup ? 'topup' : 'package'),
        ...(bill ? { mr_id: clinicBillMrId(order) } : {}),
        product: order.product_code,
        category: saldoCategory,
        category_label: label,
        saldo_label: topup ? saldoCategoryLabel(TOPUP_CATEGORY) : (CONSULTATION_CATEGORIES[saldoCategory] || label),
        amount_idr: amount,
        // What lands in saldo: the top-up amount without the payment fee; a package or bill VA credits what was paid.
        credit_idr: topup ? topupCredit(order) : amount,
        fee_charged_idr: fee,
        payment_method: order.payment_method,
        method_label: method.label || order.payment_method,
        method_type: method.type || null,
        // ATM Bersama: { code, bank } of the transfer target, so the portal shows interbank steps.
        method_interbank: method.interbank || null,
        gateway_mode: order.gateway_mode || null,
        status: order.status,
        va_number: order.va_number || null,
        qr_string: order.qr_string || null,
        // OVO only: Duitku's page where the patient pays.
        payment_url: publicPaymentUrl(order, method),
        expires_at: order.expires_at,
        paid_at: order.paid_at || null
    };
}

function createCheckupPrepayService({
    db,
    duitku,
    estimates,
    reviewAccounts,
    ledger,
    logger,
    env = null,
    clock = () => new Date(),
    uuid = () => crypto.randomUUID(),
    // (executor, {additionalBillingId}) -> throws code SUNDAY_CLINIC_CLOSED when that visit day is closed.
    assertAccountingDateOpen = null,
    // () -> ClinicBillAutoPay instance (payWithSaldo); lazy so the service loads without the billing module.
    clinicBillAutoPay = () => require('./ClinicBillAutoPay').getClinicBillAutoPay(),
    // Socket event to the staff panel; lazy so the service loads without the realtime module.
    broadcast = event => require('../realtime-sync').broadcast(event)
}) {
    // The cashier card follows the patient's choice: tell an open Private Clinic billing page to reload.
    // Never throws (the patient's request must not fail because the socket did).
    function notifyStaffBillChoice(mrId) {
        try {
            broadcast({ type: 'billing_updated', mrId: String(mrId || '').toUpperCase(), action: 'patient_payment_choice', userId: null, timestamp: clock().toISOString() });
        } catch (error) {
            logger.warn('[CheckupPrepay] Staff bill refresh broadcast failed', { mrId, message: error && error.message });
        }
    }

    // `methods` labels any order (also one paid with a method switched off later);
    // `enabledMethods(patientId)` is what this patient may pick now (DUITKU_DISABLED_METHODS, OVO pilot).
    const methods = duitku.PAYMENT_METHODS;
    const enabledMethods = patientId => (typeof duitku.enabledPaymentMethods === 'function' ? duitku.enabledPaymentMethods(patientId) : methods);
    const environment = () => env || process.env;
    const portalOrigin = () => String(environment().PATIENT_PORTAL_ORIGIN || DEFAULT_PORTAL_ORIGIN).replace(/\/+$/, '');

    async function recordEvent(orderRef, patientId, eventType, detail) {
        try {
            await db.query(
                'INSERT INTO premium_payment_events (order_ref, patient_id, event_type, detail) VALUES (?, ?, ?, ?)',
                [orderRef || null, patientId || null, eventType, detail ? JSON.stringify(detail).substring(0, 4000) : null]
            );
        } catch (error) {
            logger.error('[CheckupPrepay] Failed to write payment event', { eventType, orderRef, message: error.message });
        }
    }

    /** @returns {Promise<{available:boolean, mode:?('sandbox'|'live'), reason:?string}>} */
    async function getAvailability(patientId) {
        if (!duitku.isConfigured()) return { available: false, mode: null, reason: 'gateway_not_configured' };
        if (duitku.isProduction()) {
            return environment().CHECKUP_PREPAY_LIVE === 'true'
                ? { available: true, mode: 'live', reason: null }
                : { available: false, mode: 'live', reason: 'not_open_yet' };
        }
        // Sandbox: no real money, so only reviewers may go through checkout. Missing dependency = closed.
        const reviewer = reviewAccounts ? await reviewAccounts.isActiveReviewPatient(patientId) : false;
        return reviewer
            ? { available: true, mode: 'sandbox', reason: null }
            : { available: false, mode: 'sandbox', reason: 'review_only' };
    }

    function paymentMethodList(patientId) {
        return Object.entries(enabledMethods(patientId)).map(([key, method]) => ({ key, label: method.label, type: method.type }));
    }

    // Klinik Privat bills accept every enabled method, QRIS included (Boss decision 2026-12-10; it was VA only
    // since 2026-12-05). The clinic pays the Duitku fee either way (flat for VA, a percentage for QRIS).
    function billPaymentMethodList(patientId) {
        return paymentMethodList(patientId);
    }

    /** A bill order lives 180 minutes by VA; QRIS and OVO keep their usual 60-minute expiry. */
    function billExpiryMinutes(method) {
        return method.type === 'va' ? BILL_EXPIRY_MINUTES : QRIS_EXPIRY_MINUTES;
    }

    // `category` is the prepay product code (constants/checkupPrepayProducts.js), e.g. 'obstetri' or
    // 'obstetri_usg4d'; the field keeps its old name so existing clients and links stay valid.
    async function createOrder({ patient, category, paymentMethod }) {
        const method = Object.prototype.hasOwnProperty.call(enabledMethods(patient.id), paymentMethod) ? methods[paymentMethod] : null;
        if (!method) throw new PremiumError('INVALID_METHOD', 'Metode pembayaran tidak valid', 400);
        if (!isPackageCodeFormat(category)) throw new PremiumError('INVALID_CATEGORY', 'Kategori kunjungan tidak valid', 400);
        // 'isi_saldo' is reserved for free-amount top-ups (createTopupOrder); never a package.
        if (category === TOPUP_PRODUCT_CODE) throw new PremiumError('INVALID_CATEGORY', 'Kategori kunjungan tidak valid', 400);

        const availability = await getAvailability(patient.id);
        if (!availability.available) {
            if (availability.reason === 'gateway_not_configured') {
                throw new PremiumError('GATEWAY_NOT_CONFIGURED', 'Pembayaran belum tersedia. Silakan coba lagi nanti.', 503);
            }
            throw new PremiumError('PREPAY_NOT_AVAILABLE', 'Pembayaran di muka segera tersedia.', 403);
        }

        const estimate = await estimates.pricePackageByCode(category);
        if (!estimate || !estimate.ready || estimate.is_active === false) {
            throw new PremiumError('PACKAGE_UNAVAILABLE', 'Paket tidak tersedia', 404);
        }
        const amount = estimate.amount_idr;
        const now = clock();

        // Tapping "bayar" twice must not create two invoices; a price change does need a new one.
        const [openOrders] = await db.query(
            `SELECT * FROM payment_orders
              WHERE patient_id = ? AND status = 'pending' AND expires_at > ?
              ORDER BY created_at DESC`,
            [patient.id, now]
        );
        const reusable = openOrders.find(order => order.order_type === ORDER_TYPE
            && order.product_code === category
            && order.payment_method === paymentMethod
            && Number(order.amount_idr) === amount
            && order.gateway_mode === availability.mode);
        if (reusable) return toPublicOrder(reusable, methods);
        if (openOrders.length >= MAX_PENDING_ORDERS_PER_PATIENT) {
            throw new PremiumError('TOO_MANY_PENDING', 'Masih ada beberapa pembayaran yang belum selesai. Selesaikan atau tunggu sampai kedaluwarsa.', 429);
        }

        const orderRef = `${ORDER_PREFIX}${uuid()}`;
        const expiryMinutes = method.type === 'va' ? VA_EXPIRY_MINUTES : QRIS_EXPIRY_MINUTES;
        const expiresAt = new Date(now.getTime() + expiryMinutes * MS_PER_MINUTE);
        const snapshot = {
            package_code: estimate.code,
            package_name: estimate.name,
            category: estimate.category,
            items: estimate.items,
            amount_idr: amount,
            priced_at: now
        };

        // Insert before calling Duitku so a callback can always find the order.
        await db.query(
            `INSERT INTO payment_orders
                (order_ref, order_type, product_code, patient_id, amount_idr, payment_method, gateway_mode, status, expires_at, item_snapshot)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
            [orderRef, ORDER_TYPE, category, patient.id, amount, paymentMethod, availability.mode, expiresAt, JSON.stringify(snapshot).substring(0, 60000)]
        );

        const portalOrigin = String(environment().PATIENT_PORTAL_ORIGIN || DEFAULT_PORTAL_ORIGIN).replace(/\/+$/, '');
        let transaction;
        try {
            transaction = await duitku.createTransaction({
                orderRef,
                amount,
                methodCode: method.code,
                productDetails: `Estimasi kunjungan Klinik Privat - ${estimate.name}`,
                email: patient.email || environment().DUITKU_FALLBACK_EMAIL || FALLBACK_EMAIL,
                customerName: patient.name,
                phone: patient.phone,
                expiryMinutes,
                returnUrl: `${portalOrigin}/bayar-estimasi.html?order=${encodeURIComponent(orderRef)}`
            });
        } catch (error) {
            await db.query("UPDATE payment_orders SET status = 'failed' WHERE order_ref = ? AND status = 'pending'", [orderRef]);
            await recordEvent(orderRef, patient.id, 'order_failed', { message: error.message });
            logger.error('[CheckupPrepay] Gateway refused order', { orderRef, message: error.message });
            throw new PremiumError('GATEWAY_ERROR', 'Gagal membuat pembayaran. Silakan coba lagi.', 502);
        }

        await db.query(
            `UPDATE payment_orders
                SET gateway_reference = ?, va_number = ?, qr_string = ?, payment_url = ?
              WHERE order_ref = ?`,
            [transaction.reference, transaction.vaNumber, transaction.qrString, transaction.paymentUrl, orderRef]
        );
        await recordEvent(orderRef, patient.id, 'order_created', {
            order_type: ORDER_TYPE, category: estimate.category, product: category, method: paymentMethod, amount, gateway_mode: availability.mode
        });

        const [created] = await db.query('SELECT * FROM payment_orders WHERE order_ref = ? LIMIT 1', [orderRef]);
        return toPublicOrder(created[0], methods);
    }

    /**
     * Top-up is open when packages are (getAvailability) and, in production, CHECKUP_TOPUP_LIVE=true.
     * Sandbox follows the package rule (review accounts only).
     */
    function topupGate(availability) {
        if (!availability.available) return availability;
        if (availability.mode === 'live' && environment().CHECKUP_TOPUP_LIVE !== 'true') {
            return { available: false, mode: 'live', reason: 'topup_not_open_yet' };
        }
        return availability;
    }

    async function getTopupAvailability(patientId) {
        return topupGate(await getAvailability(patientId));
    }

    /** Fee per enabled method, priced at the minimum top-up (fees are flat per method today). */
    async function getTopupFees() {
        const fees = await duitku.getPaymentFees(TOPUP_MIN_IDR);
        return Object.entries(enabledMethods())
            .filter(([, method]) => method.type !== 'ewallet')
            .map(([key, method]) => ({ key, label: method.label, type: method.type, fee_idr: fees ? fees[method.code] : undefined }))
            .filter(item => Number.isInteger(item.fee_idr) && item.fee_idr > 0);
    }

    // Only top-ups of the current gateway mode count: saldo is counted live-only, sandbox is separate.
    function openTopupCredit(openOrders, mode) {
        return openOrders
            .filter(order => order.order_type === ORDER_TYPE && isTopupOrder(order) && order.gateway_mode === mode)
            .reduce((sum, order) => sum + (topupCredit(order) || 0), 0);
    }

    function liveSaldoTotal(balances) {
        return (balances || []).reduce((sum, row) => sum + positiveIntegerOrZero(row.balance_idr), 0);
    }

    async function lookupTopupFee(amount, method) {
        let fees;
        try {
            fees = await duitku.getPaymentFees(amount);
        } catch (error) {
            logger.error('[CheckupPrepay] Fee lookup failed', { message: error.message });
            fees = null;
        }
        const fee = fees ? fees[method.code] : undefined;
        if (!Number.isInteger(fee) || fee <= 0) {
            throw new PremiumError('FEE_UNAVAILABLE', 'Biaya pembayaran belum dapat dihitung. Silakan coba lagi.', 503);
        }
        return fee;
    }

    /**
     * Free-amount saldo top-up. The patient pays amount + the Duitku fee of the chosen method; only
     * `amountIdr` lands in saldo (category isi_saldo). Live saldo (held saldo included) plus open
     * top-ups may not exceed TOPUP_MAX_BALANCE_IDR; checked under lockLiveBalances in one
     * transaction with the INSERT so two checkouts at once cannot both pass.
     */
    async function createTopupOrder({ patient, amountIdr, paymentMethod }) {
        const method = Object.prototype.hasOwnProperty.call(enabledMethods(patient.id), paymentMethod) ? methods[paymentMethod] : null;
        // No e-wallet here: the fee preview (getTopupFees) assumes a flat fee.
        if (!method || method.type === 'ewallet') throw new PremiumError('INVALID_METHOD', 'Metode pembayaran tidak valid', 400);
        if (typeof amountIdr !== 'number' || !Number.isInteger(amountIdr)
            || amountIdr < TOPUP_MIN_IDR || amountIdr % TOPUP_STEP_IDR !== 0) {
            throw new PremiumError('INVALID_AMOUNT', 'Nominal isi saldo minimal Rp50.000, kelipatan Rp1.000.', 400);
        }

        const availability = topupGate(await getAvailability(patient.id));
        if (!availability.available) {
            if (availability.reason === 'gateway_not_configured') {
                throw new PremiumError('GATEWAY_NOT_CONFIGURED', 'Pembayaran belum tersedia. Silakan coba lagi nanti.', 503);
            }
            throw new PremiumError('TOPUP_NOT_AVAILABLE', 'Isi saldo belum tersedia.', 403);
        }

        const fee = await lookupTopupFee(amountIdr, method);
        const total = amountIdr + fee;
        const now = clock();
        const orderRef = `${ORDER_PREFIX}${uuid()}`;
        const expiryMinutes = method.type === 'va' ? VA_EXPIRY_MINUTES : QRIS_EXPIRY_MINUTES;
        const expiresAt = new Date(now.getTime() + expiryMinutes * MS_PER_MINUTE);
        const snapshot = {
            kind: 'topup',
            category: TOPUP_CATEGORY,
            credit_idr: amountIdr,
            fee_charged_idr: fee,
            method: paymentMethod,
            priced_at: now
        };

        const connection = await db.getConnection();
        let reusable = null;
        try {
            await connection.beginTransaction();
            // Lock first: the sum below must not race another checkout or a saldo spend of this patient.
            // Order: ledger rows (the documented lock order of every saldo path), then the patient row.
            // The patient row lock is what serializes two first-ever top-ups: with no live ledger rows
            // FOR UPDATE only takes gap locks, which do not conflict with each other.
            const balances = await ledger.lockLiveBalances(connection, patient.id);
            const [patientRows] = await connection.query('SELECT id FROM patients WHERE id = ? FOR UPDATE', [patient.id]);
            if (!patientRows || patientRows.length !== 1) {
                throw new PremiumError('PATIENT_NOT_FOUND', 'Data pasien tidak ditemukan.', 404);
            }
            const [openOrders] = await connection.query(
                `SELECT * FROM payment_orders
                  WHERE patient_id = ? AND status = 'pending' AND expires_at > ?
                  ORDER BY created_at DESC`,
                [patient.id, now]
            );
            reusable = openOrders.find(order => order.order_type === ORDER_TYPE
                && isTopupOrder(order)
                && topupCredit(order) === amountIdr
                && order.payment_method === paymentMethod
                && Number(order.amount_idr) === total
                && order.gateway_mode === availability.mode) || null;
            if (!reusable) {
                if (openOrders.length >= MAX_PENDING_ORDERS_PER_PATIENT) {
                    throw new PremiumError('TOO_MANY_PENDING', 'Masih ada beberapa pembayaran yang belum selesai. Selesaikan atau tunggu sampai kedaluwarsa.', 429);
                }
                const room = Math.max(0, TOPUP_MAX_BALANCE_IDR - liveSaldoTotal(balances) - openTopupCredit(openOrders, availability.mode));
                if (amountIdr > room) {
                    throw new PremiumError('SALDO_CAP', `Saldo maksimal ${formatRupiah(TOPUP_MAX_BALANCE_IDR)}. Anda masih dapat mengisi ${formatRupiah(room)}.`, 409);
                }
                // Insert before calling Duitku so a callback can always find the order.
                await connection.query(
                    `INSERT INTO payment_orders
                        (order_ref, order_type, product_code, patient_id, amount_idr, payment_method, gateway_mode, status, expires_at, item_snapshot)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
                    [orderRef, ORDER_TYPE, TOPUP_PRODUCT_CODE, patient.id, total, paymentMethod, availability.mode, expiresAt, JSON.stringify(snapshot)]
                );
            }
            await connection.commit();
        } catch (error) {
            try { await connection.rollback(); } catch (rollbackError) {
                logger.error('[CheckupPrepay] Top-up rollback failed', { message: rollbackError.message });
            }
            throw error;
        } finally {
            connection.release();
        }
        if (reusable) return toPublicOrder(reusable, methods);

        return submitGatewayOrder({
            orderRef,
            patient,
            amount: total,
            method,
            paymentMethod,
            productDetails: TOPUP_PRODUCT_DETAILS,
            returnUrl: `${portalOrigin()}/bayar-estimasi.html?isi=1&order=${encodeURIComponent(orderRef)}`,
            expiryMinutes,
            refusedLogLabel: '[CheckupPrepay] Gateway refused top-up order',
            eventDetail: { category: TOPUP_CATEGORY, product: TOPUP_PRODUCT_CODE, credit_idr: amountIdr, fee_idr: fee, gateway_mode: availability.mode }
        });
    }

    /**
     * Tail shared by top-up and bill orders: the order row already exists (inserted before the call so a
     * callback can always find it); call Duitku, mark the row failed on refusal, store the VA/QR, log, return.
     */
    async function submitGatewayOrder({ orderRef, patient, amount, method, paymentMethod, productDetails, returnUrl, expiryMinutes, refusedLogLabel, eventDetail }) {
        let transaction;
        try {
            transaction = await duitku.createTransaction({
                orderRef,
                amount,
                methodCode: method.code,
                productDetails,
                email: patient.email || environment().DUITKU_FALLBACK_EMAIL || FALLBACK_EMAIL,
                customerName: patient.name,
                phone: patient.phone,
                expiryMinutes,
                returnUrl
            });
        } catch (error) {
            await db.query("UPDATE payment_orders SET status = 'failed' WHERE order_ref = ? AND status = 'pending'", [orderRef]);
            await recordEvent(orderRef, patient.id, 'order_failed', { message: error.message });
            logger.error(refusedLogLabel, { orderRef, message: error.message });
            throw new PremiumError('GATEWAY_ERROR', 'Gagal membuat pembayaran. Silakan coba lagi.', 502);
        }

        await db.query(
            `UPDATE payment_orders
                SET gateway_reference = ?, va_number = ?, qr_string = ?, payment_url = ?
              WHERE order_ref = ?`,
            [transaction.reference, transaction.vaNumber, transaction.qrString, transaction.paymentUrl, orderRef]
        );
        await recordEvent(orderRef, patient.id, 'order_created', { order_type: ORDER_TYPE, method: paymentMethod, amount, ...eventDetail });

        const [created] = await db.query('SELECT * FROM payment_orders WHERE order_ref = ? LIMIT 1', [orderRef]);
        return toPublicOrder(created[0], methods);
    }

    /**
     * Paying a confirmed Klinik Privat bill by VA is open when packages are (getAvailability) and, in
     * production, CLINIC_BILL_PAY_LIVE=true; CLINIC_BILL_PAY_PATIENTS (comma-separated patient ids)
     * limits the live rollout to a pilot list. Sandbox follows the package rule (review accounts only).
     */
    async function getBillPayAvailability(patientId) {
        const availability = await getAvailability(patientId);
        if (!availability.available || availability.mode !== 'live') return availability;
        const env = environment();
        if (env.CLINIC_BILL_PAY_LIVE !== 'true') return { available: false, mode: 'live', reason: 'bill_pay_not_open_yet' };
        const pilot = String(env.CLINIC_BILL_PAY_PATIENTS || '').split(',').map(id => id.trim()).filter(Boolean);
        if (pilot.length && !pilot.includes(String(patientId))) return { available: false, mode: 'live', reason: 'bill_pay_pilot_only' };
        return availability;
    }

    const SALDO_PAY_CHANGED_MESSAGE = 'Saldo Anda berubah. Muat ulang tagihan.';
    const SALDO_PAY_CASHIER_MESSAGE = 'Tagihan ini tidak dapat dibayar dengan saldo sekarang. Silakan ke kasir.';

    const BILL_NOT_PAYABLE_MESSAGES = {
        paid: 'Tagihan ini sudah lunas. Terima kasih.',
        pending_changes: 'Tagihan sedang diperbarui. Silakan tanyakan ke kasir.',
        covered_by_saldo: 'Saldo Anda cukup untuk tagihan ini.',
        below_minimum: 'Sisa tagihan di bawah Rp10.000. Silakan bayar di kasir.',
        not_available: 'Pembayaran tagihan dari portal belum tersedia. Silakan bayar di kasir.',
        not_confirmed: 'Tagihan tambahan belum dikonfirmasi.',
        day_closed: 'Silakan bayar di kasir.',
        other_bill_va_open: 'Selesaikan dulu pembayaran tagihan sebelumnya.'
    };

    const BILL_VA_OPEN_MESSAGE = BILL_NOT_PAYABLE_MESSAGES.other_bill_va_open;
    const SETTLED_BILL_STATUSES = ['paid', 'cancelled'];

    /**
     * Status of the bill an open bill order targets: the additional bill by id, else the newest main bill of
     * its mr_id (this patient). Null when the row is gone.
     */
    async function targetBillStatus(executor, order) {
        const additionalId = clinicBillAdditionalId(order);
        const [rows] = additionalId
            ? await executor.query(
                'SELECT status FROM sunday_clinic_additional_billings WHERE id = ? AND patient_id = ? LIMIT 1',
                [additionalId, order.patient_id]
            )
            : await executor.query(
                'SELECT status FROM sunday_clinic_billings WHERE mr_id = ? AND patient_id = ? ORDER BY created_at DESC LIMIT 1',
                [clinicBillMrId(order), order.patient_id]
            );
        return rows && rows[0] ? rows[0].status : null;
    }

    /**
     * Open bill orders that still block another bill VA: their own bill is not lunas or cancelled yet. An open
     * VA whose bill was already settled (e.g. paid at the cashier) can only land as saldo, so it no longer
     * competes for the same saldo and never blocks.
     */
    async function blockingBillOrders(executor, orders) {
        const blocking = [];
        for (const order of orders) {
            if (!SETTLED_BILL_STATUSES.includes(await targetBillStatus(executor, order))) blocking.push(order);
        }
        return blocking;
    }

    /** True when an open (unexpired, current gateway mode) VA of another bill of this patient still blocks this bill. */
    async function otherBillVaOpen(orderRows, mrId, additionalId, availability) {
        const now = clock();
        const others = (orderRows || []).filter(order => order.status === 'pending'
            && new Date(order.expires_at) > now
            && isClinicBillOrder(order)
            && (!availability.mode || order.gateway_mode === availability.mode)
            && !isSameClinicBill(order, mrId, additionalId));
        if (!others.length) return false;
        return (await blockingBillOrders(db, others)).length > 0;
    }

    function accountingGuard() {
        return assertAccountingDateOpen
            || require('./SundayClinicClosingService').assertSundayClinicAccountingDateOpen;
    }

    /** Live saldo the patient can spend now: live balances minus saldo held by an open withdrawal request. Plain reads. */
    async function usableLiveSaldo(patientId) {
        const live = liveSaldoTotal(await ledger.getLiveBalances(db, patientId));
        const hold = live > 0 ? await ledger.getPendingRefundHold(db, patientId) : 0;
        return Math.max(0, live - positiveIntegerOrZero(hold));
    }

    async function findBillRow(patientId, mrId) {
        const [rows] = await db.query(
            `SELECT id, mr_id, patient_id, total, status, pending_changes, paid_at, portal_shown_at, patient_cash_chosen_at
               FROM sunday_clinic_billings
              WHERE mr_id = ? AND patient_id = ? AND status IN ('confirmed', 'paid') AND ${PORTAL_VISIBLE_SQL}
              ORDER BY created_at DESC LIMIT 1`,
            [mrId, patientId]
        );
        if (!rows || !rows.length) throw new PremiumError('BILL_NOT_FOUND', 'Tagihan tidak ditemukan', 404);
        return rows[0];
    }

    // Bill totals may hold cents (R2): the patient pays whole rupiah, so the total is rounded up first.
    function billAmounts(row, usable) {
        const total = Math.ceil(Number(row.total) || 0);
        const saldoUsed = Math.min(total, usable);
        return { total, saldoUsed, amountDue: Math.max(0, total - usable) };
    }

    function billVaReason(row, availability, amountDue) {
        if (row.status === 'paid') return 'paid';
        if (row.pending_changes) return 'pending_changes';
        if (!availability.available) return 'not_available';
        if (amountDue <= 0) return 'covered_by_saldo';
        if (amountDue < BILL_MIN_IDR) return 'below_minimum';
        return null;
    }

    async function loadBillOrders(patientId) {
        const [orderRows] = await db.query(
            `SELECT * FROM payment_orders
              WHERE patient_id = ? AND order_type = ? AND product_code = ?
              ORDER BY created_at DESC LIMIT 50`,
            [patientId, ORDER_TYPE, BILL_PRODUCT_CODE]
        );
        return orderRows || [];
    }

    /** Newest open (unexpired, current gateway mode) and newest paid order of one bill: (mr_id, additional id or null). */
    function pickBillOrders(orderRows, mrId, additionalId, availability) {
        const billOrders = (orderRows || []).filter(order => isSameClinicBill(order, mrId, additionalId));
        const now = clock();
        const open = billOrders.find(order => order.status === 'pending' && new Date(order.expires_at) > now
            && (!availability.mode || order.gateway_mode === availability.mode));
        const paid = billOrders.find(order => order.status === 'paid');
        return { open, paid };
    }

    /**
     * Inside the bill checkout transaction: lock the patient row, then allow one open bill VA per patient.
     * An open bill order (this gateway mode) for the same bill is returned for reuse; one for any other
     * bill (main or additional, any visit) is a 409, since both would spend the same saldo and the second
     * auto lunas would fail. Otherwise the pending cap is checked and the new order inserted.
     */
    async function insertBillOrderLocked({ patient, availability, mrId, additionalId, billRowId, orderRef, amountDue, paymentMethod, expiresAt, snapshot, rollbackLogLabel }) {
        const now = clock();
        const connection = await db.getConnection();
        let reusable = null;
        try {
            await connection.beginTransaction();
            // The patient row lock serializes two checkouts at once, so the cap and the reuse check cannot race.
            const [patientRows] = await connection.query('SELECT id FROM patients WHERE id = ? FOR UPDATE', [patient.id]);
            if (!patientRows || patientRows.length !== 1) {
                throw new PremiumError('PATIENT_NOT_FOUND', 'Data pasien tidak ditemukan.', 404);
            }
            const [openOrders] = await connection.query(
                `SELECT * FROM payment_orders
                  WHERE patient_id = ? AND status = 'pending' AND expires_at > ?
                  ORDER BY created_at DESC`,
                [patient.id, now]
            );
            const openBillOrders = openOrders.filter(order => order.order_type === ORDER_TYPE
                && isClinicBillOrder(order)
                && order.gateway_mode === availability.mode);
            // Same bill: returned as it is, whatever method or amount was asked, so a second VA is never created.
            reusable = openBillOrders.find(order => isSameClinicBill(order, mrId, additionalId)) || null;
            if (!reusable) {
                if ((await blockingBillOrders(connection, openBillOrders)).length) throw new PremiumError('BILL_VA_OPEN', BILL_VA_OPEN_MESSAGE, 409);
                if (openOrders.length >= MAX_PENDING_ORDERS_PER_PATIENT) {
                    throw new PremiumError('TOO_MANY_PENDING', 'Masih ada beberapa pembayaran yang belum selesai. Selesaikan atau tunggu sampai kedaluwarsa.', 429);
                }
                // Insert before calling Duitku so a callback can always find the order.
                await connection.query(
                    `INSERT INTO payment_orders
                        (order_ref, order_type, product_code, patient_id, amount_idr, payment_method, gateway_mode, status, expires_at, item_snapshot)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
                    [orderRef, ORDER_TYPE, BILL_PRODUCT_CODE, patient.id, amountDue, paymentMethod, availability.mode, expiresAt, JSON.stringify(snapshot)]
                );
            }
            // Latest choice wins: paying online for this bill (new order or the open one reused) withdraws an
            // earlier 'pay cash' choice. Guarded by the row id, so the bill row is only locked when there is a choice to clear.
            if (additionalId) {
                await connection.query('UPDATE sunday_clinic_additional_billings SET patient_cash_chosen_at = NULL WHERE id = ? AND patient_id = ? AND patient_cash_chosen_at IS NOT NULL', [additionalId, patient.id]);
            } else {
                await connection.query('UPDATE sunday_clinic_billings SET patient_cash_chosen_at = NULL WHERE id = ? AND patient_id = ? AND patient_cash_chosen_at IS NOT NULL', [billRowId, patient.id]);
            }
            await connection.commit();
        } catch (error) {
            try { await connection.rollback(); } catch (rollbackError) {
                logger.error(rollbackLogLabel, { message: rollbackError.message });
            }
            throw error;
        } finally {
            connection.release();
        }
        return reusable;
    }

    async function getBillForPatient(patientId, mrId) {
        const row = await findBillRow(patientId, mrId);
        const availability = await getBillPayAvailability(patientId);
        const [items] = await db.query(
            'SELECT item_name, quantity, total FROM sunday_clinic_billing_items WHERE billing_id = ? ORDER BY id',
            [row.id]
        );
        const { total, saldoUsed, amountDue } = billAmounts(row, await usableLiveSaldo(patientId));
        let reason = billVaReason(row, availability, amountDue);

        const orderRows = await loadBillOrders(patientId);
        // Main bill only: an additional bill order of the same visit belongs to that additional bill.
        const { open, paid } = pickBillOrders(orderRows, row.mr_id, null, availability);
        // Another bill's open VA would make checkout a 409 BILL_VA_OPEN: say so instead of offering the VA.
        if (reason === null && !open && await otherBillVaOpen(orderRows, row.mr_id, null, availability)) {
            reason = 'other_bill_va_open';
        }

        return {
            mr_id: row.mr_id,
            status: row.status,
            // When the bill was marked lunas (null while unpaid); the portal compares it with paid_order.paid_at.
            paid_at: row.status === 'paid' ? (row.paid_at || null) : null,
            portal_shown_at: row.portal_shown_at || null,
            cash_chosen_at: row.patient_cash_chosen_at || null,
            total_idr: total,
            items: (items || []).map(item => ({
                name: item.item_name,
                quantity: Number(item.quantity) || 0,
                total_idr: Math.ceil(Number(item.total) || 0)
            })),
            saldo_used_idr: saldoUsed,
            amount_due_idr: amountDue,
            pending_changes: Boolean(row.pending_changes),
            va_allowed: reason === null,
            va_reason: reason,
            open_order: toPublicOrder(open, methods),
            paid_order: toPublicOrder(paid, methods)
        };
    }

    /**
     * VA or QRIS for a confirmed bill: the patient pays bill total minus usable live saldo; the money lands as
     * saldo (category 'tagihan') and a later step marks the bill paid. No fee is added; fee_idr is left
     * to the callback. The pending cap is shared with packages and top-ups, counted under the patient row lock.
     * One open bill VA per patient (insertBillOrderLocked): another bill's open VA is a 409 BILL_VA_OPEN.
     */
    async function createBillOrder({ patient, mrId, paymentMethod }) {
        const method = Object.prototype.hasOwnProperty.call(enabledMethods(patient.id), paymentMethod) ? methods[paymentMethod] : null;
        if (!method) throw new PremiumError('INVALID_METHOD', 'Metode pembayaran tidak valid', 400);

        const availability = await getBillPayAvailability(patient.id);
        if (!availability.available) {
            if (availability.reason === 'gateway_not_configured') {
                throw new PremiumError('GATEWAY_NOT_CONFIGURED', 'Pembayaran belum tersedia. Silakan coba lagi nanti.', 503);
            }
            throw new PremiumError('BILL_PAY_NOT_AVAILABLE', BILL_NOT_PAYABLE_MESSAGES.not_available, 403);
        }

        const row = await findBillRow(patient.id, mrId);
        const { total, saldoUsed, amountDue } = billAmounts(row, await usableLiveSaldo(patient.id));
        const reason = billVaReason(row, availability, amountDue);
        if (reason) throw new PremiumError('BILL_NOT_PAYABLE', BILL_NOT_PAYABLE_MESSAGES[reason], 409);

        const now = clock();
        const orderRef = `${ORDER_PREFIX}${uuid()}`;
        const expiresAt = new Date(now.getTime() + billExpiryMinutes(method) * MS_PER_MINUTE);
        const snapshot = {
            kind: 'clinic_bill',
            billing_id: row.id,
            mr_id: row.mr_id,
            credit_idr: amountDue,
            bill_total_idr: total,
            saldo_used_idr: saldoUsed
        };

        const reusable = await insertBillOrderLocked({
            patient, availability, mrId: row.mr_id, additionalId: null, billRowId: row.id, orderRef, amountDue, paymentMethod, expiresAt, snapshot,
            rollbackLogLabel: '[CheckupPrepay] Bill order rollback failed'
        });
        if (reusable) return toPublicOrder(reusable, methods);

        return submitGatewayOrder({
            orderRef,
            patient,
            amount: amountDue,
            method,
            paymentMethod,
            productDetails: `Tagihan Klinik Privat ${row.mr_id}`,
            returnUrl: `${portalOrigin()}/bayar-estimasi.html?tagihan=${encodeURIComponent(row.mr_id)}&order=${encodeURIComponent(orderRef)}`,
            expiryMinutes: billExpiryMinutes(method),
            refusedLogLabel: '[CheckupPrepay] Gateway refused bill order',
            eventDetail: { category: BILL_CATEGORY, product: BILL_PRODUCT_CODE, mr_id: row.mr_id, credit_idr: amountDue, gateway_mode: availability.mode }
        });
    }

    function parseAdditionalId(value) {
        const id = Number(value);
        return Number.isInteger(id) && id > 0 ? id : null;
    }

    /** Confirmed/paid/cancelled additional bill of this patient and visit (drafts are hidden), with its main bill status. */
    async function findAdditionalBillRow(patientId, mrId, additionalId) {
        const id = parseAdditionalId(additionalId);
        if (!id) throw new PremiumError('BILL_NOT_FOUND', 'Tagihan tidak ditemukan', 404);
        const [rows] = await db.query(
            `SELECT ab.id, ab.parent_billing_id, ab.mr_id, ab.patient_id, ab.reference_number, ab.total, ab.status, ab.paid_at, ab.payment_method,
                    ab.portal_shown_at, ab.patient_cash_chosen_at, b.status AS parent_status
               FROM sunday_clinic_additional_billings ab
               LEFT JOIN sunday_clinic_billings b ON b.id = ab.parent_billing_id
              WHERE ab.id = ? AND ab.mr_id = ? AND ab.patient_id = ? AND ab.status IN ('confirmed', 'paid', 'cancelled')
                AND ${portalVisibleSql('ab')}
              LIMIT 1`,
            [id, mrId, patientId]
        );
        if (!rows || !rows.length) throw new PremiumError('BILL_NOT_FOUND', 'Tagihan tidak ditemukan', 404);
        return { ...rows[0], id: Number(rows[0].id) };
    }

    /**
     * True when the additional bill's visit day is closed (mark-paid would be refused, so the VA is hidden).
     * `strict`: checkout lets any other guard error (closing schema missing, DB error) propagate so no order is
     * made; the read view treats it as closed (logged) so the page still loads and sends the patient to the cashier.
     */
    async function isAdditionalDayClosed(additionalId, { strict }) {
        try {
            await accountingGuard()(db, { additionalBillingId: additionalId });
            return false;
        } catch (error) {
            if (error && error.code === 'SUNDAY_CLINIC_CLOSED') return true;
            if (strict) throw error;
            logger.warn('[CheckupPrepay] Additional bill closing check failed; VA hidden', { additionalId, code: error && error.code, message: error && error.message });
            return true;
        }
    }

    /**
     * Not-payable reason of an additional bill, in the order the patient should see it. The main bill must be
     * paid (an additional bill only exists after that; anything else goes to the cashier as 'not_available').
     * The closing check runs only when the bill could otherwise be paid.
     */
    async function additionalVaReason(row, availability, amountDue, { strict }) {
        if (row.status === 'paid') return 'paid';
        if (row.status !== 'confirmed') return 'not_confirmed';
        if (await isAdditionalDayClosed(row.id, { strict })) return 'day_closed';
        if (!availability.available || row.parent_status !== 'paid') return 'not_available';
        if (amountDue <= 0) return 'covered_by_saldo';
        if (amountDue < BILL_MIN_IDR) return 'below_minimum';
        return null;
    }

    /**
     * Amounts of an additional bill. Confirmed: preview like the main bill (ceil(total) − usable live saldo).
     * Paid: saldo actually used comes from its ledger usage rows, nothing is due. Cancelled: nothing used or due.
     */
    async function additionalAmounts(row, patientId) {
        const total = Math.ceil(Number(row.total) || 0);
        if (row.status === 'paid') {
            const usage = await ledger.getUsageForAdditionalBillings(db, [row.id]);
            const entry = usage && usage.get(String(row.id));
            return { total, saldoUsed: entry ? positiveIntegerOrZero(entry.used_idr) : 0, amountDue: 0 };
        }
        if (row.status !== 'confirmed') return { total, saldoUsed: 0, amountDue: 0 };
        return billAmounts(row, await usableLiveSaldo(patientId));
    }

    async function getAdditionalBillForPatient(patientId, mrId, additionalId) {
        const row = await findAdditionalBillRow(patientId, mrId, additionalId);
        const availability = await getBillPayAvailability(patientId);
        const [items] = await db.query(
            'SELECT item_name, quantity, price, total FROM sunday_clinic_additional_billing_items WHERE additional_billing_id = ? ORDER BY id',
            [row.id]
        );
        const { total, saldoUsed, amountDue } = await additionalAmounts(row, patientId);
        let reason = await additionalVaReason(row, availability, amountDue, { strict: false });
        const orderRows = await loadBillOrders(patientId);
        const { open, paid } = pickBillOrders(orderRows, row.mr_id, row.id, availability);
        if (reason === null && !open && await otherBillVaOpen(orderRows, row.mr_id, row.id, availability)) {
            reason = 'other_bill_va_open';
        }

        return {
            mr_id: row.mr_id,
            additional_billing_id: row.id,
            reference_number: row.reference_number,
            status: row.status,
            paid_at: row.status === 'paid' ? (row.paid_at || null) : null,
            payment_method: row.status === 'paid' ? (row.payment_method || null) : null,
            portal_shown_at: row.portal_shown_at || null,
            cash_chosen_at: row.patient_cash_chosen_at || null,
            total_idr: total,
            items: (items || []).map(item => ({
                name: item.item_name,
                quantity: Number(item.quantity) || 0,
                price_idr: Math.ceil(Number(item.price) || 0),
                total_idr: Math.ceil(Number(item.total) || 0)
            })),
            saldo_used_idr: saldoUsed,
            amount_due_idr: amountDue,
            va_allowed: reason === null,
            va_reason: reason,
            open_order: toPublicOrder(open, methods),
            paid_order: toPublicOrder(paid, methods)
        };
    }

    /**
     * VA for a confirmed additional bill, same rules as createBillOrder (gate, VA or QRIS, no fee, minimum, expiry,
     * pending cap, one open bill VA per patient). The snapshot names the additional bill so the paid callback
     * marks that bill, not the main one.
     */
    async function createAdditionalBillOrder({ patient, mrId, additionalId, paymentMethod }) {
        const method = Object.prototype.hasOwnProperty.call(enabledMethods(patient.id), paymentMethod) ? methods[paymentMethod] : null;
        if (!method) throw new PremiumError('INVALID_METHOD', 'Metode pembayaran tidak valid', 400);

        const availability = await getBillPayAvailability(patient.id);
        if (!availability.available) {
            if (availability.reason === 'gateway_not_configured') {
                throw new PremiumError('GATEWAY_NOT_CONFIGURED', 'Pembayaran belum tersedia. Silakan coba lagi nanti.', 503);
            }
            throw new PremiumError('BILL_PAY_NOT_AVAILABLE', BILL_NOT_PAYABLE_MESSAGES.not_available, 403);
        }

        const row = await findAdditionalBillRow(patient.id, mrId, additionalId);
        const { total, saldoUsed, amountDue } = await additionalAmounts(row, patient.id);
        const reason = await additionalVaReason(row, availability, amountDue, { strict: true });
        if (reason) throw new PremiumError('BILL_NOT_PAYABLE', BILL_NOT_PAYABLE_MESSAGES[reason], 409);

        const now = clock();
        const orderRef = `${ORDER_PREFIX}${uuid()}`;
        const expiresAt = new Date(now.getTime() + billExpiryMinutes(method) * MS_PER_MINUTE);
        const snapshot = {
            kind: 'clinic_bill',
            billing_id: Number(row.parent_billing_id),
            additional_billing_id: row.id,
            reference_number: row.reference_number,
            mr_id: row.mr_id,
            credit_idr: amountDue,
            bill_total_idr: total,
            saldo_used_idr: saldoUsed
        };

        const reusable = await insertBillOrderLocked({
            patient, availability, mrId: row.mr_id, additionalId: row.id, orderRef, amountDue, paymentMethod, expiresAt, snapshot,
            rollbackLogLabel: '[CheckupPrepay] Additional bill order rollback failed'
        });
        if (reusable) return toPublicOrder(reusable, methods);

        return submitGatewayOrder({
            orderRef,
            patient,
            amount: amountDue,
            method,
            paymentMethod,
            productDetails: `Tagihan tambahan ${row.reference_number}`,
            returnUrl: `${portalOrigin()}/bayar-estimasi.html?tagihan=${encodeURIComponent(row.mr_id)}&tambahan=${row.id}&order=${encodeURIComponent(orderRef)}`,
            expiryMinutes: billExpiryMinutes(method),
            refusedLogLabel: '[CheckupPrepay] Gateway refused additional bill order',
            eventDetail: {
                category: BILL_CATEGORY, product: BILL_PRODUCT_CODE, mr_id: row.mr_id, additional_billing_id: row.id,
                credit_idr: amountDue, gateway_mode: availability.mode
            }
        });
    }

    /**
     * The patient says she will pay this bill at the cashier. Only a visible, confirmed bill with something due;
     * repeat calls keep the first time. An open online order is returned (not cancelled: Duitku cannot cancel it)
     * so the portal can warn. Creating a new online order later clears the choice (insertBillOrderLocked).
     */
    async function chooseCash({ patientId, mrId, additionalId = null }) {
        const isAdditional = additionalId !== null && additionalId !== undefined;
        const row = isAdditional
            ? await findAdditionalBillRow(patientId, mrId, additionalId)
            : await findBillRow(patientId, mrId);
        if (row.status === 'cancelled') throw new PremiumError('BILL_NOT_FOUND', 'Tagihan tidak ditemukan', 404);
        if (row.status === 'paid') throw new PremiumError('BILL_NOT_PAYABLE', 'Tagihan ini sudah lunas.', 409);
        const { amountDue } = isAdditional
            ? await additionalAmounts(row, patientId)
            : billAmounts(row, await usableLiveSaldo(patientId));
        if (amountDue <= 0) throw new PremiumError('BILL_NOT_PAYABLE', 'Tidak ada yang perlu dibayar.', 409);

        await db.query(
            isAdditional
                ? "UPDATE sunday_clinic_additional_billings SET patient_cash_chosen_at = COALESCE(patient_cash_chosen_at, NOW()) WHERE id = ? AND patient_id = ? AND status = 'confirmed'"
                : "UPDATE sunday_clinic_billings SET patient_cash_chosen_at = COALESCE(patient_cash_chosen_at, NOW()) WHERE id = ? AND patient_id = ? AND status = 'confirmed'",
            [row.id, patientId]
        );
        const fresh = isAdditional
            ? await findAdditionalBillRow(patientId, mrId, additionalId)
            : await findBillRow(patientId, mrId);
        const availability = await getBillPayAvailability(patientId);
        const { open } = pickBillOrders(await loadBillOrders(patientId), row.mr_id, isAdditional ? row.id : null, availability);
        return { cash_chosen_at: fresh.patient_cash_chosen_at || null, open_order: toPublicOrder(open, methods) };
    }

    /**
     * The patient pays a bill her usable live saldo fully covers, from the portal: "Bayar dengan saldo".
     * The bill is marked lunas at once through the system path (ClinicBillAutoPay.payWithSaldo). Saldo that
     * changed (withdrawal hold, another bill paid) is a 409 SALDO_CHANGED; a closed visit day sends her to the cashier.
     */
    async function payBillWithSaldo({ patientId, mrId, additionalId = null }) {
        const isAdditional = additionalId !== null && additionalId !== undefined;
        const row = isAdditional
            ? await findAdditionalBillRow(patientId, mrId, additionalId)
            : await findBillRow(patientId, mrId);
        if (row.status === 'cancelled') throw new PremiumError('BILL_NOT_FOUND', 'Tagihan tidak ditemukan', 404);
        if (row.status === 'paid') throw new PremiumError('BILL_NOT_PAYABLE', 'Tagihan ini sudah lunas.', 409);
        if (!isAdditional && row.pending_changes) {
            throw new PremiumError('BILL_NOT_PAYABLE', BILL_NOT_PAYABLE_MESSAGES.pending_changes, 409);
        }
        if (isAdditional && row.parent_status !== 'paid') {
            throw new PremiumError('BILL_NOT_PAYABLE', SALDO_PAY_CASHIER_MESSAGE, 409);
        }
        const { total, amountDue } = isAdditional
            ? await additionalAmounts(row, patientId)
            : billAmounts(row, await usableLiveSaldo(patientId));
        if (total <= 0 || amountDue > 0) throw new PremiumError('SALDO_CHANGED', SALDO_PAY_CHANGED_MESSAGE, 409);

        const result = await clinicBillAutoPay().payWithSaldo({ mrId: row.mr_id, additionalId: isAdditional ? row.id : null });
        if (result && result.outcome === 'paid') return { paid: true };
        const code = result && result.code;
        if (code === 'ALREADY_PAID') throw new PremiumError('BILL_NOT_PAYABLE', 'Tagihan ini sudah lunas.', 409);
        if (['SALDO_SHORT', 'INSUFFICIENT_SALDO', 'SALDO_CHANGED'].includes(code)) {
            throw new PremiumError('SALDO_CHANGED', SALDO_PAY_CHANGED_MESSAGE, 409);
        }
        logger.warn('[CheckupPrepay] Saldo payment refused', { patientId, mrId: row.mr_id, additionalId: isAdditional ? row.id : null, code });
        throw new PremiumError('BILL_NOT_PAYABLE', SALDO_PAY_CASHIER_MESSAGE, 409);
    }

    async function getOrderForPatient(patientId, orderRef) {
        const [rows] = await db.query(
            'SELECT * FROM payment_orders WHERE order_ref = ? AND patient_id = ? AND order_type = ? LIMIT 1',
            [orderRef, patientId, ORDER_TYPE]
        );
        return toPublicOrder(rows[0], methods);
    }

    async function getStatus(patientId) {
        const availability = await getAvailability(patientId);
        const priced = await estimates.priceAll();
        const balances = await ledger.getBalances(patientId, { db });
        // Tahap 3: saldo under a pending withdrawal request is held (plain read: display only).
        const live = balances
            .filter(row => row.gateway_mode === 'live')
            .reduce((sum, row) => sum + Math.max(0, Math.trunc(Number(row.balance_idr) || 0)), 0);
        const hold = live > 0 ? await ledger.getPendingRefundHold(db, patientId) : 0;
        // "Saldo Deposit" menu: shown to whoever can pay now or already has any saldo history.
        const saldoMenuVisible = Boolean(availability.available)
            || balances.length > 0
            || await ledger.hasSaldoHistory(db, patientId);
        const [orders] = await db.query(
            'SELECT * FROM payment_orders WHERE patient_id = ? AND order_type = ? ORDER BY created_at DESC LIMIT 5',
            [patientId, ORDER_TYPE]
        );
        // Top-up room: live saldo (held included) and open top-ups count; plain read, display only.
        const [openOrders] = await db.query(
            `SELECT * FROM payment_orders
              WHERE patient_id = ? AND status = 'pending' AND expires_at > ?
              ORDER BY created_at DESC`,
            [patientId, clock()]
        );
        const topupAvailability = topupGate(availability);
        return {
            availability,
            topup: {
                available: Boolean(topupAvailability.available),
                reason: topupAvailability.reason || null,
                min_idr: TOPUP_MIN_IDR,
                step_idr: TOPUP_STEP_IDR,
                max_balance_idr: TOPUP_MAX_BALANCE_IDR,
                room_idr: Math.max(0, TOPUP_MAX_BALANCE_IDR - live - openTopupCredit(openOrders, availability.mode))
            },
            // Not-ready packages (drafts, broken items) are hidden from patients.
            estimates: priced.packages.filter(item => item.ready).map(toPublicEstimate),
            balances: balances.map(row => ({
                ...row,
                category_label: saldoCategoryLabel(row.category)
            })),
            available_idr: Math.max(0, live - hold),
            saldo_menu_visible: saldoMenuVisible,
            orders: orders.map(order => toPublicOrder(order, methods)),
            payment_methods: paymentMethodList(patientId)
        };
    }

    return {
        getAvailability,
        getTopupAvailability,
        getTopupFees,
        createOrder,
        createTopupOrder,
        getBillPayAvailability,
        getBillForPatient,
        createBillOrder: async args => {
            const order = await createBillOrder(args);
            notifyStaffBillChoice(args && args.mrId);
            return order;
        },
        getAdditionalBillForPatient,
        createAdditionalBillOrder: async args => {
            const order = await createAdditionalBillOrder(args);
            notifyStaffBillChoice(args && args.mrId);
            return order;
        },
        chooseCash: async args => {
            const result = await chooseCash(args);
            notifyStaffBillChoice(args && args.mrId);
            return result;
        },
        payBillWithSaldo,
        usableLiveSaldo,
        billAmounts,
        getOrderForPatient,
        getStatus,
        paymentMethodList,
        billPaymentMethodList
    };
}

let defaultService = null;
function getCheckupPrepayService() {
    if (!defaultService) {
        defaultService = createCheckupPrepayService({
            db: require('../db'),
            duitku: require('../utils/duitku-payment'),
            estimates: require('./CheckupEstimateService').getCheckupEstimateService(),
            reviewAccounts: require('./PatientReviewAccountService').getPatientReviewAccountService(),
            ledger: require('./PatientCreditLedger'),
            logger: require('../utils/logger')
        });
    }
    return defaultService;
}

module.exports = {
    ORDER_TYPE,
    ORDER_PREFIX,
    toPublicOrder,
    createCheckupPrepayService,
    getCheckupPrepayService
};
