'use strict';

const { daysBetween } = require('./PregnancyTrackerDetailsRules');

const OVERDUE_MAX_DAYS = 90;
const HALF_YEAR_DAYS = 183;
const YEAR_DAYS = 365;
const RECENT_PERIOD_DAYS = 60;
const NO_PREDICT_KB = ['suntik_3bln', 'suntik_1bln', 'implant'];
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

/** Adds whole days to a valid 'YYYY-MM-DD' (UTC calendar arithmetic, no timezone shift). */
function addDaysYmd(ymd, days) {
    const [y, m, d] = ymd.split('-').map(Number);
    const date = new Date(Date.UTC(y, m - 1, d + days));
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function cycleCard({ age, logged, clinic, lastPregnancyEnd, today }) {
    const now = validYmd(today);
    if (!now) return null;
    const known = typeof age === 'number' && Number.isFinite(age);
    if (known && age < 10) return null;

    const dates = Array.from(new Set((Array.isArray(logged) ? logged : []).map(validYmd).filter((d) => d && d <= now))).sort();
    const end = validYmd(lastPregnancyEnd);
    if (end) {
        const sinceEnd = daysBetween(end, now);
        if (sinceEnd !== null && sinceEnd < HALF_YEAR_DAYS && !dates.some((d) => d > end)) return null;
    }

    const patientDate = dates.length ? dates[dates.length - 1] : null;
    let clinicDate = validYmd(clinic && clinic.hpht);
    if (clinicDate) {
        const old = daysBetween(clinicDate, now);
        if (clinicDate > now || old === null || old > HALF_YEAR_DAYS) clinicDate = null;
    }

    const canLog = known && age < 20 ? 'inline' : 'page';
    let source = null;
    let last = null;
    if (patientDate && (!clinicDate || patientDate >= clinicDate)) {
        source = 'patient';
        last = patientDate;
    } else if (clinicDate) {
        source = 'clinic';
        last = clinicDate;
    }
    if (!last) {
        if (known && age >= 50) return null;
        return { source: null, source_date: null, last_period: null, cycle_day: null, next_period: null, average_days: null, predict: false, can_log: canLog };
    }

    const since = daysBetween(last, now);
    if (known && age >= 50 && since > YEAR_DAYS) return null;

    const gaps = [];
    for (let i = 1; i < dates.length; i += 1) {
        const gap = daysBetween(dates[i - 1], dates[i]);
        if (gap >= 1 && gap <= 59) gaps.push(gap);
    }
    const averageDays = gaps.length ? Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length) : null;

    const clinicLength = /^\d+$/.test(String(clinic && clinic.siklus_mens ? clinic.siklus_mens : '').trim())
        ? Number(String(clinic.siklus_mens).trim()) : null;
    const length = averageDays !== null ? averageDays
        : (clinicLength !== null && clinicLength >= 15 && clinicLength <= 60 ? clinicLength : null);

    const recent = since <= RECENT_PERIOD_DAYS;
    const blocked = NO_PREDICT_KB.includes(clinic && clinic.metode_kb);
    const predict = length !== null && recent && !blocked;

    return {
        source,
        source_date: source === 'patient' ? last : (clinic.record_date || null),
        last_period: last,
        cycle_day: recent ? since + 1 : null,
        next_period: predict ? addDaysYmd(last, length) : null,
        average_days: averageDays,
        predict,
        can_log: canLog
    };
}

module.exports = { validYmd, ageOn, ageGroup, kontrolCard, cycleCard };
