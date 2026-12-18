const crypto = require('crypto');

const RANK_LIST = "'claimed','sent','delivered','read'";
const TRACKED_STATUSES = new Set(['sent', 'delivered', 'read', 'failed']);
const OPT_OUT_WORDS = new Set(['STOP', 'BERHENTI', 'UNSUBSCRIBE']);
const AUTO_REPLY_TEXT = 'Pesan Anda kami terima dan dapat dibaca staf klinik, tetapi nomor ini tidak membalas chat. Untuk bertanya, gunakan Tanya Dokter di portal Sisiwanita. Untuk keadaan darurat, segera ke IGD.';
// Longest patient text kept for the staff inbox (Pesan WhatsApp).
const MAX_INBOUND_TEXT = 4096;
const MAX_TYPE_LENGTH = 20;

// 62812... -> ['62812...', '0812...', '812...'] (patients store either form).
function numberForms(phone) {
    const national = String(phone).replace(/\D/g, '').replace(/^62/, '');
    return [`62${national}`, `0${national}`, national];
}

// Trim, uppercase and strip leading/trailing non-letters (punctuation, emoji), then exact-match.
function isOptOutText(text) {
    const normalized = String(text).trim().toUpperCase().replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
    return OPT_OUT_WORDS.has(normalized);
}

function verifySignature(rawBody, header, appSecret) {
    if (!appSecret || !header || typeof header !== 'string' || !rawBody) return false;
    const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
    const a = Buffer.from(header);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function createWhatsAppWebhookService({
    db = require('../db'),
    logger = require('../utils/logger'),
    formatPhone = (p) => require('./whatsappService').formatPhoneNumber(p),
    sendText = (phone, text) => require('./whatsappService').sendViaMetaCloud(phone, text),
    // Messages from the doctor's phone answer Tanya Dokter; they never reach the patient path.
    // (Only while TANYA_WA_NOTIFY_ENABLED=true; otherwise no number is a doctor's.)
    doctorInbound = require('./TanyaDoctorInbound').createTanyaDoctorInbound({ db, logger, formatPhone, sendText })
} = {}) {
    async function applyStatus(st) {
        if (!st || !st.id || !TRACKED_STATUSES.has(st.status)) return false;
        if (st.status === 'failed') {
            const title = st.errors && st.errors[0] && st.errors[0].title;
            await db.query(
                `UPDATE wa_messages SET status = ?, error_message = ?
                 WHERE wa_message_id = ? AND direction = 'outbound'`,
                ['failed', title ? String(title).slice(0, 500) : null, st.id]
            );
            return true;
        }
        await db.query(
            `UPDATE wa_messages SET status = ?
             WHERE wa_message_id = ? AND direction = 'outbound'
               AND status <> 'failed'
               AND FIELD(status, ${RANK_LIST}) < FIELD(?, ${RANK_LIST})`,
            [st.status, st.id, st.status]
        );
        return true;
    }

    async function applyMessage(msg, counts) {
        if (!msg || !msg.id || !msg.from) return;
        const phone = formatPhone(msg.from);
        if (!phone) return;
        if (doctorInbound.isDoctorPhone(phone)) {
            await doctorInbound.handle(msg, phone);
            counts.doctor++;
            return;
        }
        // Photos, voice notes and the like are stored by type only; media is never downloaded.
        const text = msg.type === 'text' && msg.text && typeof msg.text.body === 'string' ? msg.text.body : null;
        const type = String(msg.type || 'unknown').slice(0, MAX_TYPE_LENGTH);
        const isStop = text !== null && isOptOutText(text);
        // Opt-out first, in its own try/catch: a failing inbound insert must not lose a STOP.
        if (isStop) {
            try {
                await db.query(
                    'INSERT IGNORE INTO wa_opt_outs (phone, source) VALUES (?, ?)',
                    [phone, 'inbound_stop']
                );
                counts.optOuts++;
            } catch (err) {
                logger.warn(`[WhatsAppWebhook] opt-out insert failed code=${(err && err.code) || 'unknown'}`);
            }
            try {
                const forms = numberForms(phone);
                await db.query(
                    `UPDATE patients SET wa_consent = 0, wa_consent_at = NOW(), wa_consent_source = 'stop'
                     WHERE wa_consent = 1 AND (whatsapp IN (?) OR phone IN (?))`,
                    [forms, forms]
                );
            } catch (err) {
                logger.warn(`[WhatsAppWebhook] consent clear failed code=${(err && err.code) || 'unknown'}`);
            }
        }
        // Staff read the text in Pesan WhatsApp (read only). It never goes to a log.
        const stored = text === null ? null : Array.from(text).slice(0, MAX_INBOUND_TEXT).join('');
        const [insert] = await db.query(
            `INSERT IGNORE INTO wa_messages
                (direction, phone, wa_message_id, status, body_text, message_type)
             VALUES ('inbound', ?, ?, 'received', ?, ?)`,
            [phone, msg.id, stored, type]
        );
        counts.inbound++;
        if (isStop) return;
        // A duplicate delivery (row ignored) never triggers a reply.
        if (insert && insert.affectedRows === 0) return;
        // Two unambiguous steps (same result with or without the FOUND_ROWS flag).
        const [fresh] = await db.query(
            'INSERT IGNORE INTO wa_auto_replies (phone, replied_at) VALUES (?, NOW())',
            [phone]
        );
        let reserved = !!fresh && fresh.affectedRows === 1;
        if (!reserved) {
            const [renewed] = await db.query(
                `UPDATE wa_auto_replies SET replied_at = NOW()
                 WHERE phone = ? AND replied_at < NOW() - INTERVAL 24 HOUR`,
                [phone]
            );
            reserved = !!renewed && renewed.affectedRows === 1;
        }
        if (!reserved) return;
        counts.autoReplies++;
        // Fire and forget: a slow Graph API call must not delay the 200 to Meta.
        Promise.resolve()
            .then(() => sendText(phone, AUTO_REPLY_TEXT))
            .then((result) => {
                if (result && result.success === false) {
                    logger.warn(`[WhatsAppWebhook] auto-reply failed code=${result.errorCode || 'unknown'}`);
                }
            })
            .catch((err) => {
                logger.warn(`[WhatsAppWebhook] auto-reply failed code=${(err && err.code) || 'unknown'}`);
            });
    }

    async function handlePayload(payload) {
        const counts = { statuses: 0, inbound: 0, optOuts: 0, autoReplies: 0, doctor: 0 };
        const entries = payload && Array.isArray(payload.entry) ? payload.entry : [];
        for (const entry of entries) {
            const changes = entry && Array.isArray(entry.changes) ? entry.changes : [];
            for (const change of changes) {
                const value = change && change.value;
                if (!value) continue;
                for (const st of Array.isArray(value.statuses) ? value.statuses : []) {
                    try {
                        if (await applyStatus(st)) counts.statuses++;
                    } catch (err) {
                        logger.warn(`[WhatsAppWebhook] status event failed code=${(err && err.code) || 'unknown'}`);
                    }
                }
                for (const msg of Array.isArray(value.messages) ? value.messages : []) {
                    try {
                        await applyMessage(msg, counts);
                    } catch (err) {
                        logger.warn(`[WhatsAppWebhook] inbound message failed code=${(err && err.code) || 'unknown'}`);
                    }
                }
            }
        }
        return counts;
    }

    return { handlePayload };
}

module.exports = {
    verifySignature, createWhatsAppWebhookService,
    isOptOutText, numberForms, AUTO_REPLY_TEXT, MAX_INBOUND_TEXT
};
