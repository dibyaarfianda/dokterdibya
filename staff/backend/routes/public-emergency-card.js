'use strict';

/**
 * Kartu Darurat, public side (no login): a midwife or doctor on duty opens the card with the token
 * of the QR code the patient showed.
 *
 * POST /api/emergency-card/open   body { token } -> { success, card, expires_at }
 *
 * The token is sent in the body, never in an address, and is never logged. Everything that is not a
 * live link of a patient who may use the card answers the same 404.
 */

const express = require('express');
const rateLimit = require('express-rate-limit');
const defaultLogger = require('../utils/logger');

const NOT_FOUND = { success: false, message: 'Kode tidak berlaku.' };

function createPublicEmergencyCardRouter({ cards, links, logger = defaultLogger, limiter } = {}) {
    const router = express.Router();
    const cardService = () => cards || require('../services/EmergencyCard').getEmergencyCard();
    const linkService = () => links || require('../services/EmergencyCardLinks').getEmergencyCardLinks();

    router.use((req, res, next) => {
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');
        res.set('X-Robots-Tag', 'noindex, nofollow');
        next();
    });
    router.use(limiter || rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false }));

    router.post('/open', async (req, res) => {
        try {
            const opened = await linkService().open((req.body || {}).token);
            if (!opened) return res.status(404).json(NOT_FOUND);
            if (!cardService().availability(opened.patient_id).available) return res.status(404).json(NOT_FOUND);
            const [card, link] = await Promise.all([
                cardService().getCard(opened.patient_id),
                linkService().current(opened.patient_id)
            ]);
            if (!card) return res.status(404).json(NOT_FOUND);
            return res.json({ success: true, card, expires_at: link ? link.expires_at : null });
        } catch (error) {
            // Not "invalid code": the reader would ask for a new code that fails the same way. No data, retry.
            logger.error('[PublicEmergencyCard] Unexpected error', { message: error.message });
            return res.status(503).json({ success: false, message: 'Kartu belum dapat dibuka. Coba lagi.' });
        }
    });

    return router;
}

module.exports = { createPublicEmergencyCardRouter };
