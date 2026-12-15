const { resolveTemplate, buildBodyComponents } = require('../config/whatsapp-templates');

const MIN_PHONE_DIGITS = 10;
const MAX_ERROR_LENGTH = 500;

function createWhatsAppTemplateSender({
    db, whatsapp, logger,
    sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
    retryDelayMs = 60000
} = {}) {
    const database = db || require('../db');
    const wa = whatsapp || require('./whatsappService');
    const log = logger || require('../utils/logger');

    function isConfigured() {
        return !!(wa.meta && wa.meta.enabled);
    }

    function isRetryable(result) {
        const status = result && result.httpStatus;
        return status === 429 || (typeof status === 'number' && status >= 500);
    }

    async function attemptSend(normalized, template, components) {
        try {
            return await wa.sendViaMetaCloud(normalized, null, {
                templateName: template.name,
                templateLanguage: template.language,
                templateComponents: components
            });
        } catch (err) {
            return { success: false, error: err.message, errorCode: null, httpStatus: null };
        }
    }

    async function send({ purpose, refType, refId, patientId, phone, values, fromQueue = false } = {}) {
        if (!isConfigured()) return { status: 'failed', reason: 'meta_not_configured' };

        if (refId === undefined || refId === null || refId === '') return { status: 'failed', reason: 'missing_ref' };

        const template = resolveTemplate(purpose);
        if (!template) return { status: 'failed', reason: 'unknown_template' };

        const normalized = wa.formatPhoneNumber(phone);
        if (!normalized || String(normalized).replace(/\D/g, '').length < MIN_PHONE_DIGITS) {
            return { status: 'skipped', reason: 'invalid_phone' };
        }

        let components;
        try {
            components = buildBodyComponents(template, values || {});
        } catch (err) {
            return { status: 'failed', reason: err.message };
        }

        const refKey = refId === undefined || refId === null ? null : String(refId);
        const rowParams = [purpose, refType || null, refKey, patientId || null, normalized, template.name];

        const [optRows] = await database.query('SELECT 1 FROM wa_opt_outs WHERE phone = ? LIMIT 1', [normalized]);
        if (optRows && optRows.length > 0) {
            if (fromQueue) {
                await database.query(
                    `UPDATE wa_messages SET status = 'skipped', error_message = 'opted_out'
                     WHERE purpose = ? AND ref_id <=> ? AND status = 'queued'`,
                    [purpose, refKey]
                );
            } else {
                await database.query(
                    `INSERT IGNORE INTO wa_messages
                        (direction, purpose, ref_type, ref_id, patient_id, phone, template_name, status, error_message)
                     VALUES ('outbound', ?, ?, ?, ?, ?, ?, 'skipped', 'opted_out')`,
                    rowParams
                );
            }
            return { status: 'skipped', reason: 'opted_out' };
        }

        let claimedRows;
        if (fromQueue) {
            [claimedRows] = await database.query(
                `UPDATE wa_messages SET status = 'claimed', created_at = NOW(), phone = ?
                 WHERE purpose = ? AND ref_id <=> ? AND status = 'queued'`,
                [normalized, purpose, refKey]
            );
        } else {
            [claimedRows] = await database.query(
                `INSERT IGNORE INTO wa_messages
                    (direction, purpose, ref_type, ref_id, patient_id, phone, template_name, status)
                 VALUES ('outbound', ?, ?, ?, ?, ?, ?, 'claimed')`,
                rowParams
            );
        }
        if (!claimedRows || claimedRows.affectedRows === 0) {
            return { status: 'skipped', reason: 'already_claimed' };
        }

        let result = await attemptSend(normalized, template, components);
        if (!(result && result.success && result.messageId) && isRetryable(result)) {
            await sleep(retryDelayMs);
            result = await attemptSend(normalized, template, components);
        }

        if (result && result.success && result.messageId) {
            await database.query(
                `UPDATE wa_messages SET status = 'sent', wa_message_id = ?
                 WHERE purpose = ? AND ref_id <=> ?`,
                [result.messageId, purpose, refKey]
            );
            return { status: 'sent', messageId: result.messageId };
        }

        const errorCode = (result && result.errorCode) ? String(result.errorCode).slice(0, 20) : null;
        const errorMessage = String((result && result.error) || 'send_failed').slice(0, MAX_ERROR_LENGTH);
        await database.query(
            `UPDATE wa_messages SET status = 'failed', error_message = ?, error_code = ?
             WHERE purpose = ? AND ref_id <=> ?`,
            [errorMessage, errorCode, purpose, refKey]
        );
        log.warn(`[WhatsAppTemplateSender] ${purpose} ref=${refKey} failed: ${errorMessage}`);
        return { status: 'failed', reason: errorMessage, errorCode, httpStatus: (result && result.httpStatus) || null };
    }

    return { isConfigured, send };
}

module.exports = { createWhatsAppTemplateSender, MIN_PHONE_DIGITS };
