'use strict';

// Inbox Pasien app (staff phones): sign-in of a phone, the exchange of its cookie for a short staff token,
// and the notifications of that phone.
const express = require('express');
const defaultAuth = require('../middleware/auth');
const { authLimiter } = require('../middleware/rateLimiter');
const defaultActivityLogger = require('../services/activityLogger');
const { isInboxAppLive, staffInboxDevices } = require('../services/StaffInboxDevices');
const { staffInboxPush } = require('../services/StaffInboxPush');
const { patientPhoto } = require('../services/PatientPhoto');
const logger = require('../utils/logger');

const PUSH_STEPS = ['held', 'install', 'silent', 'default', 'denied', 'failed', 'refused', 'unset', 'off', 'iphone', 'unsupported'];
const COOKIE = 'staff_inbox_device';
const COOKIE_OPTIONS = { httpOnly: true, secure: true, sameSite: 'strict', path: '/api/staff-inbox' };

function readCookie(req) {
    const entry = String(req.headers.cookie || '').split(';').map(part => part.trim())
        .find(part => part.startsWith(`${COOKIE}=`));
    return entry ? entry.slice(COOKIE.length + 1) : '';
}

function setCookie(res, value, maxAge) {
    // Without an age the browser drops the cookie when the app is closed.
    res.cookie(COOKIE, value, maxAge ? { ...COOKIE_OPTIONS, maxAge } : COOKIE_OPTIONS);
}

function fail(res, status, code, message) {
    return res.status(status).json({ success: false, code, message });
}

function sessionEnded(res) {
    return fail(res, 401, 'DEVICE_SESSION_ENDED', 'Sesi di HP ini sudah berakhir. Silakan masuk lagi.');
}

function createStaffInboxRouter({
    devices = staffInboxDevices,
    push = staffInboxPush,
    photos = patientPhoto,
    auth = defaultAuth,
    limiter = authLimiter,
    activityLogger = defaultActivityLogger
} = {}) {
    const router = express.Router();

    // Errors stop here: only the code is logged, a database message can hold personal data.
    const handle = work => async (req, res, next) => {
        try {
            await work(req, res, next);
        } catch (error) {
            if (error?.status && error.code) return fail(res, error.status, error.code, error.message);
            logger.error('Inbox Pasien app request failed', { route: `${req.method} ${req.route?.path || ''}`, code: error?.code || 'unknown' });
            return fail(res, 500, 'SERVER_ERROR', 'Terjadi gangguan di server. Silakan coba lagi.');
        }
    };

    router.use((_req, res, next) => {
        res.set('Cache-Control', 'no-store');
        if (!isInboxAppLive()) return fail(res, 404, 'NOT_FOUND', 'Tidak ditemukan.');
        return next();
    });

    // A cross-site page cannot send this header.
    function requireAppHeader(req, res, next) {
        if (req.get('X-Staff-Inbox') !== '1') return fail(res, 400, 'APP_HEADER_REQUIRED', 'Permintaan tidak dikenali.');
        return next();
    }

    // Loads the phone of the cookie into req.staffInboxDevice.
    const requireDevice = handle(async (req, res, next) => {
        req.staffInboxDevice = await devices.deviceFor(readCookie(req));
        return req.staffInboxDevice ? next() : sessionEnded(res);
    });
    const cookieSession = [requireAppHeader, requireDevice];

    function requirePushReady(_req, res, next) {
        if (!push.publicKey()) return fail(res, 503, 'PUSH_NOT_READY', 'Notifikasi belum tersedia di server.');
        return next();
    }

    // The cookie outlives a lost permission or a closed account.
    const requireAccount = handle(async (req, _res, next) => {
        await devices.currentAccount(req.staffInboxDevice.staff_id);
        return next();
    });

    router.post('/devices', requireAppHeader, limiter, handle(async (req, res) => {
        const { email, password, remember, label } = req.body || {};
        if (typeof email !== 'string' || !email.trim() || typeof password !== 'string' || !password) {
            return fail(res, 400, 'CREDENTIALS_REQUIRED', 'Isi email dan password.');
        }
        const { cookie, maxAgeMs, session } = await devices.login({ email, password, remember, label });
        try {
            const clientIP = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || 'unknown';
            await activityLogger.log(session.user.id, session.user.name, 'Login', `Logged in to the Inbox Pasien app from ${clientIP}`);
        } catch (error) {
            logger.warn('Inbox Pasien app login not written to the activity log', { staffId: session.user.id, code: error?.code || 'unknown' });
        }
        try {
            // The phone gets a new session: the one it still carried must not keep ringing.
            await devices.revokeByCookie(readCookie(req));
        } catch (error) {
            logger.warn('Inbox Pasien app: previous session of the phone not ended', { staffId: session.user.id, code: error?.code || 'unknown' });
        }
        setCookie(res, cookie, maxAgeMs);
        return res.json({ success: true, data: session });
    }));

    router.post('/session', requireAppHeader, handle(async (req, res) => {
        const cookie = readCookie(req);
        const { session, maxAgeMs } = await devices.exchange(cookie);
        // The 30 days count from the last use, in the browser too.
        if (maxAgeMs) setCookie(res, cookie, maxAgeMs);
        return res.json({ success: true, data: session });
    }));

    // Also for a session that has ended already: the phone must always be able to sign out.
    router.delete('/session', requireAppHeader, handle(async (req, res) => {
        await devices.revokeByCookie(readCookie(req));
        res.clearCookie(COOKIE, COOKIE_OPTIONS);
        return res.json({ success: true, data: null });
    }));

    router.get('/push/key', cookieSession, requirePushReady, handle(async (_req, res) => {
        return res.json({ success: true, data: { public_key: push.publicKey() } });
    }));

    router.put('/push', cookieSession, requirePushReady, requireAccount, handle(async (req, res) => {
        if (!await push.register(req.staffInboxDevice.id, req.body?.subscription)) return sessionEnded(res);
        return res.json({ success: true, data: { push_enabled: true } });
    }));

    router.delete('/push', cookieSession, handle(async (req, res) => {
        await push.disable(req.staffInboxDevice.id);
        return res.json({ success: true, data: { push_enabled: false } });
    }));

    // Why a phone could not be registered. Only known words reach the log.
    router.post('/push/problem', cookieSession, handle(async (req, res) => {
        const { step, reason, installed } = req.body || {};
        logger.warn('Inbox Pasien push not on', {
            deviceId: req.staffInboxDevice.id,
            step: PUSH_STEPS.includes(step) ? step : 'unknown',
            reason: /^[A-Za-z_]{1,40}$/.test(reason) ? reason : '',
            installed: installed === true
        });
        return res.json({ success: true, data: null });
    }));

    router.post('/push/test', cookieSession, requirePushReady, requireAccount, handle(async (req, res) => {
        return res.json({ success: true, data: await push.test(req.staffInboxDevice.id) });
    }));

    // For <img>: no header of the app and no token, only the cookie of a signed-in phone.
    router.get('/patient-photo/:patientId', requireDevice, requireAccount, handle(async (req, res) => {
        const photo = await photos.load(req.params.patientId, req.query.size === 'large' ? 'large' : 'small');
        if (!photo) return fail(res, 404, 'NO_PHOTO', 'Tidak ada foto.');
        // The address changes with the photo.
        res.set('Cache-Control', 'private, max-age=86400');
        return res.type('image/webp').send(photo);
    }));

    router.get('/devices', auth.verifyStaffToken, auth.verifyActiveStaff, handle(async (req, res) => {
        const [own, current] = await Promise.all([devices.list(req.user.id), devices.deviceFor(readCookie(req))]);
        return res.json({ success: true, data: own.map(row => (row.id === current?.id ? { ...row, current: true } : row)) });
    }));

    router.delete('/devices/:id', auth.verifyStaffToken, auth.verifyActiveStaff, handle(async (req, res) => {
        if (!await devices.revoke(req.user.id, req.params.id)) {
            return fail(res, 404, 'DEVICE_NOT_FOUND', 'Perangkat tidak ditemukan.');
        }
        return res.json({ success: true, data: null });
    }));

    return router;
}

module.exports = { createStaffInboxRouter };
