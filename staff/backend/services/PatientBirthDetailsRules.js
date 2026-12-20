'use strict';

/**
 * Pure rules for asking a patient to complete the birth details (place, date, method)
 * of an already ended pregnancy. Dates are 'YYYY-MM-DD' strings; day maths uses calendar
 * day numbers, never toISOString.
 */

const { toDateString } = require('./PregnancyEnd');
const { dayNumber, fromDayNumber } = require('./CurrentPregnancy');
const { gaWeeksAt, lossTypeForGa, SAME_PREGNANCY_DAYS } = require('./PregnancyEpisodeRules');
const { PatientReportError, termForGa } = require('./PatientPregnancyReportRules');

const REVIEW_REASON_COMPLETED = 'Dilengkapi pasien';
const REVIEW_REASON_MISMATCH = 'Jawaban pasien tidak cocok dengan tanggal';
const PATIENT_INDICATION = 'Menurut pasien, indikasi belum diisi';
const WINDOW_YEARS = 2;
const REVIEW_REASON_MAX = 255; // pregnancies.review_reason VARCHAR(255)
// Rows a patient merge marked (PatientMergeService): artefacts, never asked about.
const MERGE_REVIEW_REASONS = Object.freeze([
    'Digabung dari pasien lain',
    'Kemungkinan duplikat setelah gabung pasien'
]);
const FULL_TERM_DAYS = 280;
const MAX_PLACE_LENGTH = 120;
const MIN_BIRTH_GA_WEEKS = 20;
const MAX_REPORT_GA_WEEKS = 45;
const ANSWERS = Object.freeze(['lahir', 'keguguran', 'ektopik']);
const DELIVERY_LABELS = Object.freeze({
    normal: 'Spt B (Spontan)',
    sc: 'SC (Caesar)',
    vakum: 'Vakum',
    forceps: 'Forceps'
});
const INDICATION_METHODS = Object.freeze(['SC (Caesar)', 'Vakum', 'Forceps']);
const MONTHS = Object.freeze([
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
]);

function fail(message) {
    return new PatientReportError(400, message);
}

function blank(value) {
    return value === null || value === undefined || String(value).trim() === '';
}

function hphtOf(row) {
    const hpht = toDateString(row && row.hpht);
    if (hpht) return hpht;
    const hpl = toDateString(row && row.hpl);
    return hpl ? fromDayNumber(dayNumber(hpl) - FULL_TERM_DAYS) : null;
}

/** ended_on, else hpl, else hpht + 280. */
function referenceDate(row) {
    if (!row) return null;
    const endedOn = toDateString(row.ended_on);
    if (endedOn) return endedOn;
    const hpl = toDateString(row.hpl);
    if (hpl) return hpl;
    const hpht = toDateString(row.hpht);
    return hpht ? fromDayNumber(dayNumber(hpht) + FULL_TERM_DAYS) : null;
}

/** true = empty. place/method are only asked for births, or when the outcome is unknown. */
function needsOf(row) {
    const outcome = row && row.outcome === 'unknown';
    const asksDetails = outcome || (row && (row.outcome === 'lahir_hidup' || row.outcome === 'lahir_mati'));
    return {
        outcome: Boolean(outcome),
        ended_on: !toDateString(row && row.ended_on),
        place: Boolean(asksDetails) && blank(row.delivery_place),
        method: Boolean(asksDetails) && blank(row.delivery_method)
    };
}

function windowStart(todayStr) {
    const [y, m, d] = todayStr.split('-').map(Number);
    const lastDay = new Date(Date.UTC(y - WINDOW_YEARS, m, 0)).getUTCDate();
    const pad = n => String(n).padStart(2, '0');
    return `${y - WINDOW_YEARS}-${pad(m)}-${pad(Math.min(d, lastDay))}`;
}

function isMergeArtefact(row) {
    const reason = row && row.review_reason ? String(row.review_reason) : '';
    return MERGE_REVIEW_REASONS.some(r => reason.includes(r));
}

/** An unknown-outcome ended row whose HPHT is within 14 days of an ongoing row is that same pregnancy. */
function sameAsOngoing(row, rows) {
    const hpht = hphtOf(row);
    if (!hpht || !Array.isArray(rows)) return false;
    const day = dayNumber(hpht);
    return rows.some(other => {
        if (!other || other === row || other.status !== 'ongoing') return false;
        const otherHpht = hphtOf(other);
        return Boolean(otherHpht) && Math.abs(dayNumber(otherHpht) - day) <= SAME_PREGNANCY_DAYS;
    });
}

/** rows = the patient's full pregnancy list (needed for the same-pregnancy rule). */
function isEligible(row, todayStr, rows = []) {
    if (!row || row.status !== 'ended' || row.patient_birth_report_at) return false;
    if (isMergeArtefact(row)) return false;
    const ref = referenceDate(row);
    if (!ref || !todayStr) return false;
    if (dayNumber(ref) < dayNumber(windowStart(todayStr))) return false;
    const need = needsOf(row);
    if (need.outcome) return !sameAsOngoing(row, rows);
    const isBirth = row.outcome === 'lahir_hidup' || row.outcome === 'lahir_mati';
    return isBirth && (need.place || need.method);
}

function pickEligible(rows, todayStr) {
    const all = Array.isArray(rows) ? rows : [];
    const list = all.filter(r => isEligible(r, todayStr, all));
    if (!list.length) return null;
    list.sort((a, b) => (dayNumber(referenceDate(b)) - dayNumber(referenceDate(a)))
        || (Number(b.id) - Number(a.id)));
    return list[0];
}

function labelOf(row) {
    const dateStr = toDateString(row && row.hpl)
        || toDateString(row && row.ended_on)
        || (toDateString(row && row.hpht) ? referenceDate({ hpht: row.hpht }) : null);
    if (!dateStr) return 'Kehamilan';
    const [y, m] = dateStr.split('-').map(Number);
    return `Kehamilan dengan perkiraan lahir ${MONTHS[m - 1]} ${y}`;
}

function normalizePlace(raw) {
    if (blank(raw)) return null;
    const place = String(raw).trim();
    if (place.length > MAX_PLACE_LENGTH) throw fail('Tempat terlalu panjang (maksimal 120 karakter).');
    return place;
}

function normalizeMethod(raw) {
    if (blank(raw)) return null;
    if (typeof raw === 'string' && Object.prototype.hasOwnProperty.call(DELIVERY_LABELS, raw)) {
        return DELIVERY_LABELS[raw];
    }
    throw fail('Cara persalinan tidak valid.');
}

function validateDate(raw, hpht, today) {
    if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || !toDateString(raw)) {
        throw fail('Tanggal wajib diisi.');
    }
    const endedOn = toDateString(raw);
    const endDay = dayNumber(endedOn);
    const hphtDay = hpht ? dayNumber(hpht) : null;
    const todayDay = today ? dayNumber(today) : null;
    if (hphtDay !== null && endDay < hphtDay) throw fail('Tanggal tidak boleh sebelum HPHT.');
    if (todayDay !== null && endDay > todayDay) throw fail('Tanggal tidak boleh di masa depan.');
    return endedOn;
}

/** Keep an earlier review reason: 'old; new' (never the same reason twice). */
function appendReason(oldReason, newReason) {
    const old = blank(oldReason) ? '' : String(oldReason).trim();
    if (!old) return newReason;
    if (old.split(';').map(p => p.trim()).includes(newReason)) {
        return old.length <= REVIEW_REASON_MAX ? old : `${old.slice(0, REVIEW_REASON_MAX - 3)}...`;
    }
    const joined = `${old}; ${newReason}`;
    if (joined.length <= REVIEW_REASON_MAX) return joined;
    // pregnancies.review_reason is VARCHAR(255): keep the new reason whole, shorten the old part.
    const room = REVIEW_REASON_MAX - newReason.length - '...; '.length;
    return room > 0 ? `${old.slice(0, room)}...; ${newReason}` : newReason.slice(0, REVIEW_REASON_MAX);
}

/**
 * Validate the patient's completion answer -> { cols, report } for the pregnancies UPDATE.
 * cols holds only columns that are empty in `row`; patient_birth_report_at is set by the service.
 */
function normalizeBirthDetails(body, row, { today, patientId } = {}) {
    const b = body && typeof body === 'object' ? body : {};
    const need = needsOf(row);
    const cols = {};
    let reviewReason = REVIEW_REASON_COMPLETED;
    let answer = null;
    let endedOn = toDateString(row.ended_on);
    let place = null;
    let method = null;
    const hpht = hphtOf(row);

    if (need.outcome) {
        answer = b.answer;
        if (!ANSWERS.includes(answer)) throw fail('Jawaban tidak valid.');
        if (need.ended_on) {
            endedOn = validateDate(b.ended_on, hpht, today);
            const ga = gaWeeksAt(hpht, endedOn);
            if (ga !== null && ga > MAX_REPORT_GA_WEEKS) {
                throw fail('Tanggal tidak sesuai dengan usia kehamilan ini. Periksa kembali tanggalnya.');
            }
            if (answer === 'lahir' && ga !== null && ga < MIN_BIRTH_GA_WEEKS) {
                throw fail('Tanggal lahir tidak sesuai dengan usia kehamilan ini. Periksa kembali tanggalnya.');
            }
            cols.ended_on = endedOn;
        }
        const ga = gaWeeksAt(hpht, endedOn);
        place = normalizePlace(b.place);
        method = answer === 'lahir' ? normalizeMethod(b.delivery) : null;
        if (answer === 'lahir') {
            if (need.place && !place) throw fail('Tempat bersalin wajib diisi.');
            if (need.method && !method) throw fail('Cara persalinan tidak valid.');
        }
        if (need.place && place) cols.delivery_place = place;
        if (answer === 'lahir' && need.method && method) cols.delivery_method = method;

        let mismatch = false;
        if (!need.ended_on && ga !== null) {
            if (answer === 'lahir' && ga < MIN_BIRTH_GA_WEEKS) mismatch = true;
            if (answer === 'keguguran' && ga >= MIN_BIRTH_GA_WEEKS) mismatch = true;
        }
        // A loss type needs a gestational age; without one the outcome stays 'unknown' for staff.
        if (answer === 'keguguran' && ga === null) mismatch = true;
        if (mismatch) {
            reviewReason = REVIEW_REASON_MISMATCH;
        } else {
            if (answer === 'lahir') {
                cols.outcome = 'lahir_hidup';
                if (blank(row.term) && ga !== null) cols.term = termForGa(ga);
            } else if (answer === 'ektopik') {
                cols.outcome = 'ektopik';
            } else {
                cols.outcome = lossTypeForGa(ga);
            }
        }
        if (blank(row.ga_weeks_at_end) && ga !== null) cols.ga_weeks_at_end = Math.min(ga, 127);
    } else {
        place = normalizePlace(b.place);
        method = need.method ? normalizeMethod(b.delivery) : null;
        if (need.place && !place) throw fail('Tempat bersalin wajib diisi.');
        if (need.method && !method) throw fail('Cara persalinan tidak valid.');
        if (need.place) cols.delivery_place = place;
        if (need.method) cols.delivery_method = method;
    }

    if (cols.delivery_method && INDICATION_METHODS.includes(cols.delivery_method)
        && blank(row.delivery_indication)) {
        cols.delivery_indication = PATIENT_INDICATION;
    }

    const report = {
        answer: need.outcome ? answer : null,
        ended_on: cols.ended_on || null, // only a date the patient herself gave
        place: cols.delivery_place || null,
        delivery: cols.delivery_method ? b.delivery : null,
        filled: Object.keys(cols)
    };
    cols.needs_review = 1;
    cols.review_reason = appendReason(row.review_reason, reviewReason);
    cols.patient_birth_report = JSON.stringify(report);
    cols.updated_by = `patient:${patientId}`;
    return { cols, report };
}

module.exports = {
    REVIEW_REASON_COMPLETED,
    REVIEW_REASON_MISMATCH,
    PATIENT_INDICATION,
    WINDOW_YEARS,
    referenceDate,
    needsOf,
    isEligible,
    isMergeArtefact,
    appendReason,
    pickEligible,
    labelOf,
    normalizeBirthDetails
};
