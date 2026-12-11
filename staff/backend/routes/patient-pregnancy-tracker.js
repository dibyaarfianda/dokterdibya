'use strict';

/**
 * Patient portal pregnancy tracker details.
 *
 * GET /api/patient/pregnancy-tracker/details      details for the ongoing pregnancy ({ success, data }, data may be null)
 * PUT /api/patient/pregnancy-tracker/pre-weight   body { weight_kg }; saves the pre-pregnancy weight
 *
 * The patient id comes only from the session (req.patient.id).
 */

const express = require('express');
const defaultLogger = require('../utils/logger');
const { verifyPatientToken: defaultVerifyPatientToken } = require('../middleware/auth');
const { PregnancyTrackerDetailsError } = require('../services/PregnancyTrackerDetails');

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

function createPatientPregnancyTrackerRouter({
    service,
    verifyPatientToken = defaultVerifyPatientToken,
    logger = defaultLogger
} = {}) {
    const router = express.Router();
    const details = () => service || require('../services/PregnancyTrackerDetails').getPregnancyTrackerDetails();

    function fail(res, error) {
        if (error instanceof PregnancyTrackerDetailsError) {
            return res.status(error.status).json({ success: false, code: error.code, message: error.message });
        }
        logger.error('[PatientPregnancyTracker] Unexpected error', { message: error.message });
        return res.status(500).json({ success: false, message: 'Gagal memuat data kehamilan' });
    }

    router.get('/details', verifyPatientToken, noStore, async (req, res) => {
        try {
            const data = await details().getDetails(req.patient.id);
            res.json({ success: true, data });
        } catch (error) {
            fail(res, error);
        }
    });

    router.put('/pre-weight', verifyPatientToken, noStore, async (req, res) => {
        try {
            const data = await details().setPreWeight(req.patient.id, (req.body || {}).weight_kg);
            res.json({ success: true, data });
        } catch (error) {
            fail(res, error);
        }
    });

    return router;
}

module.exports = { createPatientPregnancyTrackerRouter };
