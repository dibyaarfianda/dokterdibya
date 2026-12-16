'use strict';

// Staff side of Stok Opname: blind counting. No response of this file carries system stock,
// a difference, a cost or the bill snapshot; submit answers only { success: true }.
// Shelf photos: staff only ever receive { id, uploaded_at }.
const express = require('express');
const { verifyToken, requirePermission } = require('../middleware/auth');
const { ROLE_IDS, isProtectedAccount } = require('../constants/roles');
const { listOpenForStaff } = require('../services/StockOpnameSessionService');
const { getSessionForCounter, saveItemCount, submitSession } = require('../services/StockOpnameCountService');
const photoService = require('../services/StockOpnamePhotoService');
const { receiveShelfPhoto } = require('../utils/stock-opname-photo-upload');
const logger = require('../utils/logger');

const router = express.Router();

const LOCK_CODES = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);

function respondError(res, error) {
    if (error && LOCK_CODES.has(error.code)) {
        return res.status(409).json({ success: false, message: 'Sedang diproses, coba lagi' });
    }
    if (error && error.statusCode) {
        return res.status(error.statusCode).json({
            success: false,
            code: error.code || null,
            message: error.message
        });
    }
    logger.error('Stock opname route error', { message: error?.message });
    return res.status(500).json({ success: false, message: 'Gagal memproses stok opname' });
}

function parseId(value) {
    const text = String(value);
    if (!/^[1-9]\d*$/.test(text)) return null;
    const n = Number(text);
    return Number.isSafeInteger(n) ? n : null;
}

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

function counterActor(req) {
    return {
        id: String(req.user.id),
        name: req.user.name || String(req.user.id),
        isDoctor: isProtectedAccount(req.user)
    };
}

const guard = [verifyToken, requirePermission('stock_opname.count'), noStore];

router.get('/sessions', ...guard, async (req, res) => {
    try {
        res.json({ success: true, data: await listOpenForStaff() });
    } catch (error) {
        respondError(res, error);
    }
});

router.get('/sessions/:id', ...guard, async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Sesi tidak valid' });
    try {
        res.json({ success: true, data: await getSessionForCounter(id, { doctor: false }) });
    } catch (error) {
        respondError(res, error);
    }
});

router.put('/sessions/:id/items/:itemId', ...guard, async (req, res) => {
    const id = parseId(req.params.id);
    const itemId = parseId(req.params.itemId);
    if (!id) return res.status(400).json({ success: false, message: 'Sesi tidak valid' });
    if (!itemId) return res.status(400).json({ success: false, message: 'Item tidak valid' });
    try {
        const data = await saveItemCount(id, itemId, req.body, counterActor(req), { doctor: false });
        res.json({ success: true, data });
    } catch (error) {
        respondError(res, error);
    }
});

// Ids are checked before the upload is read, so a bad request is never buffered.
function photoTarget(req, res, next) {
    const id = parseId(req.params.id);
    const itemId = parseId(req.params.itemId);
    if (!id) return res.status(400).json({ success: false, message: 'Sesi tidak valid' });
    if (!itemId) return res.status(400).json({ success: false, message: 'Item tidak valid' });
    if (req.params.photoId !== undefined && !parseId(req.params.photoId)) {
        return res.status(400).json({ success: false, message: 'Foto tidak valid' });
    }
    return next();
}

router.post('/sessions/:id/items/:itemId/photos', ...guard, photoTarget, receiveShelfPhoto, async (req, res) => {
    const buffer = req.file.buffer;
    req.file = null;
    try {
        const photo = await photoService.addPhoto({
            sessionId: parseId(req.params.id),
            itemId: parseId(req.params.itemId),
            buffer,
            actor: counterActor(req),
            doctor: false
        });
        res.json({ success: true, data: { id: photo.id, uploaded_at: photo.uploaded_at } });
    } catch (error) {
        respondError(res, error);
    }
});

router.delete('/sessions/:id/items/:itemId/photos/:photoId', ...guard, photoTarget, async (req, res) => {
    try {
        await photoService.removePhoto({
            sessionId: parseId(req.params.id),
            itemId: parseId(req.params.itemId),
            photoId: parseId(req.params.photoId),
            actor: counterActor(req),
            doctor: false
        });
        res.json({ success: true });
    } catch (error) {
        respondError(res, error);
    }
});

router.get('/photos/:photoId/file', ...guard, async (req, res) => {
    const photoId = parseId(req.params.photoId);
    if (!photoId) return res.status(400).json({ success: false, message: 'Foto tidak valid' });
    try {
        const file = await photoService.getPhotoFile({ photoId, doctor: false });
        // A photo id never changes content: the browser may keep it a day (private, never shared).
        res.set('Cache-Control', 'private, max-age=86400, immutable');
        res.type(file.contentType).send(file.buffer);
    } catch (error) {
        respondError(res, error);
    }
});

router.post('/sessions/:id/submit', ...guard, async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Sesi tidak valid' });
    try {
        await submitSession(id, counterActor(req), { doctor: false });
        // Blind count: never tell the counter the status, the requests or whether anything differed.
        res.json({ success: true });
    } catch (error) {
        respondError(res, error);
    }
});

module.exports = router;
