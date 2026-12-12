'use strict';

/**
 * Patient pre-visit anamnesa.
 *
 * GET  /api/patient/pre-anamnesa/pending            { success, pending: { appointment_id } | null, available } (fails open)
 * GET  /api/patient/pre-anamnesa/:appointmentId     { success, data }
 * PUT  /api/patient/pre-anamnesa/:appointmentId     body { complaints, answers, story }; full-state replace
 * POST /api/patient/pre-anamnesa/:appointmentId/submit
 *
 * The patient id comes only from the session (req.patient.id).
 */

const express = require('express');
const defaultLogger = require('../utils/logger');
const { verifyPatientToken: defaultVerifyPatientToken } = require('../middleware/auth');
const { createPreAnamnesaService, PreAnamnesaError } = require('../services/PreAnamnesaService');

const GENERIC_ERROR = 'Terjadi kesalahan. Silakan coba lagi.';

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

function createPatientPreAnamnesaRouter({
    service,
    verifyPatientToken = defaultVerifyPatientToken,
    logger = defaultLogger
} = {}) {
    const router = express.Router();
    let defaultService = null;
    const svc = () => {
        if (service) return service;
        if (!defaultService) defaultService = createPreAnamnesaService({ db: require('../db') });
        return defaultService;
    };

    function fail(res, error) {
        if (error instanceof PreAnamnesaError) {
            const body = { success: false, code: error.code, message: error.message };
            if (Array.isArray(error.missing)) body.missing = error.missing;
            return res.status(error.status).json(body);
        }
        logger.error('[PatientPreAnamnesa] Unexpected error', { message: error.message });
        return res.status(500).json({ success: false, message: GENERIC_ERROR });
    }

    function appointmentIdOf(req, res) {
        if (!/^\d+$/.test(String(req.params.appointmentId))) {
            res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Data tidak ditemukan.' });
            return null;
        }
        return Number(req.params.appointmentId);
    }

    // Must stay before '/:appointmentId'.
    router.get('/pending', verifyPatientToken, noStore, async (req, res) => {
        try {
            const [pending, gate] = await Promise.all([svc().pendingFor(req.patient.id), svc().availability(req.patient.id)]);
            res.json({ success: true, pending: pending || null, available: Boolean(gate && gate.available) });
        } catch (error) {
            logger.error('[PatientPreAnamnesa] pending failed', { message: error.message });
            res.json({ success: true, pending: null, available: false });
        }
    });

    router.get('/:appointmentId', verifyPatientToken, noStore, async (req, res) => {
        const id = appointmentIdOf(req, res);
        if (id === null) return;
        try {
            const data = await svc().getForPatient(req.patient.id, id);
            res.json({ success: true, data });
        } catch (error) {
            fail(res, error);
        }
    });

    router.put('/:appointmentId', verifyPatientToken, noStore, async (req, res) => {
        const id = appointmentIdOf(req, res);
        if (id === null) return;
        try {
            const { complaints, answers, story } = req.body || {};
            const data = await svc().save(req.patient.id, id, { complaints, answers, story });
            res.json({ success: true, data });
        } catch (error) {
            fail(res, error);
        }
    });

    router.post('/:appointmentId/submit', verifyPatientToken, noStore, async (req, res) => {
        const id = appointmentIdOf(req, res);
        if (id === null) return;
        try {
            const data = await svc().submit(req.patient.id, id);
            res.json({ success: true, data });
        } catch (error) {
            fail(res, error);
        }
    });

    return router;
}

module.exports = { createPatientPreAnamnesaRouter };
