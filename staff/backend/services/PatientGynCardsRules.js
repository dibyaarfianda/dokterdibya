'use strict';

const { daysBetween } = require('./PregnancyTrackerDetailsRules');

const OVERDUE_MAX_DAYS = 90;
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Strict calendar check; returns the same 'YYYY-MM-DD' string or null. */
function validYmd(value) {
    const text = typeof value === 'string' ? value : '';
    const m = YMD_RE.exec(text);
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const date = new Date(Date.UTC(y, mo - 1, d));
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
    return text;
}

function ageOn(birthYmd, todayYmd) {
    const birth = validYmd(birthYmd);
    const today = validYmd(todayYmd);
    if (!birth || !today) return null;
    const [by, bm, bd] = birth.split('-').map(Number);
    const [ty, tm, td] = today.split('-').map(Number);
    let age = ty - by;
    if (tm < bm || (tm === bm && td < bd)) age -= 1;
    return age < 0 ? null : age;
}

function ageGroup(age) {
    if (typeof age !== 'number' || !Number.isFinite(age)) return '20_39';
    if (age < 10) return 'under_10';
    if (age < 20) return '10_19';
    if (age < 40) return '20_39';
    if (age < 50) return '40_49';
    return '50_plus';
}

function kontrolCard({ planning, bookingDates, visitSince, today }) {
    if (!planning || planning.kontrol_interval === 'tidak_perlu') return null;
    const date = validYmd(planning.kontrol_date);
    const now = validYmd(today);
    if (!date || !now) return null;
    const diff = daysBetween(now, date); // > 0 = date still ahead
    if (diff === null) return null;
    let state;
    let days;
    if (diff >= 0) {
        state = 'upcoming';
        days = diff;
    } else {
        if (visitSince || -diff > OVERDUE_MAX_DAYS) return null;
        state = 'overdue';
        days = -diff;
    }
    const bookings = (Array.isArray(bookingDates) ? bookingDates : [])
        .map(validYmd)
        .filter((b) => b && b >= now)
        .sort();
    let bookingDate = null;
    if (bookings.length) {
        state = 'booked';
        bookingDate = bookings[0];
    }
    return { date, state, days, booking_date: bookingDate };
}

module.exports = { validYmd, ageOn, ageGroup, kontrolCard };
