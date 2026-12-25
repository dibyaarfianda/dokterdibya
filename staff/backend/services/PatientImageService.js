'use strict';

/**
 * Buat Gambar, stage 1 (test accounts). One row in patient_image_requests per request:
 * translating -> translated | needs_info | rejected | translate_failed, then generating -> done | failed.
 *
 * Every count and status change that costs money happens under one named lock, so two taps or two
 * tabs cannot pass a limit together. Generation runs in the background; the page polls.
 */

const crypto = require('crypto');
const sharp = require('sharp');
const defaultLogger = require('../utils/logger');
const { LIMITS, IMAGE_FOLDER, STALE_MINUTES, isImageAvailable, totalPerDay } = require('../constants/patientImage');
const { APOLOGY, cleanRequest, unsafeRequest, composePrompt, suggestionFrom } = require('./PatientImageRules');

const LOCK = 'patient_image_quota';
const LIST_LIMIT = 30;
const REFERENCE_SIDE = 1024;
const REFERENCE_FORMATS = new Set(['jpeg', 'png', 'webp']);

const TEXTS = Object.freeze({
    NOT_AVAILABLE: 'Halaman ini belum tersedia.',
    LENGTH: `Tulis permintaan ${LIMITS.minText} sampai ${LIMITS.maxText} karakter.`,
    REFERENCE: 'Gambar referensi tidak dapat dibaca. Gunakan JPEG, PNG, atau WebP.',
    TRY_AGAIN: 'Belum bisa diproses. Silakan coba lagi.',
    TRANSLATION_LIMIT: 'Batas permintaan hari ini sudah tercapai. Silakan coba lagi besok.',
    IMAGE_LIMIT: `Batas ${LIMITS.imagesPerDay} gambar hari ini sudah tercapai. Silakan coba lagi besok.`,
    FAILURE_LIMIT: 'Beberapa gambar gagal dibuat hari ini. Silakan coba lagi besok.',
    TOTAL_LIMIT: 'Pembuatan gambar sedang penuh hari ini. Silakan coba lagi besok.',
    BUSY: 'Gambar sebelumnya masih dibuat. Mohon tunggu.',
    NOT_FOUND: 'Gambar tidak ditemukan.',
    BLOCKED: 'Gambar ini tidak bisa ditampilkan. Coba ubah ceritanya.',
    FAILED: 'Gambar gagal dibuat. Jatah gambar Anda tidak berkurang.'
});

class PatientImageError extends Error {
    constructor(code, status, message) {
        super(message);
        this.name = 'PatientImageError';
        this.code = code;
        this.status = status;
    }
}

function createPatientImageService({ db, ai, provider, storage, env = process.env, logger = defaultLogger }) {
    function assertAvailable(patientId) {
        if (!isImageAvailable(patientId, env)) throw new PatientImageError('NOT_AVAILABLE', 404, TEXTS.NOT_AVAILABLE);
    }

    async function withLock(work) {
        const connection = await db.getConnection();
        let locked = false;
        try {
            const [[row]] = await connection.query('SELECT GET_LOCK(?, 5) AS acquired', [LOCK]);
            locked = Number(row && row.acquired) === 1;
            if (!locked) throw new PatientImageError('TRY_AGAIN', 503, TEXTS.TRY_AGAIN);
            return await work(connection);
        } finally {
            if (locked) {
                await connection.query('SELECT RELEASE_LOCK(?)', [LOCK])
                    .catch((error) => logger.warn('[PatientImage] lock release failed', { message: error.message }));
            }
            connection.release();
        }
    }

    async function closeStale(connection, patientId) {
        await connection.query(
            `UPDATE patient_image_requests SET status = 'failed', error_code = 'interrupted', finished_at = NOW()
             WHERE patient_id = ? AND status = 'generating' AND started_at < NOW() - INTERVAL ${STALE_MINUTES} MINUTE`,
            [patientId]
        );
    }

    async function countsToday(connection, patientId) {
        const [[row]] = await connection.query(
            `SELECT
                COALESCE(SUM(created_at >= CURDATE()), 0) AS translations,
                COALESCE(SUM(started_at >= CURDATE() AND status IN ('generating','done')), 0) AS images,
                COALESCE(SUM(started_at >= CURDATE() AND status = 'failed'), 0) AS failures,
                COALESCE(SUM(status = 'generating'), 0) AS running
             FROM patient_image_requests
             WHERE patient_id = ? AND (created_at >= CURDATE() OR started_at >= CURDATE() OR status = 'generating')`,
            [patientId]
        );
        return Object.fromEntries(['translations', 'images', 'failures', 'running'].map((key) => [key, Number(row[key])]));
    }

    async function status(patientId) {
        if (!isImageAvailable(patientId, env)) return { available: false };
        await closeStale(db, patientId);
        const counts = await countsToday(db, patientId);
        return {
            available: true,
            remaining: counts.failures >= LIMITS.failuresPerDay ? 0 : Math.max(0, LIMITS.imagesPerDay - counts.images),
            per_day: LIMITS.imagesPerDay
        };
    }

    async function prepareReference(buffer) {
        if (!buffer) return null;
        try {
            const meta = await sharp(buffer).metadata();
            if (!REFERENCE_FORMATS.has(meta.format)) throw new Error('format');
            // Re-encoding drops the metadata (place, phone); the picture itself stays in memory only.
            return await sharp(buffer).rotate()
                .resize({ width: REFERENCE_SIDE, height: REFERENCE_SIDE, fit: 'inside', withoutEnlargement: true })
                .flatten({ background: '#ffffff' })
                .jpeg({ quality: 85 }).toBuffer();
        } catch (_error) {
            throw new PatientImageError('REFERENCE', 400, TEXTS.REFERENCE);
        }
    }

    function answer(id, output) {
        const summary = String(output.ringkasan || '').replace(/\s+/g, ' ').trim().slice(0, 600);
        if (output.status === 'ok') return { id, status: 'ok', summary };
        if (output.status === 'perlu_info') {
            return { status: 'perlu_info', summary: summary || 'Ceritakan bajunya, warnanya, posenya, atau tempatnya.' };
        }
        return { status: 'ditolak', summary: summary || APOLOGY, suggestion: suggestionFrom(summary) };
    }

    async function translate(patientId, { text, reference } = {}) {
        assertAvailable(patientId);
        const request = cleanRequest(text);
        if (request.length < LIMITS.minText || request.length > LIMITS.maxText) {
            throw new PatientImageError('LENGTH', 400, TEXTS.LENGTH);
        }
        if (unsafeRequest(request)) return answer(null, { status: 'ditolak' });
        const picture = await prepareReference(reference);

        const id = await withLock(async (connection) => {
            const counts = await countsToday(connection, patientId);
            if (counts.translations >= LIMITS.translationsPerDay) {
                throw new PatientImageError('TRANSLATION_LIMIT', 429, TEXTS.TRANSLATION_LIMIT);
            }
            const [result] = await connection.query(
                'INSERT INTO patient_image_requests (patient_id, has_reference) VALUES (?, ?)',
                [patientId, picture ? 1 : 0]
            );
            return result.insertId;
        });

        let output;
        try {
            output = await ai.translate({ text: request, reference: picture });
        } catch (error) {
            await db.query(
                "UPDATE patient_image_requests SET status = 'translate_failed', error_code = ? WHERE id = ?",
                [String(error.code || 'error').slice(0, 40), id]
            );
            if (error.code === 'refusal') return answer(null, { status: 'ditolak' });
            throw new PatientImageError('TRY_AGAIN', 503, TEXTS.TRY_AGAIN);
        }

        const reply = answer(id, output);
        const rowStatus = { ok: 'translated', perlu_info: 'needs_info', ditolak: 'rejected' }[output.status];
        const ok = output.status === 'ok';
        await db.query(
            'UPDATE patient_image_requests SET status = ?, summary = ?, fields = ?, prompt = ? WHERE id = ?',
            [rowStatus, reply.summary, ok ? JSON.stringify(output) : null, ok ? composePrompt(output) : null, id]
        );
        return reply;
    }

    async function start(patientId, id) {
        assertAvailable(patientId);
        const job = await withLock(async (connection) => {
            await closeStale(connection, patientId);
            const [[row]] = await connection.query(
                'SELECT id, status, prompt FROM patient_image_requests WHERE id = ? AND patient_id = ?', [id, patientId]
            );
            if (!row) throw new PatientImageError('NOT_FOUND', 404, TEXTS.NOT_FOUND);
            // A second tap on the same request just gets its current state.
            if (row.status === 'generating' || row.status === 'done') return null;
            if (row.status !== 'translated' || !row.prompt) throw new PatientImageError('TRY_AGAIN', 409, TEXTS.TRY_AGAIN);

            const counts = await countsToday(connection, patientId);
            if (counts.running > 0) throw new PatientImageError('BUSY', 409, TEXTS.BUSY);
            if (counts.images >= LIMITS.imagesPerDay) throw new PatientImageError('IMAGE_LIMIT', 429, TEXTS.IMAGE_LIMIT);
            if (counts.failures >= LIMITS.failuresPerDay) throw new PatientImageError('FAILURE_LIMIT', 429, TEXTS.FAILURE_LIMIT);
            const [[total]] = await connection.query(
                'SELECT COUNT(*) AS n FROM patient_image_requests WHERE started_at >= CURDATE()'
            );
            if (Number(total.n) >= totalPerDay(env)) throw new PatientImageError('TOTAL_LIMIT', 429, TEXTS.TOTAL_LIMIT);

            await connection.query("UPDATE patient_image_requests SET status = 'generating', started_at = NOW() WHERE id = ?", [id]);
            return { id, prompt: row.prompt };
        });
        if (job) service.running = make(patientId, job); // kept so a test can wait for it; never rejects
        return get(patientId, id);
    }

    async function make(patientId, { id, prompt }) {
        let key = null;
        try {
            const image = await provider.generate(prompt);
            let approved;
            try {
                approved = await ai.inspect(image);
            } catch (_error) {
                throw Object.assign(new Error('check_failed'), { code: 'check_failed' });
            }
            if (!approved) throw Object.assign(new Error('not_approved'), { code: 'not_approved' });
            const objectKey = `${IMAGE_FOLDER}/${id}-${crypto.randomBytes(12).toString('hex')}.jpg`;
            await storage.uploadBuffer(objectKey, image, 'image/jpeg');
            key = objectKey;
            const [result] = await db.query(
                `UPDATE patient_image_requests SET status = 'done', r2_key = ?, bytes = ?, finished_at = NOW()
                 WHERE id = ? AND status = 'generating'`,
                [key, image.length, id]
            );
            // Closed as interrupted (or deleted) meanwhile: the picture has no owner row.
            if (!result.affectedRows) await removeQuietly(key);
        } catch (error) {
            const code = String(error.code || 'error').slice(0, 40);
            logger.warn('[PatientImage] picture failed', { id, code });
            if (key) await removeQuietly(key);
            await db.query(
                `UPDATE patient_image_requests SET status = 'failed', error_code = ?, finished_at = NOW()
                 WHERE id = ? AND status = 'generating'`,
                [code, id]
            ).catch((dbError) => logger.error('[PatientImage] could not close a failed picture', { id, message: dbError.message }));
        }
    }

    async function removeQuietly(key) {
        await storage.deleteFile(key).catch((error) => logger.warn('[PatientImage] stored picture not deleted', { key, message: error.message }));
    }

    function view(row) {
        const item = { id: row.id, status: row.status, summary: row.summary, created_at: row.created_at };
        if (row.status === 'failed') {
            item.message = ['moderated', 'not_approved'].includes(row.error_code) ? TEXTS.BLOCKED : TEXTS.FAILED;
        }
        return item;
    }

    async function get(patientId, id) {
        assertAvailable(patientId);
        await closeStale(db, patientId);
        const [[row]] = await db.query(
            `SELECT id, status, summary, error_code, created_at FROM patient_image_requests
             WHERE id = ? AND patient_id = ? AND status IN ('translated','generating','done','failed')`,
            [id, patientId]
        );
        if (!row) throw new PatientImageError('NOT_FOUND', 404, TEXTS.NOT_FOUND);
        return view(row);
    }

    async function list(patientId) {
        assertAvailable(patientId);
        await closeStale(db, patientId);
        const [rows] = await db.query(
            `SELECT id, status, summary, error_code, created_at FROM patient_image_requests
             WHERE patient_id = ? AND status IN ('generating','done') ORDER BY id DESC LIMIT ${LIST_LIMIT}`,
            [patientId]
        );
        return rows.map(view);
    }

    async function file(patientId, id) {
        assertAvailable(patientId);
        const [[row]] = await db.query(
            "SELECT r2_key FROM patient_image_requests WHERE id = ? AND patient_id = ? AND status = 'done'", [id, patientId]
        );
        if (!row || !row.r2_key) throw new PatientImageError('NOT_FOUND', 404, TEXTS.NOT_FOUND);
        return storage.getFileBuffer(row.r2_key);
    }

    const service = { status, translate, start, get, list, file, running: Promise.resolve() };
    return service;
}

module.exports = { createPatientImageService, PatientImageError, TEXTS };
