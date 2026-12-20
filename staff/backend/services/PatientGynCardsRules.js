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

const EVENT_KONTROL = {
    pasca_salin: { showFrom: 7, due: 42 },
    lanjutan: { showFrom: 7, due: 42 },
    pasca_operasi: { showFrom: 7, due: 14 }
};

/**
 * Kontrol after a pregnancy ended (pasca_salin = live birth, lanjutan = any other end, never named to the
 * patient) or after an operation. Shown from day 7; due on day 42 (pregnancy) or day 14 (operation);
 * overdue for OVERDUE_MAX_DAYS, then gone. A visit since the event removes it. User decision 20 Dec 2026.
 */
function eventKontrolCard({ kind, eventDate, bookingDates, visitSince, today } = {}) {
    const plan = Object.prototype.hasOwnProperty.call(EVENT_KONTROL, kind) ? EVENT_KONTROL[kind] : null;
    const event = validYmd(eventDate);
    const now = validYmd(today);
    if (!plan || !event || !now || visitSince) return null;
    if (now < addDaysYmd(event, plan.showFrom)) return null;
    const card = kontrolCard({
        planning: { kontrol_date: addDaysYmd(event, plan.due) }, bookingDates, visitSince: false, today: now
    });
    return card ? { ...card, reason: kind } : null;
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
        next_period: predict && addDaysYmd(last, length) >= now ? addDaysYmd(last, length) : null,
        average_days: averageDays,
        predict,
        can_log: canLog
    };
}

// ---- Hasil USG ginekologi -------------------------------------------------
// Words and units are the ones the resume prints (GYN_LABELS and gynUsgText in
// routes/medical-records.js); PatientGynCardsWords.test.js keeps them in step.
// The echo, septa and dinding of a mass are never read here.

const USG_LINES = [
    ['rahim', 'Rahim'], ['mioma', 'Mioma'], ['adenomiosis', 'Adenomiosis'], ['endometrium', 'Endometrium'],
    ['ovarium_kanan', 'Ovarium kanan'], ['ovarium_kiri', 'Ovarium kiri'], ['massa', 'Massa']
];
const POSITION_WORDS = { anteverted: 'Anteverted', retroverted: 'Retroverted', anteflexed: 'Anteflexed', retroflexed: 'Retroflexed' };
const PRESENCE_WORDS = { ada: 'Ada', tidak_ada: 'Tidak' };

/** Own-property lookup, so "constructor" or "toString" never match. */
function wordOf(map, key) {
    return typeof key === 'string' && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : '';
}

/** Same rule as the resume: blank or only dashes is empty. */
function answer(value) {
    const text = String(value === undefined || value === null ? '' : value).trim();
    return /^-*$/.test(text) ? '' : text;
}

function sizeOf(...values) {
    const sizes = values.map(answer);
    return sizes[0] ? sizes.filter(Boolean).join(' x ') : '';
}

function tickedWords(data, pairs) {
    return pairs.filter(([field]) => data[field]).map(([, label]) => label).join(', ');
}

function usgLineValues(usg) {
    const uterusSize = sizeOf(usg.uterus_length, usg.uterus_width, usg.uterus_depth);
    const position = wordOf(POSITION_WORDS, answer(usg.uterus_posisi)) || answer(usg.uterus_posisi);
    const volume = answer(usg.uterus_volume);
    const rahim = [position, uterusSize && `${uterusSize} cm`, volume && `${volume} ml`].filter(Boolean).join(', ');

    const miomaTypes = tickedWords(usg, [['mioma_submukosa', 'Submukosa'], ['mioma_intramural', 'Intramural'], ['mioma_subserosa', 'Subserosa']]);
    const miomaSize = sizeOf(usg.mioma_size_1, usg.mioma_size_2, usg.mioma_size_3);
    const mioma = wordOf(PRESENCE_WORDS, usg.mioma)
        ? [
            wordOf(PRESENCE_WORDS, usg.mioma) + (usg.mioma === 'ada' && miomaTypes ? ` (${miomaTypes})` : ''),
            usg.mioma === 'ada' && miomaSize && `ukuran ${miomaSize} cm`,
            usg.mioma === 'ada' && usg.mioma_multiple === 'ya' && 'multiple'
        ].filter(Boolean).join(', ')
        : '';

    const morphology = tickedWords(usg, [
        ['endo_trilaminar', 'Trilaminar'], ['endo_echogenic', 'Echogenic'], ['endo_irregular', 'Tidak teratur'], ['endo_normal', 'Normal'],
        ['endo_thick', 'Tebal'], ['endo_polyp', 'Polip'], ['endo_fluid', 'Cairan']
    ]);
    const thickness = answer(usg.endometrium_thickness);
    const endometrium = [thickness && `${thickness} mm`, morphology].filter(Boolean).join(', ');

    const ovary = (side) => {
        const size = sizeOf(usg[`ovarium_${side}_1`], usg[`ovarium_${side}_2`], usg[`ovarium_${side}_3`]);
        const follicles = [usg[`folikel_${side}_min`], usg[`folikel_${side}_max`]].map(answer).filter(Boolean).join(' - ');
        return [
            size ? `${size} cm` : usg[`ovarium_${side}_visible`] && 'Teridentifikasi',
            follicles && `folikel ${follicles} mm`
        ].filter(Boolean).join(', ');
    };
    const withPco = (text) => (text && usg.ovarium_pco ? `${text}, PCO` : text);

    // The form shows the details of a mass only while "Ada Massa" is ticked.
    const massSize = usg.ovarium_massa ? sizeOf(usg.massa_size_1, usg.massa_size_2) : '';
    const massTypes = usg.ovarium_massa
        ? tickedWords(usg, [['massa_kista_sederhana', 'Kista sederhana'], ['massa_kista_kompleks', 'Kista kompleks'], ['massa_padat', 'Padat'], ['massa_campuran', 'Campuran']])
        : '';
    const massa = usg.ovarium_massa
        ? ['Ada', massSize && `ukuran ${massSize} cm`, massTypes].filter(Boolean).join(', ')
        : '';

    return {
        rahim,
        mioma,
        adenomiosis: wordOf(PRESENCE_WORDS, usg.adenomyosis),
        endometrium,
        ovarium_kanan: withPco(ovary('kanan')),
        ovarium_kiri: withPco(ovary('kiri')),
        massa,
        hasFinding: Boolean(
            answer(usg.kesan) || sizeOf(usg.uterus_length, usg.uterus_width, usg.uterus_depth) || wordOf(PRESENCE_WORDS, usg.mioma)
            || wordOf(PRESENCE_WORDS, usg.adenomyosis) || thickness
            || sizeOf(usg.ovarium_kanan_1, usg.ovarium_kanan_2, usg.ovarium_kanan_3)
            || sizeOf(usg.ovarium_kiri_1, usg.ovarium_kiri_2, usg.ovarium_kiri_3)
            || massSize
        )
    };
}

function usgEntry({ mr_id, date, location_label, usg } = {}) {
    if (!usg || typeof usg !== 'object') return null;
    const values = usgLineValues(usg);
    if (!values.hasFinding) return null;
    const lines = USG_LINES
        .filter(([key]) => values[key])
        .map(([key, label]) => ({ key, label, value: values[key], previous: null }));
    // PCO is normally appended to an ovary line; with no ovary line it stands alone, after the ovary position.
    if (usg.ovarium_pco && !lines.some((l) => l.key === 'ovarium_kanan' || l.key === 'ovarium_kiri')) {
        const at = lines.findIndex((l) => l.key === 'massa');
        lines.splice(at === -1 ? lines.length : at, 0, { key: 'pco', label: 'PCO', value: 'Ya', previous: null });
    }
    return {
        mr_id: mr_id || null,
        date: date || null,
        location_label: location_label || '',
        kesan: answer(usg.kesan) || null,
        lines
    };
}

const PREVIOUS_KEYS = ['mioma', 'endometrium', 'massa'];

/** `visits` newest first: [{ mr_id, date, location_label, usg }]. */
function usgCard(visits) {
    const entries = (Array.isArray(visits) ? visits : []).map(usgEntry).filter(Boolean);
    if (!entries.length) return { latest: null, history: [] };
    const [latest, ...history] = entries;
    for (const line of latest.lines) {
        if (!PREVIOUS_KEYS.includes(line.key)) continue;
        for (const older of history) {
            const found = older.lines.find((l) => l.key === line.key);
            if (!found) continue;
            if (found.value !== line.value) line.previous = { value: found.value, date: older.date, mr_id: older.mr_id };
            break;
        }
    }
    return { latest, history };
}

module.exports = { validYmd, ageOn, ageGroup, kontrolCard, eventKontrolCard, addDaysYmd, cycleCard, usgEntry, usgCard };
