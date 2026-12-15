const { sanitizeParam, resolveTemplate } = require('../config/whatsapp-templates');

const PERSONAL_PURPOSES = Object.freeze(['tagihan_terbit', 'jadwal_batal', 'konfirmasi_hadir']);
const DEFAULT_DAILY_LIMIT = 250;
const COUNTED_STATUSES = "('claimed','sent','delivered','read')";

function csv(value) {
    return String(value || '').split(',').map(s => s.trim()).filter(Boolean);
}

function createPatientWhatsAppNotifier({ db, sender, env = process.env, logger, whatsapp, now = () => new Date() } = {}) {
    const database = db || require('../db');
    const log = logger || require('../utils/logger');
    const wa = () => whatsapp || require('./whatsappService');
    let lazySender = null;
    const getSender = () => {
        if (sender) return sender;
        if (!lazySender) lazySender = require('./WhatsAppTemplateSender').createWhatsAppTemplateSender();
        return lazySender;
    };

    function isLive() {
        return env.WA_NOTIFY_LIVE === 'true';
    }

    async function recipientsLast24h() {
        const [rows] = await database.query(
            `SELECT COUNT(DISTINCT phone) AS n FROM wa_messages
             WHERE direction = 'outbound' AND status IN ${COUNTED_STATUSES}
               AND created_at >= NOW() - INTERVAL 24 HOUR`
        );
        return Number(rows && rows[0] && rows[0].n) || 0;
    }

    async function phoneCountedToday(normalized) {
        const [rows] = await database.query(
            `SELECT 1 FROM wa_messages
             WHERE direction = 'outbound' AND phone = ? AND status IN ${COUNTED_STATUSES}
               AND created_at >= NOW() - INTERVAL 24 HOUR LIMIT 1`,
            [normalized]
        );
        return !!(rows && rows.length > 0);
    }

    async function run({ patientId, purpose, refType, refId, values = {} }) {
        if (!isLive()) return { status: 'skipped', reason: 'not_live' };

        const allowedPurposes = csv(env.WA_NOTIFY_PURPOSES);
        if (!PERSONAL_PURPOSES.includes(purpose) || (allowedPurposes.length > 0 && !allowedPurposes.includes(purpose))) {
            return { status: 'skipped', reason: 'purpose_off' };
        }

        const pilot = csv(env.WA_NOTIFY_PATIENTS);
        if (pilot.length > 0 && !pilot.includes(String(patientId))) {
            return { status: 'skipped', reason: 'not_in_pilot' };
        }

        const [patientRows] = await database.query(
            `SELECT full_name, wa_consent, COALESCE(NULLIF(whatsapp,''), phone) AS phone
             FROM patients WHERE id = ?`,
            [patientId]
        );
        const patient = patientRows && patientRows[0];
        if (!patient) return { status: 'skipped', reason: 'no_patient' };
        if (Number(patient.wa_consent) !== 1) return { status: 'skipped', reason: 'no_consent' };
        if (!patient.phone || !String(patient.phone).trim()) return { status: 'skipped', reason: 'no_phone' };

        const normalized = wa().formatPhoneNumber(String(patient.phone));
        const limit = Number(env.WA_DAILY_RECIPIENT_LIMIT || DEFAULT_DAILY_LIMIT);
        if (normalized && !(await phoneCountedToday(normalized)) && (await recipientsLast24h()) >= limit) {
            const template = resolveTemplate(purpose);
            await database.query(
                `INSERT IGNORE INTO wa_messages
                    (direction, purpose, ref_type, ref_id, patient_id, phone, template_name, status, error_message)
                 VALUES ('outbound', ?, ?, ?, ?, ?, ?, 'skipped', 'daily_limit')`,
                [purpose, refType || null, refId === undefined || refId === null ? null : String(refId),
                    patientId || null, normalized, template ? template.name : purpose]
            );
            return { status: 'skipped', reason: 'daily_limit' };
        }

        const clean = {};
        for (const [key, value] of Object.entries(values || {})) clean[key] = sanitizeParam(value, 100);
        clean.nama = sanitizeParam(patient.full_name, 100).split(' ')[0] || 'Ibu';

        return getSender().send({ purpose, refType, refId, patientId, phone: patient.phone, values: clean });
    }

    async function notify(args = {}) {
        try {
            return await run(args);
        } catch (err) {
            log.warn(`[PatientWhatsAppNotifier] ${args.purpose} patient=${args.patientId} failed: ${(err && err.code) || 'error'}`);
            return { status: 'failed', reason: 'error' };
        }
    }

    function notifySafely(args) {
        try {
            notify(args).catch((err) => {
                log.warn(`[PatientWhatsAppNotifier] notifySafely ${args && args.purpose}: ${(err && err.code) || 'error'}`);
            });
        } catch (err) {
            log.warn(`[PatientWhatsAppNotifier] notifySafely ${args && args.purpose}: ${(err && err.code) || 'error'}`);
        }
    }

    return { notify, notifySafely, recipientsLast24h, isLive };
}

let instance = null;
function getPatientWhatsAppNotifier() {
    if (!instance) instance = createPatientWhatsAppNotifier();
    return instance;
}

module.exports = { createPatientWhatsAppNotifier, getPatientWhatsAppNotifier, PERSONAL_PURPOSES };
