/**
 * Patient Billing Routes
 * Patient-facing endpoints for viewing billings and making online payments
 * Trial mode: Currently limited to specific patients
 */

const express = require('express');
const router = express.Router();
const db = require('../db');
const logger = require('../utils/logger');
const { sendSuccess, sendError } = require('../utils/response');
const { verifyPatientToken } = require('../middleware/auth');
const xenditPayment = require('../utils/xendit-payment');
const { handlePaymentSuccess, reservePaymentAttempt } = require('./billing-payment');
const patientActivityLogger = require('../services/patientActivityLogger');
const realtimeSync = require('../realtime-sync');
const {
    acquireSundayClinicAccountingDateGuard
} = require('../services/SundayClinicClosingService');

// All routes require patient authentication
router.use(verifyPatientToken);

function broadcastAccountingRefresh(mrId, reason, paymentId) {
    if (!realtimeSync || typeof realtimeSync.broadcast !== 'function') return;
    realtimeSync.broadcast({
        type: 'billing_updated',
        mrId,
        reason,
        paymentId,
        timestamp: new Date().toISOString()
    });
}

async function requireOpenAccountingDate(req, res, next) {
    try {
        const guard = await acquireSundayClinicAccountingDateGuard(db, {
            billingId: Number.parseInt(req.params.billingId, 10),
            patientId: req.user.id
        });
        let released = false;
        const releaseOnce = () => {
            if (released) return;
            released = true;
            Promise.resolve(guard.release()).catch(() => {});
        };
        res.once('finish', releaseOnce);
        res.once('close', releaseOnce);
        next();
    } catch (error) {
        next(error);
    }
}

/**
 * GET /my-bills
 * List patient's billings (confirmed + paid only)
 */
router.get('/my-bills', async (req, res) => {
    const patientId = req.user.id;

    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');

        const [billings] = await db.query(`
            SELECT b.id, b.mr_id, b.patient_id, b.total, b.status,
                   b.confirmed_at, b.created_at, b.cancellation_reason, b.cancelled_at, b.cancelled_by_name,
                   p.full_name as patient_name,
                   tp.status as payment_status
            FROM sunday_clinic_billings b
            JOIN patients p ON p.id = b.patient_id
            LEFT JOIN tagihan_payments tp ON tp.billing_id = b.id
                AND tp.id = (SELECT MAX(tp2.id) FROM tagihan_payments tp2 WHERE tp2.billing_id = b.id)
            WHERE b.patient_id = ?
              AND b.status IN ('confirmed', 'paid', 'cancelled')
            ORDER BY b.created_at DESC
        `, [patientId]);

        return sendSuccess(res, billings);

    } catch (error) {
        logger.error('[PatientBilling] List bills failed', {
            patientId,
            error: error.message
        });
        return sendError(res, 'Gagal mengambil daftar tagihan', 500);
    }
});

/**
 * GET /:billingId/details
 * Get billing detail with items
 */
router.get('/:billingId/details', async (req, res) => {
    const patientId = req.user.id;
    const billingId = parseInt(req.params.billingId);

    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');

        // Get billing (verify ownership)
        const [[billing]] = await db.query(`
            SELECT b.id, b.mr_id, b.patient_id, b.total, b.status,
                   b.confirmed_at, b.created_at, b.cancellation_reason, b.cancelled_at, b.cancelled_by_name,
                   p.full_name as patient_name
            FROM sunday_clinic_billings b
            JOIN patients p ON p.id = b.patient_id
            WHERE b.id = ? AND b.patient_id = ?
        `, [billingId, patientId]);

        if (!billing) {
            return sendError(res, 'Tagihan tidak ditemukan', 404);
        }

        // Get billing items
        const [items] = await db.query(`
            SELECT item_type, item_name, quantity
            FROM sunday_clinic_billing_items
            WHERE billing_id = ?
            ORDER BY item_type, item_name
        `, [billingId]);

        return sendSuccess(res, {
            billing,
            items
        });

    } catch (error) {
        logger.error('[PatientBilling] Get details failed', {
            patientId,
            billingId,
            error: error.message
        });
        return sendError(res, 'Gagal mengambil detail tagihan', 500);
    }
});

/**
 * POST /:billingId/create-payment
 * Create a new QRIS or VA payment
 */
router.post('/:billingId/create-payment', requireOpenAccountingDate, async (req, res) => {
    return sendError(res, xenditPayment.XENDIT_RETIRED_MESSAGE, 410);
    // eslint-disable-next-line no-unreachable
    const patientId = req.user.id;
    const billingId = parseInt(req.params.billingId);
    const { payment_method } = req.body;

    try {
        // Validate payment method (QRIS + VA only, no credit card)
        const validMethods = ['qris', 'va_bca', 'va_bni', 'va_bri', 'va_mandiri'];
        if (!payment_method || !validMethods.includes(payment_method)) {
            return sendError(res, 'Metode pembayaran tidak valid', 400);
        }

        if (!xenditPayment.isConfigured()) {
            return sendError(res, 'Payment gateway belum dikonfigurasi', 503);
        }

        // Get billing (verify ownership + status)
        const [[billing]] = await db.query(`
            SELECT b.id, b.mr_id, b.patient_id, b.total, b.status,
                   p.full_name as patient_name
            FROM sunday_clinic_billings b
            JOIN patients p ON p.id = b.patient_id
            WHERE b.id = ? AND b.patient_id = ?
        `, [billingId, patientId]);

        if (!billing) {
            return sendError(res, 'Tagihan tidak ditemukan', 404);
        }

        if (billing.status !== 'confirmed') {
            return sendError(res, 'Tagihan belum dikonfirmasi atau sudah dibayar', 400);
        }

        // Check for existing pending payment
        const [[existingPayment]] = await db.query(`
            SELECT id, payment_method, status, expires_at
            FROM tagihan_payments
            WHERE billing_id = ? AND status = 'pending' AND expires_at > NOW()
            ORDER BY created_at DESC LIMIT 1
        `, [billingId]);

        if (existingPayment) {
            return sendError(res,
                'Sudah ada pembayaran yang sedang diproses. Tunggu hingga kadaluarsa atau gunakan yang ada.',
                400
            );
        }

        // Create payment
        const amount = parseFloat(billing.total);
        const mrId = billing.mr_id;
        let paymentResult;

        const insertResult = await reservePaymentAttempt({
            billingId: billing.id, patientId, method: payment_method,
            actor: 'Patient: ' + (billing.patient_name || patientId)
        });

        if (payment_method === 'qris') {
            paymentResult = await xenditPayment.createQRISPayment({
                referenceId: insertResult.referenceId,
                amount,
                mrId,
                patientName: billing.patient_name
            });
        } else {
            const bankCode = payment_method.replace('va_', '').toUpperCase();
            paymentResult = await xenditPayment.createVAPayment({
                referenceId: insertResult.referenceId,
                amount,
                mrId,
                bankCode,
                customerName: billing.patient_name
            });
        }

        // Complete the durable pending attempt; do not overwrite a concurrent webhook status.
        await db.query(`
            UPDATE tagihan_payments SET xendit_id = ?, xendit_reference_id = ?,
                qris_string = ?, qris_url = ?, va_number = ?, va_bank_code = ?,
                expires_at = ?, xendit_response = ?
            WHERE id = ?
        `, [paymentResult.xendit_id, paymentResult.reference_id,
            paymentResult.qris_string || null, paymentResult.qris_url || null,
            paymentResult.va_number || null, paymentResult.va_bank_code || null,
            paymentResult.expires_at, JSON.stringify(paymentResult.raw_response), insertResult.insertId]);

        // Log the event
        await db.query(`
            INSERT INTO tagihan_payment_logs (
                payment_id, billing_id, mr_id, event_type, event_source,
                status_after, request_data, response_data, ip_address
            ) VALUES (?, ?, ?, 'payment.created', 'api', 'pending', ?, ?, ?)
        `, [
            insertResult.insertId,
            billing.id,
            mrId,
            JSON.stringify({ payment_method, source: 'patient_portal' }),
            JSON.stringify(paymentResult),
            req.ip
        ]);

        logger.info('[PatientBilling] Payment created', {
            patientId,
            mrId,
            paymentId: insertResult.insertId,
            method: payment_method,
            amount
        });
        broadcastAccountingRefresh(mrId, 'patient_payment_created', insertResult.insertId);

        // Track payment activity (fire-and-forget)
        patientActivityLogger.logActivity(patientId, patientActivityLogger.EVENTS.PEMBAYARAN, { detail: payment_method + ' Rp' + amount }, req);

        // Build response
        const responseData = {
            payment_id: insertResult.insertId,
            xendit_id: paymentResult.xendit_id,
            payment_method,
            amount,
            expires_at: paymentResult.expires_at,
            expires_in_seconds: paymentResult.expires_in_seconds
        };

        if (payment_method === 'qris') {
            responseData.qris_url = paymentResult.qris_url;
            responseData.qris_string = paymentResult.qris_string;
        } else {
            responseData.va_number = paymentResult.va_number;
            responseData.va_bank_code = paymentResult.va_bank_code;
            responseData.va_bank_name = paymentResult.va_bank_name;
        }

        return sendSuccess(res, responseData, 'Pembayaran berhasil dibuat');

    } catch (error) {
        logger.error('[PatientBilling] Create payment failed', {
            patientId,
            billingId,
            error: error.message
        });
        return sendError(res, error.message || 'Gagal membuat pembayaran', error.statusCode || 500);
    }
});

/**
 * GET /:billingId/payment-status/:paymentId
 * Check payment status
 */
router.get('/:billingId/payment-status/:paymentId', async (req, res) => {
    const patientId = req.user.id;
    const billingId = parseInt(req.params.billingId);
    const paymentId = parseInt(req.params.paymentId);

    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');

        // Get payment (verify ownership via billing)
        const [[payment]] = await db.query(`
            SELECT tp.* FROM tagihan_payments tp
            JOIN sunday_clinic_billings b ON b.id = tp.billing_id
            WHERE tp.id = ? AND tp.billing_id = ? AND b.patient_id = ?
        `, [paymentId, billingId, patientId]);

        if (!payment) {
            return sendError(res, 'Pembayaran tidak ditemukan', 404);
        }

        // If already terminal, return from DB
        if (['paid', 'expired', 'failed', 'cancelled'].includes(payment.status)) {
            return sendSuccess(res, {
                payment_id: payment.id,
                status: payment.status,
                reconciliation_required: !!payment.reconciliation_required,
                amount: parseFloat(payment.amount),
                paid_at: payment.paid_at,
                expires_at: payment.expires_at
            });
        }

        // Check local expiration (skip for insurance - no expiry)
        if (payment.expires_at && new Date(payment.expires_at) < new Date()) {
            await db.query(
                "UPDATE tagihan_payments SET status = ? WHERE id = ? AND status = 'pending'",
                ['expired', paymentId]
            );
            return sendSuccess(res, {
                payment_id: payment.id,
                status: 'expired',
                amount: parseFloat(payment.amount),
                expires_at: payment.expires_at
            });
        }

        // Check with Xendit for latest status
        try {
            const type = payment.payment_method === 'qris' ? 'qris' : 'va';
            const xenditStatus = await xenditPayment.getPaymentStatus(payment.xendit_id, type);

            if (xenditStatus.status === 'paid') {
                const completion = await handlePaymentSuccess(payment, xenditStatus);
                return sendSuccess(res, {
                    payment_id: payment.id,
                    status: 'paid',
                    reconciliation_required: !!completion?.reconciliation_required,
                    billing_status: completion?.billing_status || 'paid',
                    amount: parseFloat(payment.amount),
                    paid_at: xenditStatus.paid_at || new Date().toISOString()
                });
            }
        } catch (xenditError) {
            logger.warn('[PatientBilling] Xendit status check failed', {
                paymentId,
                error: xenditError.message
            });
        }

        return sendSuccess(res, {
            payment_id: payment.id,
            status: payment.status,
                reconciliation_required: !!payment.reconciliation_required,
            amount: parseFloat(payment.amount),
            expires_at: payment.expires_at,
            expires_in_seconds: Math.max(0, Math.floor((new Date(payment.expires_at) - new Date()) / 1000))
        });

    } catch (error) {
        logger.error('[PatientBilling] Check status failed', {
            patientId,
            paymentId,
            error: error.message
        });
        return sendError(res, 'Gagal mengecek status pembayaran', 500);
    }
});

/**
 * GET /:billingId/payment-details
 * Get active payment details (QR/VA info)
 */
router.get('/:billingId/payment-details', async (req, res) => {
    const patientId = req.user.id;
    const billingId = parseInt(req.params.billingId);

    try {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');

        // Get most recent active payment (verify ownership)
        const [[payment]] = await db.query(`
            SELECT tp.* FROM tagihan_payments tp
            JOIN sunday_clinic_billings b ON b.id = tp.billing_id
            WHERE tp.billing_id = ? AND b.patient_id = ?
              AND tp.status IN ('pending', 'paid')
            ORDER BY tp.created_at DESC LIMIT 1
        `, [billingId, patientId]);

        if (!payment) {
            return sendSuccess(res, null, 'Tidak ada pembayaran aktif');
        }

        // Check expiration for pending (skip for insurance - no expiry)
        if (payment.status === 'pending' && payment.expires_at && new Date(payment.expires_at) < new Date()) {
            await db.query(
                "UPDATE tagihan_payments SET status = ? WHERE id = ? AND status = 'pending'",
                ['expired', payment.id]
            );
            return sendSuccess(res, null, 'Pembayaran sudah kadaluarsa');
        }

        const responseData = {
            payment_id: payment.id,
            payment_method: payment.payment_method,
            amount: parseFloat(payment.amount),
            status: payment.status,
                reconciliation_required: !!payment.reconciliation_required,
            created_at: payment.created_at,
            expires_at: payment.expires_at,
            paid_at: payment.paid_at
        };

        if (payment.payment_method === 'qris') {
            responseData.qris_url = payment.qris_url;
            responseData.qris_string = payment.qris_string;
        } else if (payment.payment_method === 'asuransi') {
            try {
                responseData.insurance_info = typeof payment.insurance_info === 'string'
                    ? JSON.parse(payment.insurance_info)
                    : (payment.insurance_info || {});
            } catch (e) {
                responseData.insurance_info = {};
            }
        } else {
            responseData.va_number = payment.va_number;
            responseData.va_bank_code = payment.va_bank_code;
        }

        if (payment.status === 'pending' && payment.expires_at) {
            responseData.expires_in_seconds = Math.max(0,
                Math.floor((new Date(payment.expires_at) - new Date()) / 1000)
            );
        }

        return sendSuccess(res, responseData);

    } catch (error) {
        logger.error('[PatientBilling] Get payment details failed', {
            patientId,
            billingId,
            error: error.message
        });
        return sendError(res, 'Gagal mengambil detail pembayaran', 500);
    }
});

/**
 * POST /:billingId/create-insurance-payment
 * Create an insurance payment claim (status: pending)
 */
router.post('/:billingId/create-insurance-payment', requireOpenAccountingDate, async (req, res) => {
    const patientId = req.user.id;
    const billingId = parseInt(req.params.billingId);
    const { insurance_provider, insurance_number, notes } = req.body;

    try {
        if (!insurance_provider || !insurance_provider.trim()) {
            return sendError(res, 'Nama asuransi wajib diisi', 400);
        }

        // Get billing (verify ownership + status)
        const [[billing]] = await db.query(`
            SELECT b.id, b.mr_id, b.patient_id, b.total, b.status,
                   p.full_name as patient_name
            FROM sunday_clinic_billings b
            JOIN patients p ON p.id = b.patient_id
            WHERE b.id = ? AND b.patient_id = ?
        `, [billingId, patientId]);

        if (!billing) {
            return sendError(res, 'Tagihan tidak ditemukan', 404);
        }

        if (billing.status !== 'confirmed') {
            return sendError(res, 'Tagihan belum dikonfirmasi atau sudah dibayar', 400);
        }

        // Check for existing pending payment
        const [[existingPayment]] = await db.query(`
            SELECT id, payment_method, status
            FROM tagihan_payments
            WHERE billing_id = ? AND status = 'pending'
            ORDER BY created_at DESC LIMIT 1
        `, [billingId]);

        if (existingPayment) {
            return sendError(res, 'Sudah ada pembayaran yang sedang diproses', 400);
        }

        const amount = parseFloat(billing.total);
        const insuranceInfo = {
            provider: insurance_provider.trim(),
            number: (insurance_number || '').trim() || null,
            notes: (notes || '').trim() || null
        };

        const insertResult = await reservePaymentAttempt({
            billingId: billing.id, patientId, method: 'asuransi', actor: 'Patient: ' + (billing.patient_name || patientId)
        });
        await db.query('UPDATE tagihan_payments SET insurance_info = ? WHERE id = ?',
            [JSON.stringify(insuranceInfo), insertResult.insertId]);

        // Log the event
        await db.query(`
            INSERT INTO tagihan_payment_logs (
                payment_id, billing_id, mr_id, event_type, event_source,
                status_after, request_data, ip_address
            ) VALUES (?, ?, ?, 'payment.created', 'api', 'pending', ?, ?)
        `, [
            insertResult.insertId,
            billing.id,
            billing.mr_id,
            JSON.stringify({ payment_method: 'asuransi', source: 'patient_portal', insurance_info: insuranceInfo }),
            req.ip
        ]);

        logger.info('[PatientBilling] Insurance payment created', {
            patientId,
            mrId: billing.mr_id,
            paymentId: insertResult.insertId,
            insuranceProvider: insuranceInfo.provider,
            amount
        });
        broadcastAccountingRefresh(billing.mr_id, 'patient_insurance_payment_created', insertResult.insertId);

        return sendSuccess(res, {
            payment_id: insertResult.insertId,
            payment_method: 'asuransi',
            amount,
            status: 'pending',
            insurance_info: insuranceInfo
        }, 'Klaim asuransi berhasil dibuat');

    } catch (error) {
        logger.error('[PatientBilling] Create insurance payment failed', {
            patientId,
            billingId,
            error: error.message
        });
        return sendError(res, error.message || 'Gagal membuat klaim asuransi', 500);
    }
});

module.exports = router;
