'use strict';

const { hasClinicStarted, todayWib, wibMinutes } = require('./ClinicStartTime');

const POPUP_OPEN_MINUTES = 18 * 60;

function nextDay(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/**
 * Status of a new portal booking. A session that needs no confirmation, or a
 * same-day booking made at/after the clinic start, is confirmed directly.
 */
function resolveBookingConfirmation({ requiresConfirmation, appointmentDate, clinicStart, now = new Date() }) {
    if (!requiresConfirmation) return { status: 'confirmed', enablePopupNow: false };
    const today = todayWib(now);
    const isSameDay = appointmentDate === today;
    if (isSameDay && hasClinicStarted(appointmentDate, clinicStart, now)) {
        return { status: 'confirmed', enablePopupNow: false };
    }
    const isNextDay = appointmentDate === nextDay(today);
    const enablePopupNow = isSameDay || (isNextDay && wibMinutes(now) >= POPUP_OPEN_MINUTES);
    return { status: 'pending_confirmation', enablePopupNow };
}

module.exports = { resolveBookingConfirmation };
