const express = require('express');
const { verifyToken, requireDoctorRole } = require('../middleware/auth');
const { getReconciliation } = require('../services/DrugAuditReconciliationService');
const {
    listAdjustmentRequests,
    approveAdjustmentRequest,
    rejectAdjustmentRequest,
    reconcileLateMovements,
    toRequestView,
    actorFromRequest
} = require('../services/StockAdjustmentRequestService');
const sessionService = require('../services/StockOpnameSessionService');
const countService = require('../services/StockOpnameCountService');
const baselineService = require('../services/StockOpnameBaselineService');
const batchRepairService = require('../services/BatchRepairService');
const photoService = require('../services/StockOpnamePhotoService');
const liabilityService = require('../services/StaffLiabilityService');
const costCorrectionService = require('../services/BatchCostCorrectionService');
const { receiveShelfPhoto } = require('../utils/stock-opname-photo-upload');
const activityLogger = require('../services/activityLogger');
const logger = require('../utils/logger');
const { isSuperadminRole } = require('../constants/roles');

const router = express.Router();

const LOCK_CODES = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);

function respondError(res, error, fallback = 'Gagal memproses audit obat', context = {}) {
    if (error && LOCK_CODES.has(error.code)) {
        return res.status(409).json({ success: false, message: 'Sedang diproses, coba lagi' });
    }
    const serverFault = !error?.statusCode || error.statusCode >= 500;
    if (serverFault) {
        logger.error('Drug audit route error',
            { code: error?.code, ...context, ...error?.data, message: error?.message });
    }
    if (error && error.statusCode) {
        return res.status(error.statusCode).json({
            success: false,
            code: error.code || null,
            message: error.message,
            // The data of a 500 is for the log only.
            ...(!serverFault && error.data !== undefined && { data: error.data })
        });
    }
    return res.status(500).json({ success: false, message: fallback });
}

function parseRequestId(value) {
    if (!/^[1-9]\d*$/.test(String(value))) return null;
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : null;
}

function doctorActor(req) {
    return { id: String(req.user.id), name: req.user.name || String(req.user.id), isDoctor: true };
}

function invalid(res, message) {
    return res.status(400).json({ success: false, message });
}

const photoFileUrl = (photoId) => `/api/drug-audit/opname/photos/${photoId}/file`;

// Doctor views: every row gets photos [{ id, uploaded_at, url }] of its opname item.
async function withPhotos(rows, itemIdOf) {
    const list = rows || [];
    const ids = list.map(itemIdOf).filter((id) => id !== null && id !== undefined).map(Number);
    const map = await photoService.listPhotosByItems(ids);
    return photoService.withPhotoUrls(list, itemIdOf, map, photoFileUrl);
}

router.get('/reconciliation', verifyToken, requireDoctorRole, async (req, res) => {
    try {
        const data = await getReconciliation({ onlyMismatch: req.query.only_mismatch === '1' });
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

router.get('/adjustment-requests', verifyToken, requireDoctorRole, async (req, res) => {
    try {
        const parsedLimit = Number.parseInt(req.query.limit, 10);
        const limit = Math.min(200, Math.max(1, Number.isNaN(parsedLimit) ? 50 : parsedLimit));
        const parsedOffset = Number.parseInt(req.query.offset, 10);
        const offset = Math.max(0, Number.isNaN(parsedOffset) ? 0 : parsedOffset);
        const status = req.query.status || 'pending';
        const { rows, total } = await listAdjustmentRequests({ status, limit, offset });
        const views = rows.map(toRequestView);
        res.json({
            success: true,
            data: await withPhotos(views, (row) => row.opname_item_id),
            pagination: { total, limit, offset }
        });
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/adjustment-requests/:id/approve', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Pengajuan tidak valid' });
    try {
        const data = await approveAdjustmentRequest(id, actorFromRequest(req), req.body?.decision_note);
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/adjustment-requests/:id/reject', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Pengajuan tidak valid' });
    try {
        const data = await rejectAdjustmentRequest(id, actorFromRequest(req), req.body?.decision_note);
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

// The approver states that stock written down after the count had left the shelf before it.
router.post('/adjustment-requests/:id/late-movements', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Pengajuan tidak valid' });
    try {
        const data = await reconcileLateMovements(id, actorFromRequest(req));
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

// ---- Tanggungan petugas: who bears an approved shortage and what has been paid (record only) ----

router.get('/liabilities', verifyToken, requireDoctorRole, async (req, res) => {
    try {
        const status = req.query.status === 'all' ? 'all' : 'open';
        const [data, staff] = await Promise.all([
            liabilityService.listLiabilities({ status }),
            liabilityService.listAssignableStaff()
        ]);
        res.json({ success: true, data, staff });
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/adjustment-requests/:id/liabilities', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return invalid(res, 'Pengajuan tidak valid');
    try {
        const actor = actorFromRequest(req);
        const data = await liabilityService.createForRequest(id, req.body, actor);
        await activityLogger.log(actor.id, actor.name, 'Create Staff Liability',
            `Tanggungan petugas dicatat untuk pengajuan #${id} (${data.ids.length} petugas)`);
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/liabilities/:id/payments', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return invalid(res, 'Tanggungan tidak valid');
    try {
        const actor = actorFromRequest(req);
        const data = await liabilityService.recordPayment(id, req.body, actor);
        await activityLogger.log(actor.id, actor.name, 'Record Staff Liability Payment',
            `Pembayaran tanggungan #${id} dicatat`);
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/liabilities/:id/waive', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return invalid(res, 'Tanggungan tidak valid');
    try {
        const actor = actorFromRequest(req);
        const data = await liabilityService.waiveLiability(id, req.body, actor);
        await activityLogger.log(actor.id, actor.name, 'Waive Staff Liability', `Tanggungan #${id} dihapus`);
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

// ---- Stok Opname, doctor side (system stock, differences, bill snapshot and Rupiah values) ----

router.get('/opname/sessions', verifyToken, requireDoctorRole, async (req, res) => {
    try {
        const parsedLimit = Number.parseInt(req.query.limit, 10);
        const limit = Math.min(100, Math.max(1, Number.isNaN(parsedLimit) ? 20 : parsedLimit));
        const parsedOffset = Number.parseInt(req.query.offset, 10);
        const offset = Math.max(0, Number.isNaN(parsedOffset) ? 0 : parsedOffset);
        const { rows, total } = await sessionService.listForDoctor({ limit, offset });
        res.json({ success: true, data: rows, pagination: { total, limit, offset } });
    } catch (error) {
        respondError(res, error);
    }
});

router.get('/opname/summary', verifyToken, requireDoctorRole, async (req, res) => {
    try {
        const [weekSpotStatus, baseline, doctorMismatches] = await Promise.all([
            sessionService.getCurrentWeekSpotStatus(new Date()),
            sessionService.getBaselineInfo(),
            baselineService.getDoctorMismatches()
        ]);
        res.json({ success: true, data: { weekSpotStatus, baseline, doctorMismatches } });
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/opname/sessions/spot', verifyToken, requireDoctorRole, async (req, res) => {
    try {
        res.json({ success: true, data: await sessionService.createSpotNow(doctorActor(req)) });
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/opname/sessions/full', verifyToken, requireDoctorRole, async (req, res) => {
    try {
        const data = await sessionService.createFullSession({ deadlineAt: req.body?.deadline_at }, doctorActor(req));
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/opname/sessions/doctor', verifyToken, requireDoctorRole, async (req, res) => {
    try {
        const data = await sessionService.createDoctorSession(
            { obatIds: req.body?.obat_ids, count: req.body?.count },
            doctorActor(req)
        );
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

router.get('/opname/sessions/:id', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return invalid(res, 'Sesi tidak valid');
    try {
        const detail = await sessionService.getSessionDetailForDoctor(id);
        res.json({ success: true, data: { ...detail, items: await withPhotos(detail.items, (item) => item.id) } });
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/opname/sessions/:id/cancel', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return invalid(res, 'Sesi tidak valid');
    try {
        res.json({ success: true, data: await sessionService.cancelSession(id, doctorActor(req)) });
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/opname/sessions/:id/baseline', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return invalid(res, 'Sesi tidak valid');
    try {
        const actor = doctorActor(req);
        const data = await baselineService.setBaseline(id, actor);
        await activityLogger.log(actor.id, actor.name, 'Set Stock Opname Baseline',
            `Sesi opname #${id} dijadikan baseline`);
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

router.get('/opname/sessions/:id/count', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return invalid(res, 'Sesi tidak valid');
    try {
        res.json({ success: true, data: await countService.getSessionForCounter(id, { doctor: true }) });
    } catch (error) {
        respondError(res, error);
    }
});

router.put('/opname/sessions/:id/items/:itemId', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    const itemId = parseRequestId(req.params.itemId);
    if (!id) return invalid(res, 'Sesi tidak valid');
    if (!itemId) return invalid(res, 'Item tidak valid');
    try {
        const data = await countService.saveItemCount(id, itemId, req.body, doctorActor(req), { doctor: true });
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

function photoTarget(req, res, next) {
    const id = parseRequestId(req.params.id);
    const itemId = parseRequestId(req.params.itemId);
    if (!id) return invalid(res, 'Sesi tidak valid');
    if (!itemId) return invalid(res, 'Item tidak valid');
    if (req.params.photoId !== undefined && !parseRequestId(req.params.photoId)) return invalid(res, 'Foto tidak valid');
    return next();
}

router.post('/opname/sessions/:id/items/:itemId/photos', verifyToken, requireDoctorRole, photoTarget, receiveShelfPhoto, async (req, res) => {
    const buffer = req.file.buffer;
    req.file = null;
    try {
        const photo = await photoService.addPhoto({
            sessionId: parseRequestId(req.params.id),
            itemId: parseRequestId(req.params.itemId),
            buffer,
            actor: doctorActor(req),
            doctor: true
        });
        res.json({ success: true, data: { id: photo.id, uploaded_at: photo.uploaded_at } });
    } catch (error) {
        respondError(res, error);
    }
});

router.delete('/opname/sessions/:id/items/:itemId/photos/:photoId', verifyToken, requireDoctorRole, photoTarget, async (req, res) => {
    try {
        await photoService.removePhoto({
            sessionId: parseRequestId(req.params.id),
            itemId: parseRequestId(req.params.itemId),
            photoId: parseRequestId(req.params.photoId),
            actor: doctorActor(req),
            doctor: true
        });
        res.json({ success: true });
    } catch (error) {
        respondError(res, error);
    }
});

router.get('/opname/photos/:photoId/file', verifyToken, requireDoctorRole, async (req, res) => {
    const photoId = parseRequestId(req.params.photoId);
    if (!photoId) return invalid(res, 'Foto tidak valid');
    try {
        const file = await photoService.getPhotoFile({ photoId, doctor: true });
        // A photo id never changes content: the browser may keep it a day (private, never shared).
        res.set('Cache-Control', 'private, max-age=86400, immutable');
        res.type(file.contentType).send(file.buffer);
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/opname/sessions/:id/submit', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return invalid(res, 'Sesi tidak valid');
    try {
        const data = await countService.submitSession(id, doctorActor(req), { doctor: true });
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/adjustment-requests/:id/recount', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return invalid(res, 'Pengajuan tidak valid');
    try {
        const data = await countService.requestRecount(
            id,
            { byDoctor: req.body?.by_doctor === true },
            doctorActor(req)
        );
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

// ---- Rapikan Batch: the doctor applies a count's expiry split to the batches (stock unchanged) ----

router.get('/batch-repair', verifyToken, requireDoctorRole, async (req, res) => {
    try {
        const candidates = await batchRepairService.listRepairCandidates();
        res.json({ success: true, data: await withPhotos(candidates, (row) => row.item_id) });
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/batch-repair/:itemId/apply', verifyToken, requireDoctorRole, async (req, res) => {
    const itemId = parseRequestId(req.params.itemId);
    if (!itemId) return invalid(res, 'Item tidak valid');
    try {
        res.json({ success: true, data: await batchRepairService.applyRepair(itemId, doctorActor(req)) });
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/batch-repair/:itemId/ignore', verifyToken, requireDoctorRole, async (req, res) => {
    const itemId = parseRequestId(req.params.itemId);
    if (!itemId) return invalid(res, 'Item tidak valid');
    try {
        res.json({ success: true, data: await batchRepairService.ignoreRepair(itemId, doctorActor(req)) });
    } catch (error) {
        respondError(res, error);
    }
});

router.get('/stock-card/:obatId', verifyToken, requireDoctorRole, async (req, res) => {
    const obatId = parseRequestId(req.params.obatId);
    if (!obatId) return invalid(res, 'Obat tidak valid');
    try {
        const data = await baselineService.getStockCard(obatId, { limit: req.query.limit, offset: req.query.offset });
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

// ---- Koreksi harga batch: requested by staff (inventory routes), decided here ----

const COST_CORRECTION_FAILED = 'Gagal memproses koreksi harga';

function invalidCorrectionId(res) {
    return res.status(400).json({ success: false, code: 'INVALID_ID', message: 'Pengajuan tidak valid' });
}

router.get('/cost-corrections', verifyToken, requireDoctorRole, async (req, res) => {
    try {
        const parsedLimit = Number.parseInt(req.query.limit, 10);
        const limit = Math.min(200, Math.max(1, Number.isNaN(parsedLimit) ? 50 : parsedLimit));
        const parsedOffset = Number.parseInt(req.query.offset, 10);
        const offset = Math.max(0, Number.isNaN(parsedOffset) ? 0 : parsedOffset);
        const { rows, total } = await costCorrectionService.listCorrections({ status: req.query.status, limit, offset });
        res.json({ success: true, data: rows, pagination: { total, limit, offset } });
    } catch (error) {
        respondError(res, error, COST_CORRECTION_FAILED);
    }
});

router.post('/cost-corrections/:id/approve', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return invalidCorrectionId(res);
    try {
        const { fingerprint, decision_note } = req.body || {};
        // From the database role: the role claim may be rewritten to "dokter" at login.
        const actor = { ...actorFromRequest(req), isDoctor: isSuperadminRole(Number(req.user.role_id)) };
        const data = await costCorrectionService.approveCorrection(id, actor, { fingerprint, decision_note });
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error, COST_CORRECTION_FAILED, { correctionId: id });
    }
});

router.post('/cost-corrections/:id/reject', verifyToken, requireDoctorRole, async (req, res) => {
    const id = parseRequestId(req.params.id);
    if (!id) return invalidCorrectionId(res);
    try {
        const data = await costCorrectionService.rejectCorrection(id, actorFromRequest(req), req.body?.decision_note);
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error, COST_CORRECTION_FAILED, { correctionId: id });
    }
});

module.exports = router;
