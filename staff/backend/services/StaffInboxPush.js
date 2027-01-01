'use strict';

// Phone notifications of the Inbox Pasien app: one for every patient message in a private
// conversation and for every message of a colleague in the staff chat. Spec: docs/superpowers/specs/2026-12-30-staff-inbox-pwa-design.md, section 6.
// The payload and the log never hold the message text.
const crypto = require('crypto');
const webpush = require('web-push');
const defaultDb = require('../db');
const logger = require('../utils/logger');
const { accessControlService } = require('./AccessControlService');
const { validateSubscription } = require('./AssistantDafPushService');
const { PUSH_OFF, isInboxAppLive, mayInInbox } = require('./StaffInboxDevices');

const OPTIONS = { TTL: 86400, urgency: 'high', timeout: 10000 };
const RETRY_MS = 5000;
const TEAM = '@staf'; // the staff chat in the app: staff-inbox/core.js and sw.js
const REMIND_MS = 3 * 24 * 60 * 60 * 1000;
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

    // Null when the push service took it, else what went wrong.
    async function send(device, payload) {
        try {
            await sender({ endpoint: device.push_endpoint, keys: { p256dh: device.push_p256dh, auth: device.push_auth } }, payload, OPTIONS);
            return null;
        } catch (error) {
            return { statusCode: error?.statusCode, code: error?.code || 'unknown' };
        }
    }

    // A phone that was signed out or changed hands during the pause must not get the name of a patient.
    async function sameSubscription(device) {
        try {
            const [current] = await liveDevices(' AND id = ?', [device.id]);
            return Boolean(current?.push_endpoint_hash.equals(device.push_endpoint_hash));
        } catch {
            return false;
        }
    }

    // True when the push service took it. A subscription that no longer exists is removed.
    async function deliver(device, payload, { again = false } = {}) {
        let problem = await send(device, payload);
        // Busy, broken or no answer: once more. The notification has the same tag, so it never shows twice.
        if (problem && again && (!problem.statusCode || problem.statusCode === 429 || problem.statusCode >= 500)) {
            await new Promise(resolve => setTimeout(resolve, RETRY_MS));
            if (await sameSubscription(device)) problem = await send(device, payload);
        }
        if (!problem) return true;
        // Never the error itself: it carries the address of the phone.
        logger.warn('Inbox Pasien push failed', { device_id: device.id, ...(problem.statusCode ? { statusCode: problem.statusCode } : { code: problem.code }) });
        if ([404, 410].includes(problem.statusCode)) await forget(device);
        return false;
    }

    async function ring(devices, content) {
        const payload = JSON.stringify(content);
        const results = await Promise.all(devices.map(device => deliver(device, payload, { again: true })));
        const sent = results.filter(Boolean).length;
        return { sent, failed: results.length - sent };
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
        const counts = await ring(await onlyAllowed(await liveDevices()), {
            type: 'patient_message',
            slug: room.slug,
            message_id: message.id, // the phone counts the messages of a patient by it
            title: room.direct_patient_name || `Pasien ${room.direct_patient_id}`,
            body: 'Pesan baru di Inbox Pasien'
        });
        logger.info('Inbox Pasien push', { message_id: message.id, ...counts });
        return counts;
    }

    // The staff chat: every phone except those of the author.
    async function notifyStaffMessage(message) {
        if (!message || !isOpen()) return { sent: 0, failed: 0 };
        const phones = (await liveDevices()).filter(device => String(device.staff_id) !== String(message.user_id));
        const counts = await ring(await onlyAllowed(phones), {
            type: 'staff_message',
            slug: TEAM,
            message_id: message.id,
            title: 'Chat Staf',
            body: `Pesan baru dari ${message.user_name || 'staf'}`
        });
        logger.info('Staff chat push', { message_id: message.id, ...counts });
        return counts;
    }

    // A phone whose 30 days run out stops ringing without a sign. Opening the app starts them again.
    async function remindEnding() {
        if (!isOpen()) return { sent: 0, failed: 0 };
        const until = new Date(now().getTime() + REMIND_MS);
        const counts = await ring(await onlyAllowed(await liveDevices(' AND remember = 1 AND expires_at <= ?', [until])), {
            type: 'reminder', title: 'Inbox Pasien', body: 'Buka Inbox Pasien supaya notifikasi tetap menyala.'
        });
        logger.info('Inbox Pasien reminder', counts);
        return counts;
    }

    // Those of staffIds for whom this app rings.
    async function staffWithPush(staffIds) {
        if (!staffIds.length || !isOpen()) return new Set();
        const devices = await onlyAllowed(await liveDevices(' AND staff_id IN (?)', [staffIds]));
        return new Set(devices.map(device => String(device.staff_id)));
    }

    return { publicKey, register, disable, test, notifyPatientMessage, notifyStaffMessage, remindEnding, staffWithPush };
}

module.exports = { createStaffInboxPush, staffInboxPush: createStaffInboxPush() };
