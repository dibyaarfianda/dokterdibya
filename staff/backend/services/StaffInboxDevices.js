'use strict';

// Signed-in phones of the Inbox Pasien app: a long-lived device session (cookie)
// exchanged for a short staff token. Spec: docs/superpowers/specs/2026-12-30-staff-inbox-pwa-design.md
// Every time comes from `now`; the pool reads and writes DATETIME in WIB.
const crypto = require('crypto');
const defaultDb = require('../db');
const logger = require('../utils/logger');
const { accessControlService } = require('./AccessControlService');
const { staffTokenClaims } = require('./StaffTokenClaims');

const TOKEN_SECONDS = 15 * 60;
const REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
const SHORT_MS = 12 * 60 * 60 * 1000;
const COOKIE_PATTERN = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url
// Hash of a discarded random value: an unknown email takes as long as a wrong password.
const UNKNOWN_USER_HASH = '$2b$10$lKzHIx1Ssh4vt77cVsg.iupPPSoRzIFdxxAmCmrYNVpNs/5vGZpY.';

const FAILURES = {
    INVALID_CREDENTIALS: [401, 'Email atau password salah.'],
    DEVICE_SESSION_ENDED: [401, 'Sesi di HP ini sudah berakhir. Silakan masuk lagi.'],
    NOT_STAFF: [403, 'Akun ini bukan akun staf.'],
    ACCOUNT_INACTIVE: [403, 'Akun staf tidak aktif.'],
    NO_INBOX_ACCESS: [403, 'Akun Anda belum punya akses Inbox Pasien.'],
    MUST_CHANGE_PASSWORD: [403, 'Ganti password dulu di panel staf, lalu masuk lagi di sini.']
};

const USER_QUERY = `SELECT u.new_id, u.name, u.email, u.password_hash, u.role, u.role_id, u.user_type,
        u.is_superadmin, u.is_active, u.must_change_password, r.name AS resolved_role_name
    FROM users u
    LEFT JOIN roles r ON u.role_id = r.id`;

const PUSH_OFF = 'push_enabled = 0, push_endpoint = NULL, push_endpoint_hash = NULL, push_p256dh = NULL, push_auth = NULL';
const REVOKE = `UPDATE staff_inbox_devices SET revoked_at = ?, ${PUSH_OFF}`;

function isInboxAppLive() {
    return process.env.STAFF_INBOX_APP_LIVE === 'true';
}

// rights: the answer of AccessControlService.getEffectiveAccess.
function mayInInbox(rights, permission) {
    return rights.isDoctorProtected || rights.permissions.has(permission);
}

function failure(code) {
    const [status, message] = FAILURES[code];
    return Object.assign(new Error(message), { status, code });
}

function hashCookie(cookie) {
    if (typeof cookie !== 'string' || !COOKIE_PATTERN.test(cookie)) return null;
    return crypto.createHash('sha256').update(cookie).digest();
}

function cleanLabel(label) {
    const text = typeof label === 'string' ? label.trim() : '';
    return Array.from(text).slice(0, 80).join('') || 'HP';
}

function createStaffInboxDevices({
    db = defaultDb,
    bcrypt = require('bcryptjs'),
    jwt = require('jsonwebtoken'),
    access = accessControlService,
    now = () => new Date()
} = {}) {
    // What the account may do in the inbox; refuses an account that may not read it.
    async function inboxRights(staffId) {
        const rights = await access.getEffectiveAccess(staffId);
        if (!mayInInbox(rights, 'community_chat.view')) throw failure('NO_INBOX_ACCESS');
        return { canWrite: mayInInbox(rights, 'community_chat.write') };
    }

    // The account behind a signed-in phone, as it is now; refuses one that may no longer use the inbox.
    async function currentAccount(staffId) {
        const [[user]] = await db.query(`${USER_QUERY} WHERE u.new_id = ?`, [staffId]);
        if (!user || user.user_type !== 'staff' || Number(user.is_active) !== 1) throw failure('DEVICE_SESSION_ENDED');
        return { user, rights: await inboxRights(user.new_id) };
    }

    function buildSession(user, rights, device) {
        const claims = staffTokenClaims(user);
        return {
            token: jwt.sign(claims, process.env.JWT_SECRET, { expiresIn: TOKEN_SECONDS }),
            expires_in: TOKEN_SECONDS,
            user: { id: claims.id, name: claims.name },
            can_write: rights.canWrite,
            device: { id: device.id, push_enabled: Boolean(device.push_enabled) }
        };
    }

    async function login({ email, password, remember, label } = {}) {
        if (typeof email !== 'string' || typeof password !== 'string') throw failure('INVALID_CREDENTIALS');
        const [[user]] = await db.query(`${USER_QUERY} WHERE u.email = ?`, [email.trim().toLowerCase()]);
        const matches = await bcrypt.compare(password, user?.password_hash || UNKNOWN_USER_HASH);
        if (!user?.password_hash || !matches) throw failure('INVALID_CREDENTIALS');

        if (user.user_type !== 'staff') throw failure('NOT_STAFF');
        if (Number(user.is_active) !== 1) throw failure('ACCOUNT_INACTIVE');
        const rights = await inboxRights(user.new_id);
        if (Number(user.must_change_password)) throw failure('MUST_CHANGE_PASSWORD');

        const keep = remember === true;
        const cookie = crypto.randomBytes(32).toString('base64url');
        const at = now();
        // Reads the account again: a new password or a deactivation meanwhile signs out all phones, so also this one.
        const [saved] = await db.query(
            `INSERT INTO staff_inbox_devices
                (staff_id, token_hash, label, remember, created_at, last_used_at, expires_at)
             SELECT ?, ?, ?, ?, ?, ?, ? FROM users WHERE new_id = ? AND password_hash = ? AND is_active = 1`,
            [user.new_id, hashCookie(cookie), cleanLabel(label), keep ? 1 : 0, at, at,
                new Date(at.getTime() + (keep ? REMEMBER_MS : SHORT_MS)), user.new_id, user.password_hash]
        );
        if (!saved.affectedRows) throw failure('INVALID_CREDENTIALS');

        return {
            cookie,
            maxAgeMs: keep ? REMEMBER_MS : null,
            session: buildSession(user, rights, { id: saved.insertId, push_enabled: 0 })
        };
    }

    async function deviceFor(cookie) {
        const hash = hashCookie(cookie);
        if (!hash) return null;
        const [[device]] = await db.query(
            `SELECT id, staff_id, label, remember, push_enabled, expires_at FROM staff_inbox_devices
             WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
            [hash, now()]
        );
        return device || null;
    }

    async function exchange(cookie) {
        const device = await deviceFor(cookie);
        if (!device) throw failure('DEVICE_SESSION_ENDED');
        const { user, rights } = await currentAccount(device.staff_id);

        const at = now();
        // Without "Ingat password" the end stays where login put it.
        const [used] = await db.query(
            `UPDATE staff_inbox_devices SET last_used_at = ?, expires_at = IF(remember = 1, ?, expires_at)
             WHERE id = ? AND revoked_at IS NULL`,
            [at, new Date(at.getTime() + REMEMBER_MS), device.id]
        );
        if (!used.affectedRows) throw failure('DEVICE_SESSION_ENDED');
        return { maxAgeMs: device.remember ? REMEMBER_MS : null, session: buildSession(user, rights, device) };
    }

    async function revokeByCookie(cookie) {
        const hash = hashCookie(cookie);
        if (!hash) return false;
        const [result] = await db.query(`${REVOKE} WHERE token_hash = ? AND revoked_at IS NULL`, [now(), hash]);
        return result.affectedRows > 0;
    }

    async function list(staffId, connection = db) {
        const [rows] = await connection.query(
            `SELECT id, label, created_at, last_used_at, push_enabled FROM staff_inbox_devices
             WHERE staff_id = ? AND revoked_at IS NULL AND expires_at > ?
             ORDER BY last_used_at DESC, id DESC`,
            [staffId, now()]
        );
        return rows.map(row => ({ ...row, push_enabled: Boolean(row.push_enabled) }));
    }

    async function revoke(staffId, deviceId, connection = db) {
        if (!/^[1-9]\d{0,9}$/.test(String(deviceId))) return false;
        const [result] = await connection.query(
            `${REVOKE} WHERE staff_id = ? AND id = ? AND revoked_at IS NULL`,
            [now(), staffId, Number(deviceId)]
        );
        return result.affectedRows > 0;
    }

    async function revokeAll(staffId, connection = db) {
        const [result] = await connection.query(`${REVOKE} WHERE staff_id = ? AND revoked_at IS NULL`, [now(), staffId]);
        return result.affectedRows;
    }

    // The new password is already saved: a failure here is logged and never undoes it.
    async function revokeAllAfterPasswordChange(staffId) {
        try {
            await revokeAll(staffId);
        } catch (error) {
            logger.error('Inbox Pasien devices not signed out after a password change', { staffId, code: error?.code || 'unknown' });
        }
    }

    return { login, exchange, deviceFor, currentAccount, revokeByCookie, list, revoke, revokeAll, revokeAllAfterPasswordChange };
}

module.exports = {
    PUSH_OFF, isInboxAppLive, mayInInbox, createStaffInboxDevices, staffInboxDevices: createStaffInboxDevices()
};
