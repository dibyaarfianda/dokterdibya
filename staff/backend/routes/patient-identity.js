'use strict';

/**
 * NIK, patient side.
 *
 * GET /api/patient/identity   { enabled, complete, booking_required, birth_date, owner, nik_masked, no_nik_reason }
 * PUT /api/patient/identity   body { nik, owner: 'self'|'mother'|'none', no_nik_reason, birth_date (only while she has none) }
 *                             bpjs_consent: true|false (left out = unchanged)
 * PUT /api/patient/identity/bpjs-consent   body { consent: true|false }, for a NIK that is already saved
 *
 * The patient id comes only from the session (req.patient.id). The full NIK is never sent back or logged.
 */

const express = require('express');
const defaultLogger = require('../utils/logger');
const { verifyPatientToken: defaultVerifyPatientToken } = require('../middleware/auth');
const { PatientIdentityError } = require('../services/PatientIdentity');

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

function createPatientIdentityRouter({ service, verifyPatientToken = defaultVerifyPatientToken, logger = defaultLogger } = {}) {
    const router = express.Router();
    const identity = () => service || require('../services/PatientIdentity').getPatientIdentity();

    function fail(res, error) {
        if (error instanceof PatientIdentityError) {
            return res.status(error.status).json({ success: false, code: error.code, field: error.field, message: error.message });
        }
        logger.error('[PatientIdentity] Unexpected error', { code: error.code || error.name });
        return res.status(500).json({ success: false, message: 'NIK gagal diproses. Silakan coba lagi.' });
    }

    router.get('/', verifyPatientToken, noStore, async (req, res) => {
        try {
            res.json({ success: true, ...await identity().getForPatient(req.patient.id) });
        } catch (error) {
            fail(res, error);
        }
    });

    router.put('/', verifyPatientToken, noStore, async (req, res) => {
        try {
            const { nik, owner, no_nik_reason, birth_date, bpjs_consent } = req.body || {};
            res.json({ success: true, ...await identity().saveByPatient(req.patient.id, { nik, owner, no_nik_reason, birth_date, bpjs_consent }) });
        } catch (error) {
            fail(res, error);
        }
    });

    router.put('/bpjs-consent', verifyPatientToken, noStore, async (req, res) => {
        try {
            res.json({ success: true, ...await identity().saveBpjsConsent(req.patient.id, req.body && req.body.consent) });
        } catch (error) {
            fail(res, error);
        }
    });

    return router;
}

module.exports = { createPatientIdentityRouter };
