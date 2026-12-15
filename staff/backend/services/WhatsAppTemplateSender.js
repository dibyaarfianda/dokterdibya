const { resolveTemplate, buildBodyComponents } = require('../config/whatsapp-templates');

const MIN_PHONE_DIGITS = 10;
const MAX_ERROR_LENGTH = 500;

// Meta error codes that mean the problem is the account, token, template, payment or a rate/spam
// limit, not this one number: a queued announcement row that hits one goes back to 'queued'.
// UNVERIFIED: the list comes from a code review, not from Meta's current Cloud API error code
// reference. It needs verification there before it is relied on. Per-recipient codes such as
// 131026 (undeliverable) and 131049 stay final and must not be added here.
const ACCOUNT_LEVEL_META_ERROR_CODES = Object.freeze([
    '190',      // access token expired or invalid
    '80007',    // rate limit
    '130429',   // throughput rate limit
    '131031',   // business account locked
    '131042',   // payment problem
    '131048',   // spam rate limit
    '131056',   // pair rate limit
    '132000',   // template parameter count mismatch
    '132001',   // template missing or not approved in this language
    '132007',   // template format policy
    '132015',   // template paused
    '132016'    // template disabled
]);

// A failed send (after the one retry) whose cause is not this recipient: HTTP 401/403/429/5xx,
// no HTTP status at all (network error or a non-JSON answer), or a listed Meta code.
function isAccountLevelFailure({ httpStatus, errorCode } = {}) {
    if (httpStatus === null || httpStatus === undefined) return true;
    if (httpStatus === 401 || httpStatus === 403 || httpStatus === 429 || httpStatus >= 500) return true;
    return errorCode !== null && errorCode !== undefined && ACCOUNT_LEVEL_META_ERROR_CODES.includes(String(errorCode));
}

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
        const httpStatus = (result && result.httpStatus) || null;
        if (fromQueue && isAccountLevelFailure({ httpStatus, errorCode })) {
            // Not this number's fault: put the row back so a later tick sends it (status only;
            // 'queued' is not counted as a recipient of the last 24 hours).
            await database.query(
                `UPDATE wa_messages SET status = 'queued'
                 WHERE purpose = ? AND ref_id <=> ? AND status = 'claimed'`,
                [purpose, refKey]
            );
            return { status: 'failed', reason: 'account_level', requeued: true, errorCode, httpStatus };
        }
        const errorMessage = String((result && result.error) || 'send_failed').slice(0, MAX_ERROR_LENGTH);
        await database.query(
            `UPDATE wa_messages SET status = 'failed', error_message = ?, error_code = ?
             WHERE purpose = ? AND ref_id <=> ?`,
            [errorMessage, errorCode, purpose, refKey]
        );
        log.warn(`[WhatsAppTemplateSender] ${purpose} ref=${refKey} failed: ${errorMessage}`);
        return { status: 'failed', reason: errorMessage, errorCode, httpStatus };
    }

    return { isConfigured, send };
}

module.exports = { createWhatsAppTemplateSender, MIN_PHONE_DIGITS, ACCOUNT_LEVEL_META_ERROR_CODES, isAccountLevelFailure };
