'use strict';

// Inbox Pasien app (staff phones): sign-in of a phone and the exchange of its cookie for a short staff token.
const express = require('express');
const defaultAuth = require('../middleware/auth');
const { authLimiter } = require('../middleware/rateLimiter');
const defaultActivityLogger = require('../services/activityLogger');
const { REMEMBER_MS, staffInboxDevices } = require('../services/StaffInboxDevices');
const logger = require('../utils/logger');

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

function createStaffInboxRouter({
    devices = staffInboxDevices,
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
        if (process.env.STAFF_INBOX_APP_LIVE !== 'true') return fail(res, 404, 'NOT_FOUND', 'Tidak ditemukan.');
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
        if (!req.staffInboxDevice) {
            return fail(res, 401, 'DEVICE_SESSION_ENDED', 'Sesi di HP ini sudah berakhir. Silakan masuk lagi.');
        }
        return next();
    });
    const cookieSession = [requireAppHeader, requireDevice];

    router.post('/devices', limiter, handle(async (req, res) => {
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
        setCookie(res, cookie, maxAgeMs);
        return res.json({ success: true, data: session });
    }));

    router.post('/session', cookieSession, handle(async (req, res) => {
        const cookie = readCookie(req);
        const session = await devices.exchange(cookie);
        // The 30 days count from the last use, in the browser too.
        if (req.staffInboxDevice.remember) setCookie(res, cookie, REMEMBER_MS);
        return res.json({ success: true, data: session });
    }));

    // Also for a session that has ended already: the phone must always be able to sign out.
    router.delete('/session', requireAppHeader, handle(async (req, res) => {
        await devices.revokeByCookie(readCookie(req));
        res.clearCookie(COOKIE, COOKIE_OPTIONS);
        return res.json({ success: true, data: null });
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
