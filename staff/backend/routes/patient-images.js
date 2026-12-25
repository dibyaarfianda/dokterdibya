'use strict';

/**
 * Buat Gambar (stage 1, test accounts only).
 *
 * GET  /api/patient/images/status         { success, available, remaining?, per_day? }
 * POST /api/patient/images/translate      form-data { text, reference? } -> { success, data: { id?, status, summary, suggestion? } }
 * GET  /api/patient/images                { success, data: [...] }
 * GET  /api/patient/images/:id            { success, data }
 * POST /api/patient/images/:id/generate   202 { success, data }; the page polls GET /:id
 * GET  /api/patient/images/:id/file       JPEG, needs the login (load it with fetch, not <img src>)
 *
 * The patient id comes only from the session. Responses never name the services behind it.
 */

const express = require('express');
const multer = require('multer');
const defaultLogger = require('../utils/logger');
const { verifyPatientToken: defaultVerifyPatientToken } = require('../middleware/auth');
const { LIMITS, isImageAvailable } = require('../constants/patientImage');
const { createPatientImageService, PatientImageError, TEXTS } = require('../services/PatientImageService');

const GENERIC_ERROR = 'Terjadi kesalahan. Silakan coba lagi.';

function noStore(req, res, next) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
}

function defaultService() {
    const { createPatientImageAi } = require('../services/PatientImageAi');
    const { createPatientImageProvider } = require('../services/PatientImageProvider');
    return createPatientImageService({
        db: require('../db'),
        ai: createPatientImageAi(),
        provider: createPatientImageProvider(),
        storage: require('../services/r2Storage')
    });
}

function createPatientImagesRouter({
    service,
    verifyPatientToken = defaultVerifyPatientToken,
    logger = defaultLogger,
    env = process.env
} = {}) {
    const router = express.Router();
    let created = service || null;
    const svc = () => (created = created || defaultService());

    const upload = multer({
        storage: multer.memoryStorage(),
        limits: { fileSize: LIMITS.maxReferenceBytes, files: 1, fields: 5 }
    }).single('reference');

    function fail(res, error) {
        if (error instanceof PatientImageError) {
            return res.status(error.status).json({ success: false, code: error.code, message: error.message });
        }
        logger.error('[PatientImages] Unexpected error', { name: error && error.name, message: error && error.message });
        return res.status(500).json({ success: false, message: GENERIC_ERROR });
    }

    const handle = (work) => async (req, res) => {
        try {
            await work(req, res);
        } catch (error) {
            fail(res, error);
        }
    };

    // Before multer, so an account without access cannot make the server read an upload.
    function requireAvailable(req, res, next) {
        if (isImageAvailable(req.patient.id, env)) return next();
        return res.status(404).json({ success: false, code: 'NOT_AVAILABLE', message: TEXTS.NOT_AVAILABLE });
    }

    function readUpload(req, res, next) {
        upload(req, res, (error) => {
            if (!error) return next();
            const message = error.code === 'LIMIT_FILE_SIZE' ? 'Ukuran gambar maksimal 10 MB.' : TEXTS.REFERENCE;
            return res.status(400).json({ success: false, code: 'REFERENCE', message });
        });
    }

    function idOf(req) {
        if (!/^\d{1,10}$/.test(req.params.id)) throw new PatientImageError('NOT_FOUND', 404, TEXTS.NOT_FOUND);
        return Number(req.params.id);
    }

    router.use(verifyPatientToken, noStore);

    router.get('/status', handle(async (req, res) => {
        res.json({ success: true, ...(await svc().status(req.patient.id)) });
    }));

    router.use(requireAvailable);

    router.post('/translate', readUpload, handle(async (req, res) => {
        const data = await svc().translate(req.patient.id, {
            text: req.body && req.body.text,
            reference: req.file ? req.file.buffer : null
        });
        res.json({ success: true, data });
    }));

    router.get('/', handle(async (req, res) => {
        res.json({ success: true, data: await svc().list(req.patient.id) });
    }));

    router.get('/:id', handle(async (req, res) => {
        res.json({ success: true, data: await svc().get(req.patient.id, idOf(req)) });
    }));

    router.post('/:id/generate', handle(async (req, res) => {
        res.status(202).json({ success: true, data: await svc().start(req.patient.id, idOf(req)) });
    }));

    router.get('/:id/file', handle(async (req, res) => {
        const image = await svc().file(req.patient.id, idOf(req));
        res.type('image/jpeg').send(image);
    }));

    return router;
}

module.exports = { createPatientImagesRouter };
