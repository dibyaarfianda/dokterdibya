'use strict';

// Shelf photos of a stock opname count (spec 2026-12-17-stock-opname-photos-design.md).
// The phone sends its original photo; it lives only in memory here. The server makes its own
// WebP (EXIF rotation applied, long side at most 1280 px, quality 70, no metadata), stores that
// in the private R2 folder stock-opname-photos/ and drops the original. The original is never
// written to disk, R2 or the database and never logged.
// Blind count: staff only ever receive { id, uploaded_at } per photo.

const crypto = require('crypto');
const sharp = require('sharp');
const db = require('../db');
const logger = require('../utils/logger');
const r2Storage = require('./r2Storage');
const { stockLedgerError } = require('./StockLedgerService');
const { isKeyInFolders } = require('../utils/r2-file-scope');
const {
    PHOTO_MAX_PER_ITEM,
    PHOTO_LONG_SIDE,
    PHOTO_QUALITY,
    PHOTO_RETENTION_MONTHS,
    PHOTO_FOLDER
} = require('../constants/stockOpname');

const PHOTO_REQUIRED = 'Foto rak wajib sebelum menyimpan hitungan.';
const PHOTO_UNREADABLE = 'Foto tidak dapat dibaca. Ambil ulang fotonya.';
const PHOTO_TOO_BIG = 'Ukuran foto maksimal 15 MB.';
const PHOTO_LIMIT = 'Maksimal 3 foto per obat.';
const PHOTO_LAST = 'Minimal satu foto untuk hitungan ini.';
const PHOTO_NOT_FOUND = 'Foto tidak ditemukan';
const STORAGE_DOWN = 'Penyimpanan foto sedang bermasalah. Coba lagi.';
const ACCEPTED_FORMATS = new Set(['jpeg', 'png', 'webp']);
const ACCEPTED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const PURGE_PAGE = 200;
const UPLOADER_MAX = 100;

// Storage is r2Storage-shaped ({ isR2Configured, uploadBuffer, getFileBuffer, deleteFile }) so a
// test or the isolated QA script can inject a memory store.
let storage = r2Storage;
function setStorage(fake) {
    storage = fake || r2Storage;
}

// Loaded on use: StockOpnameCountService requires this file, so a top-level require would
// receive its unfinished exports.
function countService() {
    return require('./StockOpnameCountService');
}

function unreadable() {
    return stockLedgerError(PHOTO_UNREADABLE, 400);
}

function storageDown() {
    return stockLedgerError(STORAGE_DOWN, 503);
}

async function compressPhoto(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw unreadable();
    try {
        // sharp keeps its default input pixel limit, so a decompression bomb is refused.
        const meta = await sharp(buffer).metadata();
        if (!ACCEPTED_FORMATS.has(meta.format)) throw unreadable();
        const { data, info } = await sharp(buffer, { failOn: 'error' })
            .rotate()
            .resize({ width: PHOTO_LONG_SIDE, height: PHOTO_LONG_SIDE, fit: 'inside', withoutEnlargement: true })
            .webp({ quality: PHOTO_QUALITY })
            .toBuffer({ resolveWithObject: true });
        return { buffer: data, width: info.width, height: info.height, bytes: data.length };
    } catch (error) {
        throw unreadable();
    }
}

async function inTransaction(work) {
    const connection = await db.getConnection();
    try {
        await connection.beginTransaction();
        const result = await work(connection);
        await connection.commit();
        return result;
    } catch (error) {
        await connection.rollback();
        throw error;
    } finally {
        connection.release();
    }
}

// Plain reads before anything is compressed or uploaded, so a refused request costs no upload.
// The same rules are checked again under the row locks.
async function precheckAdd(sessionId, itemId, doctor) {
    const [sessions] = await db.query(
        'SELECT id, status, doctor_only FROM stock_opname_sessions WHERE id = ?',
        [sessionId]
    );
    const session = sessions && sessions[0];
    countService().assertVisible(session, doctor);
    if (session.status !== 'open') throw stockLedgerError('Sesi sudah dikirim', 409);

    const [items] = await db.query(
        'SELECT id FROM stock_opname_items WHERE id = ? AND session_id = ?',
        [itemId, sessionId]
    );
    if (!items || !items[0]) throw stockLedgerError('Item tidak ditemukan', 404);

    const [counts] = await db.query(
        'SELECT COUNT(*) AS photo_count FROM stock_opname_item_photos WHERE item_id = ?',
        [itemId]
    );
    if (Number(counts && counts[0] ? counts[0].photo_count : 0) >= PHOTO_MAX_PER_ITEM) {
        throw stockLedgerError(PHOTO_LIMIT, 400);
    }
}

async function lockItem(connection, sessionId, itemId) {
    const [rows] = await connection.query(
        'SELECT id, counted_qty FROM stock_opname_items WHERE id = ? AND session_id = ? FOR UPDATE',
        [itemId, sessionId]
    );
    const item = rows && rows[0];
    if (!item) throw stockLedgerError('Item tidak ditemukan', 404);
    return item;
}

// A key R2 does not have (already deleted, or never stored) is not a storage failure.
function isMissingObject(error) {
    if (!error) return false;
    const status = error.$metadata && error.$metadata.httpStatusCode;
    return error.name === 'NoSuchKey' || error.Code === 'NoSuchKey' || error.name === 'NotFound' || status === 404;
}

async function removeObjectQuietly(key) {
    try {
        await storage.deleteFile(key);
    } catch (error) {
        logger.warn('[StockOpnamePhoto] stored photo could not be deleted', { key, message: error.message });
    }
}

function uploaderName(actor) {
    const name = actor && (actor.name || actor.id);
    return String(name || 'unknown').slice(0, UPLOADER_MAX);
}

// Lock order: session row -> item row -> photo rows. R2 is called outside the transaction.
async function addPhoto({ sessionId, itemId, buffer, actor, doctor = false }) {
    await precheckAdd(sessionId, itemId, doctor);
    const image = await compressPhoto(buffer);
    if (!storage.isR2Configured()) throw storageDown();

    const key = `${PHOTO_FOLDER}/${Number(sessionId)}/${Number(itemId)}-${crypto.randomBytes(8).toString('hex')}.webp`;
    try {
        await storage.uploadBuffer(key, image.buffer, 'image/webp');
    } catch (error) {
        logger.error('[StockOpnamePhoto] upload failed', { message: error.message });
        throw storageDown();
    }

    try {
        return await inTransaction(async (connection) => {
            await countService().lockOpenSession(connection, sessionId, doctor);
            await lockItem(connection, sessionId, itemId);
            const [photoRows] = await connection.query(
                'SELECT id FROM stock_opname_item_photos WHERE item_id = ? FOR UPDATE',
                [itemId]
            );
            if ((photoRows || []).length >= PHOTO_MAX_PER_ITEM) throw stockLedgerError(PHOTO_LIMIT, 400);

            const [result] = await connection.query(
                `INSERT INTO stock_opname_item_photos
                 (item_id, session_id, r2_key, bytes, width, height, uploaded_by)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [Number(itemId), Number(sessionId), key, image.bytes, image.width, image.height, uploaderName(actor)]
            );
            const [rows] = await connection.query(
                'SELECT id, uploaded_at FROM stock_opname_item_photos WHERE id = ?',
                [result.insertId]
            );
            const row = rows && rows[0];
            return { id: Number(result.insertId), uploaded_at: row ? row.uploaded_at : null };
        });
    } catch (error) {
        await removeObjectQuietly(key);
        throw error;
    }
}

// File first, under the row locks, then the row: a storage failure rolls back and keeps the row
// (the retention job tries it again later), so no object is ever left without its row.
async function removePhoto({ sessionId, itemId, photoId, actor, doctor = false }) {
    await inTransaction(async (connection) => {
        await countService().lockOpenSession(connection, sessionId, doctor);
        const item = await lockItem(connection, sessionId, itemId);
        const [photoRows] = await connection.query(
            'SELECT id, r2_key FROM stock_opname_item_photos WHERE item_id = ? ORDER BY id FOR UPDATE',
            [itemId]
        );
        const photos = photoRows || [];
        const photo = photos.find((row) => Number(row.id) === Number(photoId));
        if (!photo) throw stockLedgerError(PHOTO_NOT_FOUND, 404);
        const counted = item.counted_qty !== null && item.counted_qty !== undefined;
        if (counted && photos.length <= 1) throw stockLedgerError(PHOTO_LAST, 400);

        // A key outside the photo folder is never deleted from R2; only its row goes.
        if (isKeyInFolders(photo.r2_key, [PHOTO_FOLDER])) {
            try {
                await storage.deleteFile(photo.r2_key);
            } catch (error) {
                if (!isMissingObject(error)) {
                    logger.error('[StockOpnamePhoto] delete failed', { photoId: Number(photo.id), message: error.message });
                    throw storageDown();
                }
            }
        }
        await connection.query(
            'DELETE FROM stock_opname_item_photos WHERE id = ? AND item_id = ?',
            [photo.id, Number(itemId)]
        );
    });
    // Audit line: who removed which photo. Never the key or any stock number.
    logger.info('[StockOpnamePhoto] photo removed', {
        actor: uploaderName(actor),
        sessionId: Number(sessionId),
        itemId: Number(itemId),
        photoId: Number(photoId)
    });
    return { success: true };
}

// Staff see photos only of sessions they can count in: open and not doctor-only.
async function getPhotoFile({ photoId, doctor = false }) {
    const [rows] = await db.query(
        `SELECT p.id, p.r2_key, s.status, s.doctor_only
         FROM stock_opname_item_photos p
         JOIN stock_opname_sessions s ON s.id = p.session_id
         WHERE p.id = ?`,
        [photoId]
    );
    const row = rows && rows[0];
    if (!row) throw stockLedgerError(PHOTO_NOT_FOUND, 404);
    if (!doctor && (Number(row.doctor_only) === 1 || row.status !== 'open')) {
        throw stockLedgerError(PHOTO_NOT_FOUND, 404);
    }
    if (!isKeyInFolders(row.r2_key, [PHOTO_FOLDER])) throw stockLedgerError(PHOTO_NOT_FOUND, 404);

    try {
        const buffer = await storage.getFileBuffer(row.r2_key);
        return { buffer, contentType: 'image/webp' };
    } catch (error) {
        if (isMissingObject(error)) throw stockLedgerError(PHOTO_NOT_FOUND, 404);
        logger.error('[StockOpnamePhoto] read failed', { key: row.r2_key, message: error.message });
        throw storageDown();
    }
}

async function listPhotosByItems(itemIds, queryable = db) {
    const ids = Array.from(new Set((itemIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0)));
    const map = new Map();
    if (ids.length === 0) return map;
    const [rows] = await queryable.query(
        `SELECT id, item_id, uploaded_at
         FROM stock_opname_item_photos
         WHERE item_id IN (?)
         ORDER BY item_id, id`,
        [ids]
    );
    for (const row of rows || []) {
        const key = Number(row.item_id);
        if (!map.has(key)) map.set(key, []);
        map.get(key).push({ id: Number(row.id), uploaded_at: row.uploaded_at });
    }
    return map;
}

// Doctor views: each row gets photos [{ id, uploaded_at, url }].
function withPhotoUrls(rows, itemIdOf, photoMap, urlOf) {
    return (rows || []).map((row) => {
        const itemId = itemIdOf(row);
        const photos = itemId === null || itemId === undefined ? [] : (photoMap.get(Number(itemId)) || []);
        return { ...row, photos: photos.map((photo) => ({ ...photo, url: urlOf(photo.id) })) };
    });
}

// Same day PHOTO_RETENTION_MONTHS earlier, local date parts; a day the target month does not have
// becomes its last day (31 Aug -> 28/29 Feb, never 3 Mar).
function retentionCutoff(now) {
    const target = new Date(now.getFullYear(), now.getMonth() - PHOTO_RETENTION_MONTHS, 1);
    const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
    return new Date(target.getFullYear(), target.getMonth(), Math.min(now.getDate(), lastDay),
        now.getHours(), now.getMinutes(), now.getSeconds());
}

// File first, then row. A photo whose file cannot be deleted keeps its row (tried again next day).
async function purgeExpiredPhotos(now = new Date()) {
    const cutoff = retentionCutoff(now);
    let deleted = 0;
    let failed = 0;
    let lastId = 0;
    for (;;) {
        const [rows] = await db.query(
            `SELECT id, r2_key FROM stock_opname_item_photos
             WHERE uploaded_at < ? AND id > ?
             ORDER BY id
             LIMIT ${PURGE_PAGE}`,
            [cutoff, lastId]
        );
        const page = rows || [];
        if (page.length === 0) break;
        for (const row of page) {
            lastId = Number(row.id);
            if (!isKeyInFolders(row.r2_key, [PHOTO_FOLDER])) {
                failed += 1;
                continue;
            }
            try {
                try {
                    await storage.deleteFile(row.r2_key);
                } catch (error) {
                    if (!isMissingObject(error)) throw error;
                }
                await db.query('DELETE FROM stock_opname_item_photos WHERE id = ?', [row.id]);
                deleted += 1;
            } catch (error) {
                failed += 1;
                logger.warn('[StockOpnamePhoto] expired photo not deleted', { id: row.id, message: error.message });
            }
        }
        if (page.length < PURGE_PAGE) break;
    }
    return { deleted, failed };
}

module.exports = {
    PHOTO_REQUIRED,
    PHOTO_UNREADABLE,
    PHOTO_TOO_BIG,
    PHOTO_LIMIT,
    PHOTO_LAST,
    STORAGE_DOWN,
    ACCEPTED_MIME_TYPES,
    setStorage,
    compressPhoto,
    addPhoto,
    removePhoto,
    getPhotoFile,
    listPhotosByItems,
    withPhotoUrls,
    purgeExpiredPhotos
};
