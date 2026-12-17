// Patient portal health alerts (spec 2026-12-17-portal-problem-detection-design.md, stage 1).
// Reads portal_health_daily after each flush and sends Telegram messages. Messages hold only the kind,
// method, route key, count, first time and source page path: never patient data.
const logger = require('../utils/logger');
const { wibDay } = require('./PortalHealth');

const DAILY_ALERT_LIMIT = 10;
const THRESHOLD = 3;
const RETENTION_DAYS = 90;
const SUMMARY_MAX_LINES = 30;
const TELEGRAM_SAFE_LENGTH = 3900; // Telegram refuses a message over 4096 characters
const CUT_NOTE = '\n(daftar dipotong)';
const MORE_TEXT = 'Portal pasien: ada peringatan lain hari ini. Sisanya ada di ringkasan besok pagi.';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const SUMMARY_LABELS = {
    refused: 'Ditolak',
    refused_other: 'Ditolak, bukan dari halaman portal',
    not_found: 'Alamat tidak ada',
    server_error: 'Server gagal'
};

const CANDIDATES_SQL = `SELECT h.id, h.kind, h.method, h.route_key, h.count, h.first_seen_at, h.sample
FROM portal_health_daily h
WHERE h.day = ? AND h.alerted_at IS NULL AND h.route_key <> '/other'
  AND ((h.kind = 'refused' AND NOT EXISTS (
          SELECT 1 FROM portal_health_daily e
          WHERE e.kind = h.kind AND e.method = h.method AND e.route_key = h.route_key AND e.day < h.day))
       OR (h.kind IN ('server_error', 'not_found') AND h.count >= ?))
ORDER BY h.id
LIMIT 50`;
const CLAIM_SQL = 'UPDATE portal_health_daily SET alerted_at = NOW() WHERE id = ? AND alerted_at IS NULL';
// LAST_INSERT_ID(expr) makes the new count come back as insertId, so two processes never read the same number.
const COUNTER_SQL = `INSERT INTO portal_health_daily (day, kind, method, route_key, count, first_seen_at, last_seen_at)
VALUES (?, 'alert_count', '-', '-', 1, NOW(), NOW())
ON DUPLICATE KEY UPDATE count = LAST_INSERT_ID(count + 1), last_seen_at = NOW()`;
const SUMMARY_ROWS_SQL = `SELECT kind, method, route_key, count, sample
FROM portal_health_daily
WHERE day = ? AND kind IN ('refused', 'refused_other', 'not_found', 'server_error')
ORDER BY count DESC, id
LIMIT ${SUMMARY_MAX_LINES}`;
const SUMMARY_CLAIM_SQL = `INSERT IGNORE INTO portal_health_daily (day, kind, method, route_key, count, first_seen_at, last_seen_at)
VALUES (?, 'summary_sent', '-', '-', 1, NOW(), NOW())`;
const PURGE_SQL = 'DELETE FROM portal_health_daily WHERE day < ?';

function alertsEnabled(env = process.env) {
    return env.PORTAL_HEALTH_ALERTS === 'true'
        && !!env.PORTAL_ALERT_TELEGRAM_BOT_TOKEN
        && !!env.PORTAL_ALERT_TELEGRAM_CHAT_ID;
}

async function sendTelegram(text, { fetchImpl = fetch, env = process.env } = {}) {
    try {
        const response = await fetchImpl(`https://api.telegram.org/bot${env.PORTAL_ALERT_TELEGRAM_BOT_TOKEN}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: env.PORTAL_ALERT_TELEGRAM_CHAT_ID, text }),
            signal: AbortSignal.timeout(15000)
        });
        const result = await response.json().catch(() => ({}));
        if (response.ok && result.ok) return true;
        logger.warn('Portal health Telegram failed', { status: response.status });
        return false;
    } catch (error) {
        // The error text can hold the request address, which holds the bot token: log only that it failed.
        logger.warn('Portal health Telegram failed', { status: 'no answer' });
        return false;
    }
}

function clock(value) {
    const date = new Date(value);
    return `${String(date.getHours()).padStart(2, '0')}.${String(date.getMinutes()).padStart(2, '0')}`;
}

function alertText(row) {
    const since = `${row.count} kali sejak ${clock(row.first_seen_at)}`;
    const address = `${row.method} ${row.route_key}`;
    if (row.kind === 'not_found') return `Portal pasien: alamat ${address} tidak ada di server, ${since}.`;
    if (row.kind === 'server_error') return `Portal pasien: server gagal menjawab ${address}, ${since}.`;
    const from = row.sample ? ` (dari ${row.sample})` : '';
    return `Portal pasien: server menolak ${address}${from}, ${since}. Kemungkinan alamat belum didaftarkan untuk pasien.`;
}

async function nextAlertNumber(db, day) {
    const [result] = await db.query(COUNTER_SQL, [day]);
    return result.affectedRows === 1 ? 1 : Number(result.insertId);
}

async function processAlerts({ db = require('../db'), now = new Date(), send = sendTelegram, env = process.env } = {}) {
    if (!alertsEnabled(env)) return 0;
    let sent = 0;
    try {
        const day = wibDay(now);
        const [candidates] = await db.query(CANDIDATES_SQL, [day, THRESHOLD]);
        for (const row of candidates) {
            const [claim] = await db.query(CLAIM_SQL, [row.id]);
            if (claim.affectedRows !== 1) continue;
            const number = await nextAlertNumber(db, day);
            if (number > DAILY_ALERT_LIMIT + 1) continue;
            const text = number === DAILY_ALERT_LIMIT + 1 ? MORE_TEXT : alertText(row);
            if (await send(text)) sent += 1;
        }
    } catch (error) {
        logger.warn('Portal health alerts failed', { code: error && error.code });
    }
    return sent;
}

function dayBefore(date, days) {
    const copy = new Date(date);
    copy.setDate(copy.getDate() - days);
    return copy;
}

function summaryText(day, rows) {
    const lines = rows.map(row => {
        const from = row.sample ? ` (dari ${row.sample})` : '';
        return `${SUMMARY_LABELS[row.kind] || row.kind}: ${row.method} ${row.route_key}, ${row.count} kali${from}`;
    });
    const text = [`Ringkasan portal pasien ${day.getDate()} ${MONTHS[day.getMonth()]} ${day.getFullYear()}`, ...lines].join('\n');
    if (text.length <= TELEGRAM_SAFE_LENGTH) return text;
    const room = TELEGRAM_SAFE_LENGTH - CUT_NOTE.length;
    return text.slice(0, text.lastIndexOf('\n', room)) + CUT_NOTE;
}

async function sendDailySummary({ db = require('../db'), now = new Date(), send = sendTelegram, env = process.env } = {}) {
    if (!alertsEnabled(env)) return false;
    try {
        const yesterday = dayBefore(now, 1);
        const day = wibDay(yesterday);
        const [rows] = await db.query(SUMMARY_ROWS_SQL, [day]);
        if (!rows.length) return false;
        const [claim] = await db.query(SUMMARY_CLAIM_SQL, [day]);
        if (claim.affectedRows !== 1) return false;
        return await send(summaryText(yesterday, rows));
    } catch (error) {
        logger.warn('Portal health summary failed', { code: error && error.code });
        return false;
    }
}

async function purgeOld({ db = require('../db'), now = new Date() } = {}) {
    try {
        const [result] = await db.query(PURGE_SQL, [wibDay(dayBefore(now, RETENTION_DAYS))]);
        return result.affectedRows || 0;
    } catch (error) {
        logger.warn('Portal health purge failed', { code: error && error.code });
        return 0;
    }
}

module.exports = {
    DAILY_ALERT_LIMIT, THRESHOLD, RETENTION_DAYS,
    alertsEnabled, sendTelegram, alertText, processAlerts, sendDailySummary, purgeOld
};
