'use strict';

/**
 * Clinic start time of a practice date (WIB). The earliest active session of
 * that weekday; 14:00 when the weekday has no active session.
 */

const FALLBACK_START = '14:00';

const wibFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

function wibParts(now) {
    const parts = {};
    for (const p of wibFormatter.formatToParts(now)) parts[p.type] = p.value;
    return parts;
}

function todayWib(now = new Date()) {
    const p = wibParts(now);
    return `${p.year}-${p.month}-${p.day}`;
}

function wibMinutes(now = new Date()) {
    const p = wibParts(now);
    return Number(p.hour) * 60 + Number(p.minute);
}

function weekdayOf(dateStr) {
    const [y, m, d] = String(dateStr).split('-').map(Number);
    return new Date(y, m - 1, d).getDay();
}

function clinicStartFromSettings(settings, dateStr) {
    const day = weekdayOf(dateStr);
    const starts = (settings || [])
        .filter(s => s && s.dayOfWeek === day && /^\d{2}:\d{2}$/.test(s.startTime || ''))
        .map(s => s.startTime)
        .sort();
    return starts.length ? starts[0] : FALLBACK_START;
}

// strict: a settings read error throws instead of returning the legacy defaults.
async function getClinicStart(dateStr, { settingsApi, strict = false } = {}) {
    const api = settingsApi || require('./booking-session-settings');
    const settings = await api.getSessionSettings({ strict });
    return clinicStartFromSettings(settings, dateStr);
}

function hasClinicStarted(dateStr, startHHMM, now = new Date()) {
    const today = todayWib(now);
    if (today > dateStr) return true;
    if (today < dateStr) return false;
    const [h, m] = startHHMM.split(':').map(Number);
    return wibMinutes(now) >= h * 60 + m;
}

function displayStart(startHHMM) {
    return startHHMM.replace(':', '.');
}

module.exports = {
    FALLBACK_START,
    clinicStartFromSettings,
    getClinicStart,
    hasClinicStarted,
    displayStart,
    todayWib,
    wibMinutes
};
