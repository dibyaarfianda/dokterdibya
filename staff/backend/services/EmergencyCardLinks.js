'use strict';

/**
 * Kartu Darurat links: a patient creates one, shows it as a QR code, and a midwife or doctor on duty
 * opens her card with it, without a login.
 *
 * Only the SHA-256 of a token is stored. A link is valid for LINK_HOURS and a patient has one active
 * link at a time. The token itself is never logged.
 */

const crypto = require('crypto');

const LINK_HOURS = 6;
const TOKEN_BYTES = 32;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function hashOf(token) {
    return crypto.createHash('sha256').update(token).digest('hex');
}

function createEmergencyCardLinks({ db, now = () => new Date(), randomBytes = crypto.randomBytes } = {}) {
    /** Ends earlier links of the patient and adds a new one. -> { token, expires_at } */
    async function create(patientId) {
        const createdAt = now();
        const expiresAt = new Date(createdAt.getTime() + LINK_HOURS * 3600 * 1000);
        const token = randomBytes(TOKEN_BYTES).toString('base64url');
        const connection = await db.getConnection();
        try {
            await connection.beginTransaction();
            await connection.query(
                'UPDATE emergency_card_links SET revoked_at = ? WHERE patient_id = ? AND revoked_at IS NULL',
                [createdAt, patientId]
            );
            await connection.query(
                'INSERT INTO emergency_card_links (patient_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?)',
                [patientId, hashOf(token), createdAt, expiresAt]
            );
            await connection.commit();
        } catch (error) {
            await connection.rollback();
            throw error;
        } finally {
            connection.release();
        }
        return { token, expires_at: expiresAt };
    }

    /** Ends every active link of the patient. -> { revoked } */
    async function revoke(patientId) {
        const [result] = await db.query(
            'UPDATE emergency_card_links SET revoked_at = ? WHERE patient_id = ? AND revoked_at IS NULL',
            [now(), patientId]
        );
        return { revoked: Number(result && result.affectedRows) || 0 };
    }

    /** The active link of the patient, for her own screen. -> { expires_at, open_count, last_opened_at } | null */
    async function current(patientId) {
        const [rows] = await db.query(
            `SELECT expires_at, open_count, last_opened_at FROM emergency_card_links
              WHERE patient_id = ? AND revoked_at IS NULL AND expires_at > ?
              ORDER BY id DESC LIMIT 1`,
            [patientId, now()]
        );
        const row = rows && rows[0];
        if (!row) return null;
        return {
            expires_at: row.expires_at,
            open_count: Number(row.open_count) || 0,
            last_opened_at: row.last_opened_at || null
        };
    }

    /** Opens a link: counts the opening and names the patient. null for anything that is not a live link. */
    async function open(token) {
        if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) return null;
        const tokenHash = hashOf(token);
        const at = now();
        const [result] = await db.query(
            `UPDATE emergency_card_links SET open_count = open_count + 1, last_opened_at = ?
              WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
            [at, tokenHash, at]
        );
        if (!result || result.affectedRows !== 1) return null;
        const [rows] = await db.query('SELECT patient_id FROM emergency_card_links WHERE token_hash = ? LIMIT 1', [tokenHash]);
        return rows && rows[0] ? { patient_id: rows[0].patient_id } : null;
    }

    return { create, revoke, current, open };
}

let shared;
function getEmergencyCardLinks() {
    if (!shared) shared = createEmergencyCardLinks({ db: require('../db') });
    return shared;
}

module.exports = { createEmergencyCardLinks, getEmergencyCardLinks, LINK_HOURS };
