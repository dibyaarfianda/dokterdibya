'use strict';

// Pesan WhatsApp: what patients send to the clinic number, for staff to READ. Nothing here sends
// a message. Messages from the doctor's phone (purpose 'tanya_dokter_jawab') are not listed.
const { isOptOutText, numberForms } = require('./WhatsAppWebhookService');

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const TEXT_RETENTION_DAYS = 183;

function clampLimit(value) {
    const n = Number.parseInt(value, 10);
    if (!Number.isFinite(n) || n < 1) return DEFAULT_LIMIT;
    return Math.min(n, MAX_LIMIT);
}

function parseBefore(value) {
    const text = String(value === undefined || value === null ? '' : value);
    return /^[1-9]\d*$/.test(text) ? Number(text) : null;
}

function createWhatsAppInbox({ db = require('../db') } = {}) {
    // One query for the whole page: which patients own these numbers.
    async function patientsByPhone(phones) {
        const byForm = new Map();
        for (const phone of phones) {
            for (const form of numberForms(phone)) byForm.set(form, phone);
        }
        const result = new Map(phones.map(phone => [phone, []]));
        if (byForm.size === 0) return result;
        const forms = [...byForm.keys()];
        const [rows] = await db.query(
            `SELECT id, full_name, whatsapp, phone FROM patients
             WHERE whatsapp IN (?) OR phone IN (?)
             ORDER BY full_name`,
            [forms, forms]
        );
        for (const row of rows || []) {
            const owners = new Set([byForm.get(String(row.whatsapp || '')), byForm.get(String(row.phone || ''))]);
            for (const phone of owners) {
                if (!phone) continue;
                const list = result.get(phone);
                if (!list.some(p => p.id === row.id)) list.push({ id: row.id, name: row.full_name || '' });
            }
        }
        return result;
    }

    async function list({ before, limit } = {}) {
        const size = clampLimit(limit);
        const beforeId = parseBefore(before);
        const [rows] = await db.query(
            `SELECT id, phone, body_text, message_type, created_at
             FROM wa_messages
             WHERE direction = 'inbound' AND purpose IS NULL${beforeId ? ' AND id < ?' : ''}
             ORDER BY id DESC
             LIMIT ?`,
            beforeId ? [beforeId, size + 1] : [size + 1]
        );
        const page = (rows || []).slice(0, size);
        const owners = await patientsByPhone([...new Set(page.map(r => r.phone))]);
        return {
            messages: page.map(r => ({
                id: r.id,
                received_at: r.created_at,
                phone: r.phone,
                patients: owners.get(r.phone) || [],
                type: r.message_type || null,
                text: r.body_text === undefined ? null : r.body_text,
                is_stop: typeof r.body_text === 'string' && isOptOutText(r.body_text)
            })),
            has_more: (rows || []).length > size
        };
    }

    // The row stays (that a message arrived); only its text goes.
    async function purgeOldText() {
        const [result] = await db.query(
            `UPDATE wa_messages SET body_text = NULL
             WHERE direction = 'inbound' AND body_text IS NOT NULL
               AND created_at < NOW() - INTERVAL ${TEXT_RETENTION_DAYS} DAY`
        );
        return { cleared: (result && result.affectedRows) || 0 };
    }

    return { list, purgeOldText };
}

module.exports = { createWhatsAppInbox, DEFAULT_LIMIT, MAX_LIMIT, TEXT_RETENTION_DAYS };
