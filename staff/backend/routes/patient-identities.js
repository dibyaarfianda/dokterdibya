'use strict';

/**
 * NIK, staff side. Views need patients.view, everything else patients.edit (accessControlRegistry).
 *
 * GET    /api/patient-identities/:patientId          masked NIK, status, other accounts with the same NIK
 * POST   /api/patient-identities/:patientId/reveal   the full NIK; always written to the activity log
 * PUT    /api/patient-identities/:patientId          { nik, owner, no_nik_reason }
 * POST   /api/patient-identities/:patientId/check    { method: 'ktp'|'kk' }
 * DELETE /api/patient-identities/:patientId/check
 *
 * The activity log holds the patient id, never the NIK.
 */

const express = require('express');
const defaultLogger = require('../utils/logger');
const { verifyStaffToken: defaultVerifyStaffToken } = require('../middleware/auth');
const { PatientIdentityError } = require('../services/PatientIdentity');

const PATIENT_ID = /^[A-Za-z0-9_-]{1,32}$/;

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

function createPatientIdentitiesRouter({
    service, activityLogger, verifyStaffToken = defaultVerifyStaffToken, logger = defaultLogger
} = {}) {
    const router = express.Router();
    const identity = () => service || require('../services/PatientIdentity').getPatientIdentity();
    const audit = () => activityLogger || require('../services/activityLogger');
    const actorName = req => (req.user && (req.user.name || req.user.id)) || 'Staf';
    const record = (req, action) => audit().log(req.user && req.user.id, req.user && req.user.name, action,
        JSON.stringify({ patient_id: req.params.patientId }));

    const handle = work => async (req, res) => {
        try {
            if (!PATIENT_ID.test(req.params.patientId)) {
                return res.status(400).json({ success: false, message: 'ID pasien tidak valid' });
            }
            return res.json({ success: true, data: await work(req) });
        } catch (error) {
            if (error instanceof PatientIdentityError) {
                return res.status(error.status).json({ success: false, code: error.code, field: error.field, message: error.message });
            }
            logger.error('[PatientIdentities] Unexpected error', { code: error.code || error.message });
            return res.status(500).json({ success: false, message: 'NIK gagal diproses. Silakan coba lagi.' });
        }
    };
    const recordQuietly = (req, action) => Promise.resolve().then(() => record(req, action))
        .catch(error => logger.warn('[PatientIdentities] Activity log failed', { action, code: error.code || error.name }));

    router.get('/:patientId', verifyStaffToken, noStore, handle(req => identity().getForStaff(req.params.patientId)));

    router.post('/:patientId/reveal', verifyStaffToken, noStore, handle(async (req) => {
        const nik = await identity().reveal(req.params.patientId);
        // Logged first: without a log line (log() answers null on a failure) the number is not shown.
        if (!await record(req, 'Lihat NIK Pasien')) throw new Error('ACTIVITY_LOG_FAILED');
        return { nik };
    }));

    router.put('/:patientId', verifyStaffToken, noStore, handle(async (req) => {
        const { nik, owner, no_nik_reason } = req.body || {};
        const data = await identity().saveByStaff(req.params.patientId, { nik, owner, no_nik_reason }, actorName(req));
        await recordQuietly(req, 'Isi NIK Pasien');
        return data;
    }));

    router.post('/:patientId/check', verifyStaffToken, noStore, handle(async (req) => {
        const data = await identity().setCheck(req.params.patientId, String((req.body || {}).method || ''), actorName(req));
        await recordQuietly(req, 'NIK Pasien Sudah Dicek');
        return data;
    }));

    router.delete('/:patientId/check', verifyStaffToken, noStore, handle(async (req) => {
        const data = await identity().setCheck(req.params.patientId, null, actorName(req));
        await recordQuietly(req, 'Batalkan Cek NIK Pasien');
        return data;
    }));

    return router;
}

module.exports = createPatientIdentitiesRouter();
module.exports.createPatientIdentitiesRouter = createPatientIdentitiesRouter;
