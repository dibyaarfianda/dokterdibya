'use strict';

/**
 * Patient WhatsApp consent.
 *
 * GET /api/patient/whatsapp-consent   { success, consent: null|true|false, phone_masked }
 * PUT /api/patient/whatsapp-consent   body { consent: boolean, source: 'booking'|'profile'|'prompt' }
 *
 * The patient id comes only from the session (req.patient.id).
 */

const express = require('express');
const defaultLogger = require('../utils/logger');
const { verifyPatientToken: defaultVerifyPatientToken } = require('../middleware/auth');
const { PatientWhatsAppConsentError } = require('../services/PatientWhatsAppConsent');

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

function createPatientWhatsAppConsentRouter({
    service,
    verifyPatientToken = defaultVerifyPatientToken,
    logger = defaultLogger
} = {}) {
    const router = express.Router();
    const consent = () => service || require('../services/PatientWhatsAppConsent').getPatientWhatsAppConsent();

    function fail(res, error) {
        if (error instanceof PatientWhatsAppConsentError) {
            return res.status(error.status).json({ success: false, code: error.code, message: error.message });
        }
        logger.error('[PatientWhatsAppConsent] Unexpected error', { message: error.message });
        return res.status(500).json({ success: false, message: 'Gagal memproses pengaturan WhatsApp' });
    }

    router.get('/', verifyPatientToken, noStore, async (req, res) => {
        try {
            const data = await consent().getConsent(req.patient.id);
            res.json({ success: true, ...data });
        } catch (error) {
            fail(res, error);
        }
    });

    router.put('/', verifyPatientToken, noStore, async (req, res) => {
        try {
            const { consent: value, source } = req.body || {};
            const data = await consent().setConsent(req.patient.id, { consent: value, source });
            res.json({ success: true, ...data });
        } catch (error) {
            fail(res, error);
        }
    });

    return router;
}

module.exports = { createPatientWhatsAppConsentRouter };
