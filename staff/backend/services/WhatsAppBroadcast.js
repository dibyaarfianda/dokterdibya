const { sanitizeParam } = require('../config/whatsapp-templates');
const { wibMinutes } = require('./ClinicStartTime');

const PURPOSE = 'pengumuman_klinik';
const DEFAULT_DAILY_LIMIT = 250;
const DEFAULT_PERSONAL_RESERVE = 100;
const DEFAULT_MARKETING_PRICE_IDR = 586;
const TAX_FACTOR = 1.11;
const MAX_PER_TICK = 30;
const INSERT_BATCH = 100;
const FIRST_HOUR = 8;
const LAST_HOUR_EXCLUSIVE = 20;
const MIN_PHONE_DIGITS = 10;
const SEND_GAP_MS = 1000;

function csv(value) {
    return String(value || '').split(',').map(s => s.trim()).filter(Boolean);
}

function createWhatsAppBroadcast({
    db, sender, notifier, env = process.env, now = () => new Date(), logger, whatsapp,
    sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
} = {}) {
    const database = db || require('../db');
    const log = logger || require('../utils/logger');
    const wa = () => whatsapp || require('./whatsappService');
    let lazySender = null;
    const getSender = () => {
        if (sender) return sender;
        if (!lazySender) lazySender = require('./WhatsAppTemplateSender').createWhatsAppTemplateSender();
        return lazySender;
    };
    const getNotifier = () => notifier || require('./PatientWhatsAppNotifier').getPatientWhatsAppNotifier();

    function isLive() {
        return env.WA_ANNOUNCE_LIVE === 'true';
    }

    function budgetNumbers() {
        const limit = Number(env.WA_DAILY_RECIPIENT_LIMIT || DEFAULT_DAILY_LIMIT);
        const reserve = Number(env.WA_DAILY_PERSONAL_RESERVE || DEFAULT_PERSONAL_RESERVE);
        return { limit, reserve };
    }

    // Consenting, not deleted, usable number, not opted out, inside the pilot list when set.
    async function loadRecipients() {
        const pilot = csv(env.WA_NOTIFY_PATIENTS);
        const params = [];
        let pilotSql = '';
        if (pilot.length > 0) {
            pilotSql = ' AND id IN (?)';
            params.push(pilot);
        }
        const [patients] = await database.query(
            `SELECT id, full_name, COALESCE(NULLIF(whatsapp,''), phone) AS phone
             FROM patients
             WHERE wa_consent = 1 AND (status != 'deleted' OR status IS NULL)${pilotSql}
             ORDER BY id`,
            params
        );
        const [optRows] = await database.query('SELECT phone FROM wa_opt_outs');
        const optedOut = new Set((optRows || []).map(r => String(r.phone)));

        const result = [];
        for (const patient of patients || []) {
            if (!patient.phone || !String(patient.phone).trim()) continue;
            const normalized = wa().formatPhoneNumber(String(patient.phone));
            if (!normalized || String(normalized).replace(/\D/g, '').length < MIN_PHONE_DIGITS) continue;
            if (optedOut.has(String(normalized))) continue;
            result.push({ id: patient.id, phone: normalized });
        }
        return result;
    }

    async function estimate() {
        const recipients = (await loadRecipients()).length;
        const { limit, reserve } = budgetNumbers();
        const price = Number(env.WA_PRICE_MARKETING_IDR || DEFAULT_MARKETING_PRICE_IDR);
        return {
            recipients,
            cost_idr: Math.ceil(recipients * price * TAX_FACTOR),
            days: Math.max(1, Math.ceil(recipients / Math.max(1, limit - reserve)))
        };
    }

    async function enqueue(announcement, createdBy) {
        if (!isLive()) return { queued: 0, reason: 'not_live' };

        const announcementId = announcement.id;
        const [existing] = await database.query(
            'SELECT id FROM wa_broadcasts WHERE announcement_id = ? LIMIT 1', [announcementId]
        );
        if (existing && existing.length > 0) return { queued: 0, reason: 'already_queued' };

        const recipients = await loadRecipients();
        try {
            await database.query(
                'INSERT INTO wa_broadcasts (announcement_id, status, total, created_by) VALUES (?, ?, ?, ?)',
                [announcementId, recipients.length > 0 ? 'sending' : 'done', recipients.length, createdBy || null]
            );
        } catch (err) {
            if (err && err.code === 'ER_DUP_ENTRY') return { queued: 0, reason: 'already_queued' };
            throw err;
        }

        for (let i = 0; i < recipients.length; i += INSERT_BATCH) {
            const values = recipients.slice(i, i + INSERT_BATCH).map(r => [
                'outbound', PURPOSE, 'announcement', `${announcementId}:${r.id}`, r.id, r.phone, PURPOSE, 'queued'
            ]);
            await database.query(
                `INSERT IGNORE INTO wa_messages
                    (direction, purpose, ref_type, ref_id, patient_id, phone, template_name, status)
                 VALUES ?`,
                [values]
            );
        }
        return { queued: recipients.length };
    }

    async function stop(announcementId) {
        await database.query(
            "UPDATE wa_broadcasts SET status = 'stopped' WHERE announcement_id = ?", [announcementId]
        );
        await database.query(
            `UPDATE wa_messages SET status = 'skipped', error_message = 'stopped'
             WHERE purpose = ? AND status = 'queued' AND ref_id LIKE ?`,
            [PURPOSE, `${announcementId}:%`]
        );
    }

    async function counts(announcementIds) {
        const ids = (announcementIds || []).map(String);
        const out = new Map();
        if (ids.length === 0) return out;
        for (const id of ids) out.set(id, { queued: 0, sent: 0, failed: 0, status: null });

        const [broadcastRows] = await database.query(
            'SELECT announcement_id, status FROM wa_broadcasts WHERE announcement_id IN (?)', [ids]
        );
        for (const row of broadcastRows || []) {
            const entry = out.get(String(row.announcement_id));
            if (entry) entry.status = row.status;
        }

        const [messageRows] = await database.query(
            `SELECT SUBSTRING_INDEX(ref_id, ':', 1) AS announcement_id, status, COUNT(*) AS n
             FROM wa_messages
             WHERE purpose = ? AND SUBSTRING_INDEX(ref_id, ':', 1) IN (?)
             GROUP BY announcement_id, status`,
            [PURPOSE, ids]
        );
        for (const row of messageRows || []) {
            const entry = out.get(String(row.announcement_id));
            if (!entry) continue;
            const n = Number(row.n) || 0;
            if (row.status === 'queued') entry.queued += n;
            else if (row.status === 'sent' || row.status === 'delivered' || row.status === 'read') entry.sent += n;
            else if (row.status === 'failed') entry.failed += n;
        }
        return out;
    }

    async function skipRow(id, reason) {
        await database.query(
            "UPDATE wa_messages SET status = 'skipped', error_message = ? WHERE id = ? AND status = 'queued'",
            [reason, id]
        );
    }

    async function markFinishedBroadcasts() {
        await database.query(
            `UPDATE wa_broadcasts b SET b.status = 'done'
             WHERE b.status = 'sending' AND NOT EXISTS (
                SELECT 1 FROM wa_messages m
                WHERE m.purpose = ? AND m.status = 'queued' AND m.ref_id LIKE CONCAT(b.announcement_id, ':%'))`,
            [PURPOSE]
        );
    }

    async function tick() {
        let sent = 0;
        try {
            if (!isLive()) return { sent };
            const hour = Math.floor(wibMinutes(now()) / 60);
            if (hour < FIRST_HOUR || hour >= LAST_HOUR_EXCLUSIVE) return { sent };

            const { limit, reserve } = budgetNumbers();
            const budget = limit - reserve - (await getNotifier().recipientsLast24h());
            if (!(budget > 0)) return { sent };

            const take = Math.min(budget, MAX_PER_TICK);
            const [rows] = await database.query(
                `SELECT m.id, m.ref_id, m.patient_id, a.title,
                        p.id AS found_patient, p.full_name, p.wa_consent,
                        COALESCE(NULLIF(p.whatsapp,''), p.phone) AS phone
                 FROM wa_messages m
                 JOIN wa_broadcasts b ON b.status = 'sending' AND m.ref_id LIKE CONCAT(b.announcement_id, ':%')
                 LEFT JOIN announcements a ON a.id = b.announcement_id
                 LEFT JOIN patients p ON p.id = m.patient_id
                 WHERE m.purpose = ? AND m.status = 'queued'
                 ORDER BY b.created_at, b.id, m.patient_id
                 LIMIT ?`,
                [PURPOSE, take]
            );

            let attempted = 0;
            for (const row of rows || []) {
                try {
                    if (!row.found_patient) { await skipRow(row.id, 'no_patient'); continue; }
                    if (Number(row.wa_consent) !== 1) { await skipRow(row.id, 'no_consent'); continue; }
                    if (!row.phone || !String(row.phone).trim()) { await skipRow(row.id, 'no_phone'); continue; }

                    if (attempted > 0) await sleep(SEND_GAP_MS);
                    attempted += 1;

                    const result = await getSender().send({
                        purpose: PURPOSE,
                        refType: 'announcement',
                        refId: row.ref_id,
                        patientId: row.patient_id,
                        phone: row.phone,
                        values: {
                            nama: sanitizeParam(row.full_name, 100).split(' ')[0] || 'Ibu',
                            judul: sanitizeParam(row.title, 100)
                        },
                        fromQueue: true
                    });
                    if (result && result.status === 'sent') sent += 1;
                } catch (err) {
                    log.warn(`[WhatsAppBroadcast] row ${row && row.id} failed: ${err && err.message}`);
                }
            }

            await markFinishedBroadcasts();
        } catch (err) {
            log.warn(`[WhatsAppBroadcast] tick failed: ${err && err.message}`);
        }
        return { sent };
    }

    return { isLive, estimate, enqueue, stop, counts, tick };
}

let instance = null;
function getWhatsAppBroadcast() {
    if (!instance) instance = createWhatsAppBroadcast();
    return instance;
}

module.exports = { createWhatsAppBroadcast, getWhatsAppBroadcast, PURPOSE };
