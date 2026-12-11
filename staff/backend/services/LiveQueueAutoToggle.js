'use strict';

/**
 * Opens the patient live queue 60 minutes before the first booked session of
 * the day (once per WIB day) and closes it when today is closed. Staff can
 * still toggle the switch by hand; auto-open never re-opens after a manual off.
 */

const db = require('../db');
const realtimeSync = require('../realtime-sync');
const logger = require('../utils/logger');
const { getSessionSettings, getCachedSessionSettings } = require('./booking-session-settings');

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
const LEAD_MINUTES = 60;

function toMinutes(hhmm) {
    const [h, m] = String(hhmm || '').split(':').map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
}

function wibParts(now) {
    const wib = new Date(now.getTime() + WIB_OFFSET_MS);
    return {
        dateStr: wib.toISOString().slice(0, 10),
        minute: wib.getUTCHours() * 60 + wib.getUTCMinutes()
    };
}

function wibMinuteOfDay(now) {
    return wibParts(now).minute;
}

function computeOpenWindow(settings, bookedSessions, leadMinutes = LEAD_MINUTES) {
    const booked = new Set((bookedSessions || []).map(Number));
    const starts = [];
    const ends = [];
    for (const setting of settings || []) {
        if (!booked.has(Number(setting.session))) continue;
        const start = toMinutes(setting.startTime);
        const end = toMinutes(setting.endTime);
        if (start === null || end === null) continue;
        starts.push(start);
        ends.push(end);
    }
    if (!starts.length) return null;
    return { openMinute: Math.max(0, Math.min(...starts) - leadMinutes), closeMinute: Math.max(...ends) };
}

function queueFlags(row) {
    return {
        is_queue_visible: Boolean(Number(row?.is_queue_visible)),
        doctor_arrived: Boolean(Number(row?.doctor_arrived)),
        is_on_break: Boolean(Number(row?.is_on_break))
    };
}

async function broadcastFlags() {
    const [[row]] = await db.query('SELECT is_queue_visible, doctor_arrived, is_on_break FROM clinic_queue_settings WHERE id = 1');
    if (realtimeSync?.broadcast) realtimeSync.broadcast({ type: 'queue:settings_changed', ...queueFlags(row) });
}

async function runAutoOpen({ now = new Date() } = {}) {
    const { dateStr, minute } = wibParts(now);
    try {
        const [bookedRows] = await db.query(
            "SELECT DISTINCT session FROM sunday_appointments WHERE appointment_date = ? AND session IS NOT NULL AND status IN ('pending_confirmation', 'confirmed', 'completed')",
            [dateStr]);
        if (!bookedRows.length) return { opened: false, reason: 'no_bookings' };

        const active = await getSessionSettings();
        const window = computeOpenWindow(getCachedSessionSettings() || active, bookedRows.map(r => r.session));
        if (!window) return { opened: false, reason: 'no_bookings' };
        if (minute < window.openMinute || minute >= window.closeMinute) return { opened: false, reason: 'outside_window' };

        const [closings] = await db.query('SELECT id FROM sunday_clinic_closings WHERE clinic_date = ? LIMIT 1', [dateStr]);
        if (closings.length) return { opened: false, reason: 'closed' };

        const [result] = await db.query(
            'UPDATE clinic_queue_settings SET is_queue_visible = 1, auto_opened_date = ? WHERE id = 1 AND (auto_opened_date IS NULL OR auto_opened_date <> ?)',
            [dateStr, dateStr]);
        if (!result || !result.affectedRows) return { opened: false, reason: 'already_opened' };

        await broadcastFlags();
        return { opened: true, reason: 'opened' };
    } catch (error) {
        if (error && error.code === 'ER_BAD_FIELD_ERROR') {
            logger.warn('LiveQueueAutoToggle: auto_opened_date column missing, run 20261212_queue_auto_open.sql');
            return { opened: false, reason: 'schema_missing' };
        }
        throw error;
    }
}

async function closeForClosing(clinicDate, { now = new Date() } = {}) {
    if (clinicDate !== wibParts(now).dateStr) return false;
    await db.query('UPDATE clinic_queue_settings SET is_queue_visible = 0 WHERE id = 1');
    await broadcastFlags();
    return true;
}

module.exports = { computeOpenWindow, wibMinuteOfDay, runAutoOpen, closeForClosing };
