'use strict';

/**
 * Patient portal Riwayat Kunjungan.
 *
 * GET /api/patient/visits                  the patient's visits (every location) with a bill summary for Klinik Privat
 * GET /api/patient/visits/:mrId/bill       one visit's main bill and additional bills
 * GET /api/patient/visits/:mrId/invoice                     one invoice PDF for the whole visit: main bill and
 *                                                          additional bills, LUNAS on paid ones ({ downloadUrl, filename })
 * GET /api/patient/visits/:mrId/additional/:id/invoice      old links: the same combined visit PDF (the id is ignored)
 *
 * The patient id comes only from the session (req.patient.id); a visit of another patient is a 404.
 */

const express = require('express');
const defaultLogger = require('../utils/logger');
const { verifyPatientToken: defaultVerifyPatientToken } = require('../middleware/auth');
const { PremiumError } = require('../services/PremiumPaymentService');

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

function createPatientVisitsRouter({
    service,
    verifyPatientToken = defaultVerifyPatientToken,
    logger = defaultLogger
} = {}) {
    const router = express.Router();
    const visits = () => service || require('../services/PatientVisitHistory').getPatientVisitHistory();

    function fail(res, error, fallbackMessage) {
        if (error instanceof PremiumError) {
            return res.status(error.status).json({ success: false, code: error.code, message: error.message });
        }
        logger.error('[PatientVisits] Unexpected error', { message: error.message });
        return res.status(500).json({ success: false, message: fallbackMessage });
    }

    router.get('/', verifyPatientToken, noStore, async (req, res) => {
        try {
            const data = await visits().listVisits(req.patient.id);
            res.json({ success: true, count: data.length, data });
        } catch (error) {
            fail(res, error, 'Gagal memuat riwayat kunjungan');
        }
    });

    router.get('/:mrId/bill', verifyPatientToken, noStore, async (req, res) => {
        try {
            const data = await visits().getVisitBill(req.patient.id, req.params.mrId);
            res.json({ success: true, ...data });
        } catch (error) {
            fail(res, error, 'Gagal memuat tagihan');
        }
    });

    // Combined visit invoice PDF from current data, as JSON with a signed URL (the page opens it with window.open).
    router.get('/:mrId/invoice', verifyPatientToken, noStore, async (req, res) => {
        try {
            const data = await visits().getVisitInvoice(req.patient.id, req.params.mrId, null);
            res.json({ success: true, downloadUrl: data.downloadUrl, filename: data.filename });
        } catch (error) {
            fail(res, error, 'Gagal membuka invoice');
        }
    });

    // Kept for old links and notifications: returns the same combined visit PDF.
    router.get('/:mrId/additional/:id/invoice', verifyPatientToken, noStore, async (req, res) => {
        if (!/^\d+$/.test(req.params.id)) {
            return res.status(404).json({ success: false, code: 'BILL_NOT_FOUND', message: 'Tagihan tidak ditemukan' });
        }
        try {
            const data = await visits().getVisitInvoice(req.patient.id, req.params.mrId, Number(req.params.id));
            res.json({ success: true, downloadUrl: data.downloadUrl, filename: data.filename });
        } catch (error) {
            fail(res, error, 'Gagal membuka invoice');
        }
    });

    return router;
}

module.exports = { createPatientVisitsRouter };
