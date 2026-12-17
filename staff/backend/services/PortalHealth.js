// Patient portal health recorder (spec 2026-12-17-portal-problem-detection-design.md, stage 1).
// Counts outcomes of patient requests in memory and writes them to portal_health_daily once a minute.
// It holds no patient data and must never throw into, or be awaited by, a request.
const logger = require('../utils/logger');

const KINDS = Object.freeze({
    REFUSED: 'refused',
    REFUSED_OTHER: 'refused_other',
    NOT_FOUND: 'not_found',
    SERVER_ERROR: 'server_error',
    OK: 'ok'
});
const PORTAL_HOSTS = Object.freeze(['sisiwanita.id', 'www.sisiwanita.id', 'dokterdibya.com', 'www.dokterdibya.com', 'localhost']);
const FLUSH_MS = 60000;
const MAX_KEYS_PER_DAY = 300;
const MAX_KEY_LENGTH = 190;
const MAX_SAMPLE_LENGTH = 300;
const OTHER_KEY = '/other';

const FLUSH_SQL = `INSERT INTO portal_health_daily (day, kind, method, route_key, count, first_seen_at, last_seen_at, sample)
VALUES ?
ON DUPLICATE KEY UPDATE count = count + VALUES(count), last_seen_at = VALUES(last_seen_at),
                        sample = COALESCE(sample, VALUES(sample))`;

let counters = new Map();
// Two key budgets, so a flood of successful or probing paths cannot push real problems into /other.
const QUIET_KINDS = new Set([KINDS.OK, KINDS.REFUSED_OTHER]);
const freshKeys = day => ({ day, quiet: new Set(), problem: new Set() });
let keysOfDay = freshKeys('');
let warned = false;
let timer = null;
const listeners = [];

function wibDay(date = new Date()) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// A changing or personal path part becomes ":id": anything with a digit (ids, DRD numbers, order
// references, tokens), an e-mail or an encoded value, or a very long word.
function isChangingSegment(segment) {
    return /\d/.test(segment) || /[@%]/.test(segment) || segment.length >= 40;
}

function routeKey(url) {
    const path = String(url || '').split(/[?#]/)[0];
    const key = path.split('/').map(segment => (segment && isChangingSegment(segment) ? ':id' : segment)).join('/');
    return (key || '/').slice(0, MAX_KEY_LENGTH);
}

function headerUrl(value) {
    try {
        return new URL(String(value || ''));
    } catch (error) {
        return null;
    }
}

function isFromPortal(req) {
    const headers = (req && req.headers) || {};
    const source = headerUrl(headers.origin) || headerUrl(headers.referer);
    return !!source && PORTAL_HOSTS.includes(source.hostname);
}

function refererPath(req) {
    const source = headerUrl(req && req.headers && req.headers.referer);
    return source ? routeKey(source.pathname) : null;
}

function record(kind, method, url, sample = null) {
    try {
        const now = new Date();
        const day = wibDay(now);
        if (keysOfDay.day !== day) keysOfDay = freshKeys(day);
        const known = QUIET_KINDS.has(kind) ? keysOfDay.quiet : keysOfDay.problem;
        let key = routeKey(url);
        if (!known.has(key)) {
            if (known.size >= MAX_KEYS_PER_DAY) key = OTHER_KEY;
            else known.add(key);
        }
        const verb = String(method || '-').toUpperCase().slice(0, 8);
        const id = `${day}|${kind}|${verb}|${key}`;
        const entry = counters.get(id);
        const note = sample ? String(sample).slice(0, MAX_SAMPLE_LENGTH) : null;
        if (entry) {
            entry.count += 1;
            entry.last = now;
            if (!entry.sample) entry.sample = note;
        } else {
            counters.set(id, { day, kind: String(kind).slice(0, 20), method: verb, key, count: 1, first: now, last: now, sample: note });
        }
    } catch (error) {
        // Recording is best effort; a request must never fail because of it.
    }
}

async function flush(db = require('../db')) {
    if (counters.size === 0) return 0;
    const taken = counters;
    counters = new Map();
    const rows = Array.from(taken.values()).map(entry => [
        entry.day, entry.kind, entry.method, entry.key, entry.count, entry.first, entry.last, entry.sample
    ]);
    try {
        await db.query(FLUSH_SQL, [rows]);
        return rows.length;
    } catch (error) {
        if (!warned) {
            warned = true;
            logger.warn('Portal health not recorded', { code: error && error.code });
        }
        return 0;
    }
}

function onFlush(fn) {
    listeners.push(fn);
}

async function _tick(db) {
    await flush(db);
    for (const listener of listeners) {
        try {
            await listener();
        } catch (error) {
            logger.warn('Portal health listener failed', { code: error && error.code });
        }
    }
}

function start() {
    if (process.env.NODE_ENV === 'test' || timer) return;
    timer = setInterval(() => { _tick().catch(() => {}); }, FLUSH_MS);
    if (typeof timer.unref === 'function') timer.unref();
}

function stop() {
    if (timer) clearInterval(timer);
    timer = null;
}

function _reset() {
    counters = new Map();
    keysOfDay = freshKeys('');
    warned = false;
    listeners.length = 0;
    stop();
}

module.exports = {
    KINDS, PORTAL_HOSTS, FLUSH_MS, MAX_KEYS_PER_DAY, OTHER_KEY,
    routeKey, wibDay, isFromPortal, refererPath, record, flush, onFlush, start, stop, _tick, _reset
};
