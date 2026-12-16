'use strict';

// Receives one shelf photo (multipart field "photo") into memory only. Never writes to disk and
// never logs the file. Mount it AFTER the login/permission guard and the id checks, so a refused
// request is not buffered.
const multer = require('multer');
const { PHOTO_MAX_BYTES } = require('../constants/stockOpname');
const {
    ACCEPTED_MIME_TYPES,
    PHOTO_UNREADABLE,
    PHOTO_TOO_BIG
} = require('../services/StockOpnamePhotoService');

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: PHOTO_MAX_BYTES, files: 1, fields: 10, parts: 11 },
    fileFilter: (req, file, cb) => {
        if (file.fieldname !== 'photo' || !ACCEPTED_MIME_TYPES.has(String(file.mimetype).toLowerCase())) {
            return cb(Object.assign(new Error(PHOTO_UNREADABLE), { photoRefused: true }));
        }
        return cb(null, true);
    }
}).single('photo');

function receiveShelfPhoto(req, res, next) {
    upload(req, res, (error) => {
        if (error) {
            req.file = null;
            if (error.code === 'LIMIT_FILE_SIZE') {
                return res.status(413).json({ success: false, message: PHOTO_TOO_BIG });
            }
            return res.status(400).json({ success: false, message: PHOTO_UNREADABLE });
        }
        if (!req.file || !Buffer.isBuffer(req.file.buffer) || req.file.buffer.length === 0) {
            return res.status(400).json({ success: false, message: PHOTO_UNREADABLE });
        }
        return next();
    });
}

module.exports = { receiveShelfPhoto };
