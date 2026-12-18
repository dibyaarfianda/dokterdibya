'use strict';

/**
 * Kartu kesehatan pasien tidak hamil, patient side.
 *
 * GET /api/patient/gyn-cards   { success, available:false } or
 *                              { success, available:true, age_group, kontrol, cycle, usg }
 *
 * The patient id comes only from the session (req.patient.id).
 */

const express = require('express');
const defaultLogger = require('../utils/logger');
const { verifyPatientToken: defaultVerifyPatientToken } = require('../middleware/auth');

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

function createPatientGynCardsRouter({
    cards,
    verifyPatientToken = defaultVerifyPatientToken,
    logger = defaultLogger
} = {}) {
    const router = express.Router();
    const cardService = () => cards || require('../services/PatientGynCards').getPatientGynCards();

    router.get('/', verifyPatientToken, noStore, async (req, res) => {
        try {
            const patientId = req.patient.id;
            const service = cardService();
            if (!service.availability(patientId).available) {
                return res.json({ success: true, available: false });
            }
            const result = await service.getCards(patientId);
            if (!result || !result.available) {
                return res.json({ success: true, available: false });
            }
            return res.json({ success: true, ...result });
        } catch (error) {
            logger.error('[PatientGynCards] Unexpected error', { message: error.message });
            return res.status(500).json({ success: false, message: 'Gagal memuat kartu kesehatan' });
        }
    });

    return router;
}

module.exports = { createPatientGynCardsRouter };
