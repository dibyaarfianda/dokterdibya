'use strict';

/**
 * Estimated call time for the patients still waiting in today's live queue.
 *
 * The estimate follows the day's trend: the average examination duration
 * (start to finish) plus the average gap between two patients, both taken from
 * the latest examinations of the day. Until three examinations have finished,
 * the slot duration of the session is used instead.
 *
 * Pure: rows + session settings + now in, estimates out.
 * Spec: docs/superpowers/specs/2026-12-12-queue-estimated-call-time-design.md
 */

const MINUTE_MS = 60 * 1000;
const WIB_OFFSET_MS = 7 * 60 * MINUTE_MS;
const DAY_MS = 24 * 60 * MINUTE_MS;

const MIN_DURATION_MIN = 2;
const MAX_DURATION_MIN = 60;
const MAX_GAP_MIN = 15;
const TREND_WINDOW = 5;
const MIN_TREND_SAMPLES = 3;
const DEFAULT_SLOT_MIN = 15;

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

function average(values) {
    return values.reduce((sum, value) => sum + value, 0) / values.length;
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

function collectTrend(rows) {
    const exams = rows
        .map(row => ({ start: toMs(row.exam_started_at), finish: toMs(row.exam_finished_at) }))
        .filter(exam => exam.finish !== null)
        .sort((a, b) => a.finish - b.finish);
    const starts = rows.map(row => toMs(row.exam_started_at)).filter(ms => ms !== null).sort((a, b) => a - b);

    const durations = [];
    const gaps = [];
    for (const exam of exams) {
        if (exam.start !== null) {
            const duration = (exam.finish - exam.start) / MINUTE_MS;
            if (duration >= MIN_DURATION_MIN && duration <= MAX_DURATION_MIN) durations.push(duration);
        }
        const nextStart = starts.find(start => start >= exam.finish);
        if (nextStart !== undefined) {
            const gap = (nextStart - exam.finish) / MINUTE_MS;
            if (gap <= MAX_GAP_MIN) gaps.push(gap);
        }
    }
    return { durations: durations.slice(-TREND_WINDOW), gaps: gaps.slice(-TREND_WINDOW) };
}

function estimateCallTimes({ rows = [], sessionSettings = [], now = new Date() } = {}) {
    const nowMs = toMs(now) ?? Date.now();
    const settings = Array.isArray(sessionSettings) ? sessionSettings : [];
    const queue = Array.isArray(rows) ? rows : [];

    const settingOf = (row) => {
        if (row.is_walk_in || row.session === null || row.session === undefined) return null;
        return settings.find(item => Number(item.session) === Number(row.session)) || null;
    };
    const lastSession = settings.reduce(
        (last, item) => (!last || Number(item.session) > Number(last.session) ? item : last), null);
    const slotMinutes = (row) => {
        const source = (row.is_walk_in || row.session === null || row.session === undefined) ? lastSession : settingOf(row);
        const minutes = Number(source?.slotDuration);
        return Number.isFinite(minutes) && minutes > 0 ? minutes : DEFAULT_SLOT_MIN;
    };

    const { durations, gaps } = collectTrend(queue);
    const hasTrend = durations.length >= MIN_TREND_SAMPLES;
    const avgDuration = hasTrend ? average(durations) : null;
    const avgGap = hasTrend && gaps.length ? average(gaps) : 0;
    const trendCycle = hasTrend ? Math.max(1, Math.round(avgDuration + avgGap)) : null;
    const cycleMinutes = (row) => (hasTrend ? trendCycle : slotMinutes(row));

    let cursor = nowMs;
    const examining = queue.filter(row => row.queue_status === 'diperiksa');
    if (examining.length) {
        const current = examining.reduce((latest, row) =>
            ((toMs(row.exam_started_at) ?? -Infinity) > (toMs(latest.exam_started_at) ?? -Infinity) ? row : latest));
        const startedMs = toMs(current.exam_started_at);
        const examMinutes = hasTrend ? avgDuration : slotMinutes(current);
        const expectedEnd = startedMs === null ? nowMs : Math.max(nowMs, startedMs + examMinutes * MINUTE_MS);
        cursor = expectedEnd + avgGap * MINUTE_MS;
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
        cursor = at + cycleMinutes(row) * MINUTE_MS;
    }

    return { estimates, basis: { cycle_minutes: trendCycle, samples: durations.length } };
}

module.exports = { estimateCallTimes };
