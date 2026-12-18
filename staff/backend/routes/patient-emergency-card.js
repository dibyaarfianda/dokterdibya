'use strict';

/**
 * Kartu Darurat, patient side.
 *
 * GET    /api/patient/emergency-card        the patient's own card, and her active link if any
 * POST   /api/patient/emergency-card/link   creates a 6-hour link (ends the earlier one) -> { url, qr_svg, expires_at }
 * DELETE /api/patient/emergency-card/link   ends the link now
 *
 * The patient id comes only from the session (req.patient.id). The token is never logged.
 */

const express = require('express');
const defaultLogger = require('../utils/logger');
const { verifyPatientToken: defaultVerifyPatientToken } = require('../middleware/auth');

const DEFAULT_PORTAL_ORIGIN = 'https://sisiwanita.id';
const PUBLIC_PAGE = '/kartu.html';

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

async function defaultQr(url) {
    return require('qrcode').toString(url, { type: 'svg', margin: 0, errorCorrectionLevel: 'M' });
}

function createPatientEmergencyCardRouter({
    cards,
    links,
    verifyPatientToken = defaultVerifyPatientToken,
    logger = defaultLogger,
    env = process.env,
    qr = defaultQr
} = {}) {
    const router = express.Router();
    const cardService = () => cards || require('../services/EmergencyCard').getEmergencyCard();
    const linkService = () => links || require('../services/EmergencyCardLinks').getEmergencyCardLinks();

    function fail(res, error, message) {
        logger.error('[PatientEmergencyCard] Unexpected error', { message: error.message });
        return res.status(500).json({ success: false, message });
    }

    router.get('/', verifyPatientToken, noStore, async (req, res) => {
        try {
            const patientId = req.patient.id;
            const state = cardService().availability(patientId);
            if (!state.available) {
                return res.json({ success: true, available: false, reason: state.reason, can_share: false, card: null, link: null });
            }
            const [card, canShare, link] = await Promise.all([
                cardService().getCard(patientId),
                cardService().canShare(patientId),
                linkService().current(patientId)
            ]);
            return res.json({ success: true, available: true, can_share: canShare, card, link });
        } catch (error) {
            return fail(res, error, 'Gagal memuat kartu darurat');
        }
    });

    router.post('/link', verifyPatientToken, noStore, async (req, res) => {
        try {
            const patientId = req.patient.id;
            if (!cardService().availability(patientId).available) {
                return res.status(403).json({ success: false, message: 'Kartu darurat belum dibuka untuk akun Anda.' });
            }
            if (!(await cardService().canShare(patientId))) {
                return res.status(403).json({ success: false, message: 'Akun uji tidak dapat membuat kode.' });
            }
            const made = await linkService().create(patientId);
            const origin = String(env.PATIENT_PORTAL_ORIGIN || DEFAULT_PORTAL_ORIGIN).replace(/\/+$/, '');
            // The token rides in the fragment: it is never sent to a server as part of an address.
            const url = `${origin}${PUBLIC_PAGE}#${made.token}`;
            return res.json({ success: true, url, qr_svg: await qr(url), expires_at: made.expires_at });
        } catch (error) {
            return fail(res, error, 'Gagal membuat kode');
        }
    });

    router.delete('/link', verifyPatientToken, noStore, async (req, res) => {
        try {
            await linkService().revoke(req.patient.id);
            return res.json({ success: true });
        } catch (error) {
            return fail(res, error, 'Gagal mencabut akses');
        }
    });

    return router;
}

module.exports = { createPatientEmergencyCardRouter };
