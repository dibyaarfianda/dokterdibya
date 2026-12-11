'use strict';

const express = require('express');
const { verifyToken, verifyPatientToken, verifyStaffToken, requirePermission, requireSuperadminOrAccountPermission } = require('../../middleware/auth');
const db = require('../../db');
const handlers = require('../../services/sunday-clinic/records');
const { normalizeMrId } = require('../../services/sunday-clinic/shared');
const {
    acquireSundayClinicAccountingDateGuard
} = require('../../services/SundayClinicClosingService');

const router = express.Router();

async function requireOpenAccountingDate(req, res, next) {
    try {
        const guard = await acquireSundayClinicAccountingDateGuard(db, {
            mrId: normalizeMrId(req.params.mrId)
        });
        let released = false;
        const releaseOnce = () => {
            if (released) return;
            released = true;
            Promise.resolve(guard.release()).catch(() => {});
        };
        res.once('finish', releaseOnce);
        res.once('close', releaseOnce);
        next();
    } catch (error) {
        next(error);
    }
}

router.get('/check-existing', verifyToken, handlers.getCheckExisting);
router.get('/directory', verifyToken, handlers.getDirectory);
router.get('/records/:mrId', verifyToken, handlers.getRecordsByMrId);
// Same auth chain as POST /api/medical-records for an anamnesa write.
router.post('/pre-anamnesa/:id/reviewed', verifyStaffToken,
    requirePermission('medical_records.create', 'medical_records.anamnesa_write'),
    handlers.postPreAnamnesaReviewed);
router.get('/records/:mrId/planned-sc', verifyToken, handlers.getPlannedScByMrId);
router.post('/records/:mrId/planned-sc/:surgeryId/cancel', verifyStaffToken, requirePermission('docboard.write'), handlers.cancelPlannedScByMrId);
router.post('/records/:mrId/:section', verifyToken, handlers.postRecordsByMrIdBySection);
router.get('/records/:mrId/prefill/medify', verifyToken, handlers.getRecordsByMrIdPrefillMedify);
router.get('/medify-sync/jobs/:mrId', verifyToken, handlers.getMedifySyncJobsByMrId);
router.get('/medify-sync/stats', verifyToken, handlers.getMedifySyncStats);
router.delete('/records/:mrId', verifyToken, requireSuperadminOrAccountPermission('medical_records.delete'), requireOpenAccountingDate, handlers.deleteRecordsByMrId);
router.patch('/records/:id/category', verifyToken, handlers.patchRecordsByIdCategory);

module.exports = router;
