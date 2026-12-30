'use strict';

// Phone notifications of the Inbox Pasien app: one for every patient message in a private
// conversation. Spec: docs/superpowers/specs/2026-12-30-staff-inbox-pwa-design.md, section 6.
// The payload and the log never hold the message text.
const crypto = require('crypto');
const webpush = require('web-push');
const defaultDb = require('../db');
const logger = require('../utils/logger');
const { accessControlService } = require('./AccessControlService');
const { validateSubscription } = require('./AssistantDafPushService');
const { PUSH_OFF, isInboxAppLive, mayInInbox } = require('./StaffInboxDevices');

const OPTIONS = { TTL: 86400, urgency: 'high', timeout: 10000 };
const TURN_OFF = `UPDATE staff_inbox_devices SET ${PUSH_OFF}`;

function createStaffInboxPush({
    db = defaultDb,
    access = accessControlService,
    sender = webpush.sendNotification.bind(webpush),
    vapid = require('./DocBoardPushService'), // sets the VAPID details of web-push when it loads
    now = () => new Date()
} = {}) {
    function publicKey() {
        return vapid.isReady() ? vapid.getVapidPublicKey() : null;
    }

    const isOpen = () => isInboxAppLive() && vapid.isReady();

    async function liveDevices(filter = '', params = []) {
        const [rows] = await db.query(
            `SELECT id, staff_id, push_endpoint, push_endpoint_hash, push_p256dh, push_auth FROM staff_inbox_devices
             WHERE push_enabled = 1 AND revoked_at IS NULL AND expires_at > ?${filter}`,
            [now(), ...params]
        );
        return rows;
    }

    async function mayRing(staffId) {
        try {
            const rights = await access.getEffectiveAccess(staffId);
            return rights.isActive && mayInInbox(rights, 'community_chat.view');
        } catch (error) {
            // ACCESS_DENIED: the account is gone or is no staff account.
            if (error?.code !== 'ACCESS_DENIED') logger.warn('Inbox Pasien push: staff rights not read', { staffId, code: error?.code || 'unknown' });
            return false;
        }
    }

    // Rights are read once per staff member, not per device.
    async function onlyAllowed(devices) {
        const staffIds = [...new Set(devices.map(device => device.staff_id))];
        const allowed = await Promise.all(staffIds.map(mayRing));
        const ring = new Set(staffIds.filter((_id, index) => allowed[index]));
        return devices.filter(device => ring.has(device.staff_id));
    }

    // True when the push service took it. A subscription that no longer exists is removed.
    async function deliver(device, payload) {
        try {
            await sender({ endpoint: device.push_endpoint, keys: { p256dh: device.push_p256dh, auth: device.push_auth } }, payload, OPTIONS);
            return true;
        } catch (error) {
            // Never the error itself: it carries the address of the phone.
            logger.warn('Inbox Pasien push failed', { device_id: device.id, ...(error?.statusCode ? { statusCode: error.statusCode } : { code: error?.code || 'unknown' }) });
            if ([404, 410].includes(error?.statusCode)) await forget(device);
            return false;
        }
    }

    // Only the subscription that failed: the phone may have registered a new one meanwhile.
    async function forget(device) {
        try {
            await db.query(`${TURN_OFF} WHERE id = ? AND push_endpoint_hash = ?`, [device.id, device.push_endpoint_hash]);
        } catch (error) {
            logger.warn('Inbox Pasien push: ended subscription not removed', { device_id: device.id, code: error?.code || 'unknown' });
        }
    }

    // False when the device was signed out or expired meanwhile.
    async function register(deviceId, input) {
        let subscription;
        try {
            subscription = validateSubscription(input);
        } catch {
            throw Object.assign(new Error('Langganan notifikasi tidak valid.'), { status: 400, code: 'PUSH_INVALID' });
        }
        const { endpoint, keys } = subscription;
        const hash = crypto.createHash('sha256').update(endpoint).digest();
        const save = async () => {
            // One phone rings for one staff member: the last one that signed in on it.
            await db.query(`${TURN_OFF} WHERE push_endpoint_hash = ? AND id <> ?`, [hash, deviceId]);
            const [saved] = await db.query(
                `UPDATE staff_inbox_devices
                 SET push_enabled = 1, push_endpoint = ?, push_endpoint_hash = ?, push_p256dh = ?, push_auth = ?
                 WHERE id = ? AND revoked_at IS NULL AND expires_at > ?`,
                [endpoint, hash, keys.p256dh, keys.auth, deviceId, now()]
            );
            return saved.affectedRows > 0;
        };
        try {
            return await save();
        } catch (error) {
            // Another device took this endpoint between the two statements.
            if (error?.code !== 'ER_DUP_ENTRY') throw error;
            return save();
        }
    }

    async function disable(deviceId) {
        await db.query(`${TURN_OFF} WHERE id = ?`, [deviceId]);
    }

    async function test(deviceId) {
        const [device] = await liveDevices(' AND id = ?', [deviceId]);
        if (!device) return { sent: false };
        const payload = JSON.stringify({ type: 'test', title: 'Inbox Pasien', body: 'Notifikasi berfungsi.' });
        return { sent: await deliver(device, payload) };
    }

    async function notifyPatientMessage(room, message, author) {
        if (!isOpen() || Number(room.is_direct) !== 1 || Number(room.is_archived) === 1 || author?.userType !== 'patient') {
            return { sent: 0, failed: 0 };
        }
        const devices = await onlyAllowed(await liveDevices());
        let results = [];
        if (devices.length) {
            const payload = JSON.stringify({
                type: 'patient_message',
                slug: room.slug,
                title: room.direct_patient_name || `Pasien ${room.direct_patient_id}`,
                body: 'Pesan baru di Inbox Pasien'
            });
            results = await Promise.all(devices.map(device => deliver(device, payload)));
        }
        const sent = results.filter(Boolean).length;
        const counts = { sent, failed: results.length - sent };
        logger.info('Inbox Pasien push', { message_id: message.id, ...counts });
        return counts;
    }

    // Those of staffIds for whom this app rings.
    async function staffWithPush(staffIds) {
        if (!staffIds.length || !isOpen()) return new Set();
        const devices = await onlyAllowed(await liveDevices(' AND staff_id IN (?)', [staffIds]));
        return new Set(devices.map(device => String(device.staff_id)));
    }

    return { publicKey, register, disable, test, notifyPatientMessage, staffWithPush };
}

module.exports = { createStaffInboxPush, staffInboxPush: createStaffInboxPush() };
