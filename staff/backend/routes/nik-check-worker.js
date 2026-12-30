'use strict';

/**
 * Queue for the program on the Melinda computer that compares a NIK with BPJS (melinda-nik-check/).
 *
 * POST /api/nik-check/claim   -> { success, items: [{ ref, nik, name, birth_date }] }  (at most 5, consented only)
 * POST /api/nik-check/result  { ref, outcome: 'match'|'mismatch'|'not_found'|'error' } -> { success, applied }
 *
 * No account: the shared secret PATIENT_NIK_BPJS_SECRET in the header X-Nik-Check-Secret. While the feature is
 * closed every request is a 404. Nothing here logs a NIK or a name.
 */

const crypto = require('crypto');
const express = require('express');
const defaultLogger = require('../utils/logger');
const { bpjsSecret } = require('../services/PatientIdentity');

const digest = value => crypto.createHash('sha256').update(String(value || '')).digest();

function createNikCheckWorkerRouter({ service, env = process.env, logger = defaultLogger } = {}) {
    const router = express.Router();
    const identity = () => service || require('../services/PatientIdentity').getPatientIdentity();

    router.use((req, res, next) => {
        res.set('Cache-Control', 'no-store');
        const secret = bpjsSecret(env);
        if (!secret) return res.status(404).json({ success: false });
        if (!crypto.timingSafeEqual(digest(req.get('X-Nik-Check-Secret')), digest(secret))) {
            logger.warn('[NikCheck] Request with a wrong secret refused');
            return res.status(401).json({ success: false });
        }
        return next();
    });

    const answer = work => async (req, res) => {
        try {
            res.json({ success: true, ...await work(req) });
        } catch (error) {
            logger.error('[NikCheck] Failed', { code: error.code || error.name });
            res.status(500).json({ success: false });
        }
    };

    router.post('/claim', answer(async () => {
        const items = await identity().claimBpjs();
        if (items.length) logger.info('[NikCheck] Handed out', { count: items.length });
        return { items };
    }));

    router.post('/result', answer(async (req) => {
        const { ref, outcome } = req.body || {};
        const applied = await identity().saveBpjsResult(ref, outcome);
        logger.info('[NikCheck] Result', { outcome: applied ? outcome : 'ignored' });
        return { applied };
    }));

    return router;
}

module.exports = { createNikCheckWorkerRouter };
