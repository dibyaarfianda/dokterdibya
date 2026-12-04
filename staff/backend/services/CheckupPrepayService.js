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
const { toPublicEstimate } = require('./CheckupEstimateService');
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
    const saldoCategory = topup
        ? TOPUP_CATEGORY
        : (snapshot && typeof snapshot.category === 'string' && snapshot.category)
            || productCategory(order.product_code)
            || order.product_code;
    const label = orderLabel(order);
    const amount = Number(order.amount_idr);
    const fee = topup && Number.isInteger(snapshot.fee_charged_idr) && snapshot.fee_charged_idr > 0 ? snapshot.fee_charged_idr : 0;
    return {
        order_ref: order.order_ref,
        kind: topup ? 'topup' : 'package',
        product: order.product_code,
        category: saldoCategory,
        category_label: label,
        saldo_label: topup ? saldoCategoryLabel(TOPUP_CATEGORY) : (CONSULTATION_CATEGORIES[saldoCategory] || label),
        amount_idr: amount,
        // What lands in saldo: the top-up amount without the payment fee; a package credits what was paid.
        credit_idr: topup ? topupCredit(order) : amount,
        fee_charged_idr: fee,
        payment_method: order.payment_method,
        method_label: method.label || order.payment_method,
        method_type: method.type || null,
        gateway_mode: order.gateway_mode || null,
        status: order.status,
        va_number: order.va_number || null,
        qr_string: order.qr_string || null,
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
    uuid = () => crypto.randomUUID()
}) {
    // `methods` labels any order (also one paid with a method switched off later);
    // `enabledMethods()` is what a patient may pick now (DUITKU_DISABLED_METHODS).
    const methods = duitku.PAYMENT_METHODS;
    const enabledMethods = () => (typeof duitku.enabledPaymentMethods === 'function' ? duitku.enabledPaymentMethods() : methods);
    const environment = () => env || process.env;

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

    function paymentMethodList() {
        return Object.entries(enabledMethods()).map(([key, method]) => ({ key, label: method.label, type: method.type }));
    }

    // `category` is the prepay product code (constants/checkupPrepayProducts.js), e.g. 'obstetri' or
    // 'obstetri_usg4d'; the field keeps its old name so existing clients and links stay valid.
    async function createOrder({ patient, category, paymentMethod }) {
        const method = Object.prototype.hasOwnProperty.call(enabledMethods(), paymentMethod) ? methods[paymentMethod] : null;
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
        const expiryMinutes = method.type === 'qris' ? QRIS_EXPIRY_MINUTES : VA_EXPIRY_MINUTES;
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
        const method = Object.prototype.hasOwnProperty.call(enabledMethods(), paymentMethod) ? methods[paymentMethod] : null;
        if (!method) throw new PremiumError('INVALID_METHOD', 'Metode pembayaran tidak valid', 400);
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
        const expiryMinutes = method.type === 'qris' ? QRIS_EXPIRY_MINUTES : VA_EXPIRY_MINUTES;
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

        const portalOrigin = String(environment().PATIENT_PORTAL_ORIGIN || DEFAULT_PORTAL_ORIGIN).replace(/\/+$/, '');
        let transaction;
        try {
            transaction = await duitku.createTransaction({
                orderRef,
                amount: total,
                methodCode: method.code,
                productDetails: TOPUP_PRODUCT_DETAILS,
                email: patient.email || environment().DUITKU_FALLBACK_EMAIL || FALLBACK_EMAIL,
                customerName: patient.name,
                phone: patient.phone,
                expiryMinutes,
                returnUrl: `${portalOrigin}/bayar-estimasi.html?isi=1&order=${encodeURIComponent(orderRef)}`
            });
        } catch (error) {
            await db.query("UPDATE payment_orders SET status = 'failed' WHERE order_ref = ? AND status = 'pending'", [orderRef]);
            await recordEvent(orderRef, patient.id, 'order_failed', { message: error.message });
            logger.error('[CheckupPrepay] Gateway refused top-up order', { orderRef, message: error.message });
            throw new PremiumError('GATEWAY_ERROR', 'Gagal membuat pembayaran. Silakan coba lagi.', 502);
        }

        await db.query(
            `UPDATE payment_orders
                SET gateway_reference = ?, va_number = ?, qr_string = ?, payment_url = ?
              WHERE order_ref = ?`,
            [transaction.reference, transaction.vaNumber, transaction.qrString, transaction.paymentUrl, orderRef]
        );
        await recordEvent(orderRef, patient.id, 'order_created', {
            order_type: ORDER_TYPE, category: TOPUP_CATEGORY, product: TOPUP_PRODUCT_CODE, method: paymentMethod,
            amount: total, credit_idr: amountIdr, fee_idr: fee, gateway_mode: availability.mode
        });

        const [created] = await db.query('SELECT * FROM payment_orders WHERE order_ref = ? LIMIT 1', [orderRef]);
        return toPublicOrder(created[0], methods);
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
            payment_methods: paymentMethodList()
        };
    }

    return {
        getAvailability,
        getTopupAvailability,
        getTopupFees,
        createOrder,
        createTopupOrder,
        getOrderForPatient,
        getStatus,
        paymentMethodList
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
