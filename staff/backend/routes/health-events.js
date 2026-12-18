'use strict';

/**
 * Patient health events (cervical screening, IUD/implant, HPV vaccine) - staff side.
 *
 * GET    /api/health-events/patient/:patientId                       { events, age } (medical_records.view)
 * GET    /api/health-events/patient/:patientId/bill-suggestions      suggestions from paid/confirmed bills (medical_records.view)
 * POST   /api/health-events/patient/:patientId                       { kind, event_date, detail, mr_id } (anamnesa.edit)
 * POST   /api/health-events/patient/:patientId/bill-suggestions/dismiss { item_table, item_id } (anamnesa.edit)
 * PUT    /api/health-events/:id                                      { patient_id, ...fields } staff rows only (anamnesa.edit)
 * DELETE /api/health-events/:id?patient_id=&reason=                  staff rows only (anamnesa.edit, dokter/bidan only)
 * POST   /api/health-events/:id/confirm                              { patient_id, mr_id, ...overrides } (anamnesa.edit, dokter/bidan only)
 */

const express = require('express');
const defaultLogger = require('../utils/logger');
const { verifyStaffToken: defaultVerifyStaffToken } = require('../middleware/auth');
const { assertCanClose } = require('../services/PregnancyEpisodeService');
const { HealthEventError } = require('../services/PatientHealthEvents');

const PATIENT_ID = /^[A-Za-z0-9_-]{1,50}$/;
const NUMERIC_ID = /^[1-9]\d{0,15}$/;
const CLOSER_ONLY = 'Hanya dokter atau bidan yang dapat mengonfirmasi atau menghapus catatan';
const DEFAULT_VOID_REASON = 'Dihapus staf';

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

class NotCloserError extends Error {}

function createHealthEventsRouter({
    service,
    activityLogger,
    verifyStaffToken = defaultVerifyStaffToken,
    logger = defaultLogger
} = {}) {
    const router = express.Router();
    let defaultService = null;
    const events = () => {
        if (service) return service;
        if (!defaultService) {
            const { getPatientHealthEvents } = require('../services/PatientHealthEvents');
            defaultService = getPatientHealthEvents();
        }
        return defaultService;
    };
    const audit = () => activityLogger || require('../services/activityLogger');

    function fail(res, error) {
        if (error instanceof NotCloserError) {
            return res.status(403).json({ success: false, message: CLOSER_ONLY });
        }
        if (error instanceof HealthEventError) {
            return res.status(error.status).json({ success: false, message: error.message });
        }
        logger.error('[HealthEvents] Unexpected error', { message: error && error.message });
        return res.status(500).json({ success: false, message: 'Gagal memproses catatan kesehatan' });
    }

    function requireCloser(user) {
        try {
            assertCanClose(user);
        } catch (error) {
            throw new NotCloserError(error && error.message);
        }
    }

    // A logging failure never fails a request that already succeeded.
    async function record(req, action, details) {
        try {
            const user = req.user || {};
            await audit().log(user.id, user.name, action, JSON.stringify(details));
        } catch (error) {
            logger.warn('[HealthEvents] Activity log failed', { action, message: error && error.message });
        }
    }

    const bad = (res, message) => res.status(400).json({ success: false, message });
    const patientIdOf = value => (typeof value === 'string' && PATIENT_ID.test(value) ? value : null);
    const mrIdOf = value => (typeof value === 'string' && value.trim() && value.length <= 64 ? value.trim() : null);
    const actorOf = req => String(req.user.id);

    router.get('/patient/:patientId', verifyStaffToken, noStore, async (req, res) => {
        try {
            const patientId = patientIdOf(req.params.patientId);
            if (!patientId) return bad(res, 'ID pasien tidak valid');
            const svc = events();
            const [list, age] = await Promise.all([svc.listForPatient(patientId), svc.patientAge(patientId)]);
            res.json({ success: true, data: { events: list, age } });
        } catch (error) {
            fail(res, error);
        }
    });

    router.get('/patient/:patientId/bill-suggestions', verifyStaffToken, noStore, async (req, res) => {
        try {
            const patientId = patientIdOf(req.params.patientId);
            if (!patientId) return bad(res, 'ID pasien tidak valid');
            res.json({ success: true, data: await events().billSuggestions(patientId) });
        } catch (error) {
            fail(res, error);
        }
    });

    router.post('/patient/:patientId/bill-suggestions/dismiss', verifyStaffToken, noStore, async (req, res) => {
        try {
            const patientId = patientIdOf(req.params.patientId);
            if (!patientId) return bad(res, 'ID pasien tidak valid');
            const { item_table: itemTable, item_id: rawItemId } = req.body || {};
            const itemId = String(rawItemId == null ? '' : rawItemId);
            if (!NUMERIC_ID.test(itemId)) return bad(res, 'ID item tidak valid');
            const data = await events().dismiss(patientId, itemTable, Number(itemId), actorOf(req));
            await record(req, 'health_bill_suggestion_dismiss',
                { patient_id: patientId, item_table: itemTable, item_id: Number(itemId) });
            res.json({ success: true, data });
        } catch (error) {
            fail(res, error);
        }
    });

    router.post('/patient/:patientId', verifyStaffToken, noStore, async (req, res) => {
        try {
            const patientId = patientIdOf(req.params.patientId);
            if (!patientId) return bad(res, 'ID pasien tidak valid');
            const body = req.body || {};
            const data = await events().create(patientId, body, {
                source: 'staff', actorId: actorOf(req), mrId: mrIdOf(body.mr_id)
            });
            await record(req, 'health_event_create', { patient_id: patientId, event_id: data && data.id });
            res.status(201).json({ success: true, data });
        } catch (error) {
            fail(res, error);
        }
    });

    router.post('/:id/confirm', verifyStaffToken, noStore, async (req, res) => {
        try {
            if (!NUMERIC_ID.test(req.params.id)) return bad(res, 'ID catatan tidak valid');
            const { patient_id: rawPatientId, mr_id: rawMrId, ...overrides } = req.body || {};
            const patientId = patientIdOf(rawPatientId);
            if (!patientId) return bad(res, 'ID pasien tidak valid');
            requireCloser(req.user);
            const data = await events().confirm(Number(req.params.id), patientId, overrides, {
                actorId: actorOf(req), mrId: mrIdOf(rawMrId)
            });
            await record(req, 'health_event_confirm', { patient_id: patientId, event_id: Number(req.params.id) });
            res.json({ success: true, data });
        } catch (error) {
            fail(res, error);
        }
    });

    router.put('/:id', verifyStaffToken, noStore, async (req, res) => {
        try {
            if (!NUMERIC_ID.test(req.params.id)) return bad(res, 'ID catatan tidak valid');
            const { patient_id: rawPatientId, ...fields } = req.body || {};
            const patientId = patientIdOf(rawPatientId);
            if (!patientId) return bad(res, 'ID pasien tidak valid');
            const data = await events().update(Number(req.params.id), patientId, fields, {
                source: 'staff', actorId: actorOf(req)
            });
            await record(req, 'health_event_update', { patient_id: patientId, event_id: Number(req.params.id) });
            res.json({ success: true, data });
        } catch (error) {
            fail(res, error);
        }
    });

    router.delete('/:id', verifyStaffToken, noStore, async (req, res) => {
        try {
            if (!NUMERIC_ID.test(req.params.id)) return bad(res, 'ID catatan tidak valid');
            const patientId = patientIdOf(req.query.patient_id);
            if (!patientId) return bad(res, 'ID pasien tidak valid');
            requireCloser(req.user);
            const reason = typeof req.query.reason === 'string' && req.query.reason.trim()
                ? req.query.reason : DEFAULT_VOID_REASON;
            await events().voidEvent(Number(req.params.id), patientId, {
                source: 'staff', actorId: actorOf(req), reason
            });
            await record(req, 'health_event_void', { patient_id: patientId, event_id: Number(req.params.id) });
            res.json({ success: true, data: { removed: true } });
        } catch (error) {
            fail(res, error);
        }
    });

    return router;
}

module.exports = createHealthEventsRouter();
module.exports.createHealthEventsRouter = createHealthEventsRouter;
