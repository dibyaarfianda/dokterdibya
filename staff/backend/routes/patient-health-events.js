'use strict';

/**
 * Riwayat kesehatan pasien (skrining serviks, KB, vaksin HPV), patient side.
 *
 * POST   /api/patient/health-events        { kind, event_date, date_precision?, detail } -> 201 { success, data }
 * PUT    /api/patient/health-events/:id    own patient rows only
 * DELETE /api/patient/health-events/:id    own patient rows only
 *
 * The patient id comes only from the session (req.patient.id); a patient_id in the body is ignored.
 * A patient can never touch a staff row: the service answers 404 for it.
 */

const express = require('express');
const defaultLogger = require('../utils/logger');
const { verifyPatientToken: defaultVerifyPatientToken } = require('../middleware/auth');
const { HealthEventError } = require('../services/PatientHealthEvents');

const NOT_OPEN = 'Kartu kesehatan belum dibuka untuk akun Anda.';
const DELETE_REASON = 'Dihapus pasien';
const NUMERIC_ID = /^[1-9]\d{0,15}$/;

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

function createPatientHealthEventsRouter({
    events,
    cards,
    verifyPatientToken = defaultVerifyPatientToken,
    logger = defaultLogger
} = {}) {
    const router = express.Router();
    const eventService = () => events || require('../services/PatientHealthEvents').getPatientHealthEvents();
    const cardService = () => cards || require('../services/PatientGynCards').getPatientGynCards();

    function fail(res, error) {
        if (error instanceof HealthEventError) {
            return res.status(error.status).json({ success: false, message: error.message });
        }
        logger.error('[PatientHealthEvents] Unexpected error', { message: error && error.message });
        return res.status(500).json({ success: false, message: 'Gagal menyimpan riwayat kesehatan' });
    }

    // Same gate as the cards: GYN_CARDS_LIVE / GYN_CARDS_PATIENTS.
    function gate(req, res, next) {
        try {
            if (!cardService().availability(req.patient.id).available) {
                return res.status(403).json({ success: false, message: NOT_OPEN });
            }
            return next();
        } catch (error) {
            return fail(res, error);
        }
    }

    function eventId(req, res) {
        if (!NUMERIC_ID.test(String(req.params.id))) {
            res.status(404).json({ success: false, message: 'Catatan tidak ditemukan.' });
            return null;
        }
        return Number(req.params.id);
    }

    const body = (req) => (req.body && typeof req.body === 'object' ? req.body : {});

    router.post('/', verifyPatientToken, noStore, gate, async (req, res) => {
        try {
            const patientId = req.patient.id;
            const data = await eventService().create(patientId, body(req), { source: 'patient', actorId: patientId });
            return res.status(201).json({ success: true, data });
        } catch (error) {
            return fail(res, error);
        }
    });

    router.put('/:id', verifyPatientToken, noStore, gate, async (req, res) => {
        try {
            const id = eventId(req, res);
            if (id === null) return undefined;
            const patientId = req.patient.id;
            const data = await eventService().update(id, patientId, body(req), { source: 'patient', actorId: patientId });
            return res.json({ success: true, data });
        } catch (error) {
            return fail(res, error);
        }
    });

    router.delete('/:id', verifyPatientToken, noStore, gate, async (req, res) => {
        try {
            const id = eventId(req, res);
            if (id === null) return undefined;
            const patientId = req.patient.id;
            await eventService().voidEvent(id, patientId, { source: 'patient', actorId: patientId, reason: DELETE_REASON });
            return res.json({ success: true });
        } catch (error) {
            return fail(res, error);
        }
    });

    return router;
}

module.exports = { createPatientHealthEventsRouter };
