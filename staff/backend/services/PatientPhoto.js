'use strict';

// Profile photo of a patient for the Inbox Pasien app (CLAUDE.md section 104).
// patients.photo_url is the picture of their Google account or an upload in our own storage.
const crypto = require('crypto');
const defaultDb = require('../db');
const logger = require('../utils/logger');
const { isKeyInFolders } = require('../utils/r2-file-scope');
const { EDGES, phonePhoto } = require('../utils/phone-photo');

const UPLOAD = '/api/r2/';
const TIMEOUT_MS = 8000;

// Changes with the photo, so that a phone may keep the old one; null = no photo.
function photoVersion(photoUrl) {
    return photoUrl ? crypto.createHash('sha256').update(photoUrl).digest('hex').slice(0, 12) : null;
}

// Only these two sources: the server must not fetch whatever address stands in the column.
function googlePhoto(photoUrl, size) {
    try {
        const url = new URL(photoUrl);
        return url.protocol === 'https:' && !url.port && /^lh\d\.googleusercontent\.com$/.test(url.hostname)
            ? url.href.replace(/=s\d+(-c)?$/, `=s${EDGES[size]}-c`) : null;
    } catch {
        return null;
    }
}

function createPatientPhoto({ db = defaultDb, fetch = globalThis.fetch, storage = () => require('./r2Storage') } = {}) {
    async function original(photoUrl, size) {
        if (photoUrl.startsWith(UPLOAD)) {
            const key = photoUrl.slice(UPLOAD.length);
            return isKeyInFolders(key, ['profile-photos']) ? storage().getFileBuffer(key) : null;
        }
        const address = googlePhoto(photoUrl, size);
        if (!address) return null;
        const response = await fetch(address, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
        return response.ok ? Buffer.from(await response.arrayBuffer()) : null;
    }

    // A WebP (size: small | large), or null when there is none or it cannot be read.
    async function load(patientId, size = 'small') {
        const [[patient]] = await db.query('SELECT photo_url FROM patients WHERE id = ?', [String(patientId)]);
        if (!patient?.photo_url) return null;
        try {
            const photo = await original(patient.photo_url, size);
            return photo && await phonePhoto(photo, size);
        } catch (error) {
            logger.warn('Patient photo not loaded', { code: error?.code || error?.name || 'unknown' });
            return null;
        }
    }

    return { load };
}

module.exports = { createPatientPhoto, photoVersion, patientPhoto: createPatientPhoto() };
