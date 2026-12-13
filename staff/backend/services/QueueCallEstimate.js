'use strict';

/**
 * Estimated call time for the patients still waiting in today's live queue.
 *
 * One patient takes one "cycle": the time from one examination start to the
 * next (examination + every gap). The cycle is a base of 14 minutes (history
 * of 38 practice days, May to Dec 2026) blended with today's start-to-start
 * cycles; the base weighs as much as 10 patients. Today's data alone carry
 * almost no trend, so a short window of the latest exams is not used.
 *
 * Pure: rows + session settings + now in, estimates out.
 * Spec: docs/superpowers/specs/2026-12-12-queue-estimated-call-time-design.md
 */

const MINUTE_MS = 60 * 1000;
const WIB_OFFSET_MS = 7 * 60 * MINUTE_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;

const BASE_CYCLE_MIN = 14;
const BASE_WEIGHT = 10;
const MAX_CYCLE_MIN = 45;
// A fetal anomaly scan takes longer (16.2 vs about 9.5 minutes over 87 scans):
// a patient who will probably get one takes 5 minutes more than one cycle.
const SCREENING_EXTRA_MIN = 5;
const SCREENING_MIN_WEEK = 18;
const SCREENING_MAX_WEEK = 23;
const SCREENING_COMPLAINT = /skrining|screening|kelainan|anomali/i;
const NOT_FETAL_SCREENING = /pap\s*smear|\biva\b/i;

const WAITING_STATUSES = new Set(['menunggu', 'anamnesa']);

// A Date is an instant; a 'YYYY-MM-DD HH:MM:SS' string is WIB wall time.
function toMs(value) {
    if (value === null || value === undefined || value === '') return null;
    if (value instanceof Date) {
        const ms = value.getTime();
        return Number.isFinite(ms) ? ms : null;
    }
    const text = String(value).trim();
    const wallTime = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)$/.exec(text);
    const ms = Date.parse(wallTime ? `${wallTime[1]}T${wallTime[2]}+07:00` : text);
    return Number.isFinite(ms) ? ms : null;
}

// 'HH:MM' of the WIB day that contains nowMs, as an instant.
function wibTimeToMs(nowMs, hhmm) {
    const match = /^(\d{1,2}):(\d{2})/.exec(String(hhmm || ''));
    if (!match) return null;
    const dayStart = Math.floor((nowMs + WIB_OFFSET_MS) / DAY_MS) * DAY_MS - WIB_OFFSET_MS;
    return dayStart + (Number(match[1]) * 60 + Number(match[2])) * MINUTE_MS;
}

function formatWibTime(ms) {
    const minutes = Math.floor(((ms + WIB_OFFSET_MS) % DAY_MS) / MINUTE_MS);
    return `${String(Math.floor(minutes / 60)).padStart(2, '0')}.${String(minutes % 60).padStart(2, '0')}`;
}

// Calendar day number (WIB) of a DATE value: a Date from mysql2 or 'YYYY-MM-DD'.
function wibDayNumber(value) {
    if (value === null || value === undefined || value === '') return null;
    if (value instanceof Date) {
        const ms = value.getTime();
        return Number.isFinite(ms) ? Math.floor((ms + WIB_OFFSET_MS) / DAY_MS) : null;
    }
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value).trim());
    return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / DAY_MS : null;
}

/**
 * Will this patient probably get the fetal anomaly scan today? Yes when her
 * ongoing pregnancy is 18 to 23 weeks, or when her complaint asks for it.
 * pregnancyHpht = the dating HPHT (HPL - 280 days when an HPL exists).
 */
function isScreeningLikely({ pregnancyHpht = null, chiefComplaint = null, now = new Date() } = {}) {
    const complaint = String(chiefComplaint || '');
    if (SCREENING_COMPLAINT.test(complaint) && !NOT_FETAL_SCREENING.test(complaint)) return true;
    const hphtDay = wibDayNumber(pregnancyHpht);
    const today = wibDayNumber(new Date(toMs(now) ?? Date.now()));
    if (hphtDay === null || today === null) return false;
    const weeks = Math.floor((today - hphtDay) / 7);
    return weeks >= SCREENING_MIN_WEEK && weeks <= SCREENING_MAX_WEEK;
}

// Start-to-start minutes between consecutive examinations of today.
function collectCycles(rows, nowMs) {
    const starts = rows.map(row => toMs(row.exam_started_at))
        .filter(ms => ms !== null && ms <= nowMs)
        .sort((a, b) => a - b);
    const cycles = [];
    for (let i = 1; i < starts.length; i += 1) {
        cycles.push(Math.min((starts[i] - starts[i - 1]) / MINUTE_MS, MAX_CYCLE_MIN));
    }
    return cycles;
}

function estimateCallTimes({ rows = [], sessionSettings = [], now = new Date() } = {}) {
    const nowMs = toMs(now) ?? Date.now();
    const settings = Array.isArray(sessionSettings) ? sessionSettings : [];
    const queue = Array.isArray(rows) ? rows : [];

    const settingOf = (row) => {
        if (row.is_walk_in || row.session === null || row.session === undefined) return null;
        return settings.find(item => Number(item.session) === Number(row.session)) || null;
    };

    const cycles = collectCycles(queue, nowMs);
    const blended = (BASE_WEIGHT * BASE_CYCLE_MIN + cycles.reduce((sum, value) => sum + value, 0))
        / (BASE_WEIGHT + cycles.length);
    const cycle = Math.max(1, Math.round(blended));

    let cursor = nowMs;
    const examining = queue.filter(row => row.queue_status === 'diperiksa');
    if (examining.length) {
        const current = examining.reduce((latest, row) =>
            ((toMs(row.exam_started_at) ?? -Infinity) > (toMs(latest.exam_started_at) ?? -Infinity) ? row : latest));
        const startedMs = toMs(current.exam_started_at);
        const expected = cycle + (current.screening_likely ? SCREENING_EXTRA_MIN : 0);
        cursor = startedMs === null ? nowMs : Math.max(nowMs, startedMs + expected * MINUTE_MS);
    }

    const estimates = new Map();
    for (const row of queue) {
        if (!WAITING_STATUSES.has(row.queue_status)) continue;
        const setting = settingOf(row);
        let at = cursor;
        const sessionStart = setting ? wibTimeToMs(nowMs, setting.startTime) : null;
        if (sessionStart !== null && at < sessionStart) at = sessionStart;
        const breakStart = setting ? wibTimeToMs(nowMs, setting.breakStartTime) : null;
        const breakMinutes = Number(setting?.breakDurationMinutes);
        if (breakStart !== null && breakMinutes > 0) {
            const breakEnd = breakStart + breakMinutes * MINUTE_MS;
            if (at >= breakStart && at < breakEnd) at = breakEnd;
        }
        at = Math.ceil(at / MINUTE_MS) * MINUTE_MS;
        estimates.set(row.id, formatWibTime(at));
        cursor = at + (cycle + (row.screening_likely ? SCREENING_EXTRA_MIN : 0)) * MINUTE_MS;
    }

    return { estimates, basis: { cycle_minutes: cycle, samples: cycles.length } };
}

module.exports = { estimateCallTimes, isScreeningLikely };
