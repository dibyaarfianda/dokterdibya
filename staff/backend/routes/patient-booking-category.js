'use strict';

/**
 * Booking category decided by AI (spec 5.6).
 *
 * POST /api/patient/booking-category/classify  body { complaint, answers }
 *   -> { success, status:'decided', category, source } | { success, status:'ask', question } | { success, status:'fallback', reason }
 *
 * GET  /api/patient/booking-category/status    -> { success, ai } (ai = the classifier gate is open)
 *
 * The patient id comes only from the session (req.patient.id).
 */

const express = require('express');
const defaultLogger = require('../utils/logger');
const { verifyPatientToken: defaultVerifyPatientToken } = require('../middleware/auth');
const { createBookingCategoryClassifier, BookingCategoryError } = require('../services/BookingCategoryClassifier');

const GENERIC_ERROR = 'Terjadi kesalahan. Silakan coba lagi.';

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

function createPatientBookingCategoryRouter({
    classifier,
    verifyPatientToken = defaultVerifyPatientToken,
    logger = defaultLogger
} = {}) {
    const router = express.Router();
    let defaultClassifier = null;
    const cls = () => {
        if (classifier) return classifier;
        if (!defaultClassifier) defaultClassifier = createBookingCategoryClassifier({ logger });
        return defaultClassifier;
    };

    router.get('/status', verifyPatientToken, noStore, (req, res) => {
        let ai = false;
        try {
            ai = cls().isEnabled() === true;
        } catch (error) {
            logger.error('[PatientBookingCategory] status failed', { name: error && error.name });
        }
        res.json({ success: true, ai });
    });

    router.post('/classify', verifyPatientToken, noStore, async (req, res) => {
        try {
            const { complaint, answers } = req.body || {};
            const result = await cls().classify({ patientId: req.patient.id, complaint, answers });
            res.json({ success: true, ...result });
        } catch (error) {
            if (error instanceof BookingCategoryError) {
                return res.status(error.status).json({ success: false, code: error.code, message: error.message });
            }
            logger.error('[PatientBookingCategory] Unexpected error', { name: error && error.name });
            return res.status(500).json({ success: false, message: GENERIC_ERROR });
        }
    });

    return router;
}

module.exports = { createPatientBookingCategoryRouter };
