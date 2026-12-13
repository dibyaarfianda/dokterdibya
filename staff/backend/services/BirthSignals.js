'use strict';

// Pure rules: signs that a patient has probably delivered while her pregnancy is still 'ongoing'.
// No sign closes a pregnancy; staff or the patient decide. Day math is on 'YYYY-MM-DD' strings.

const { datingOf, dayNumber, fromDayNumber } = require('./CurrentPregnancy');
const { toDateString } = require('./PregnancyEnd');
const { VISIT_LOCATION_CONFIG } = require('../constants/visitLocations');
const { POSTNATAL_COMPLAINT } = require('../constants/preAnamnesaCatalog');

const MIN_DAYS_SINCE_HPHT = 140; // 20 weeks
const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus',
    'September', 'Oktober', 'November', 'Desember'];
const SC_METHOD = 'SC (Caesar)';
const PASSED_STATUSES = new Set(['planned', 'confirmed', 'in_progress', 'completed']);
const AHEAD_STATUSES = new Set(['planned', 'confirmed']);
const SC_FORM_TIMES = new Set(['kurang_1_minggu', '1_2_minggu', '3_6_minggu']);

const POSTNATAL_TEXT = /\b(?:post|pasca)[\s-]*(?:sc|partum|salin|persalinan|melahirkan|spontan)\b|\bnifas\b/gi;
const NEGATING_PREFIX = /(?:\briwayat|\br\/|\bbekas)$/i;

function formatDay(dateStr) {
    const [y, m, d] = dateStr.split('-').map(Number);
    return `${d} ${MONTHS[m - 1]} ${y}`;
}

function locationLabel(location) {
    const config = VISIT_LOCATION_CONFIG[location];
    return config ? config.name : null;
}

/** True when the text says "post/pasca SC|partum|salin|..." or "nifas", unless the match follows riwayat, r/ or bekas. */
function matchesPostnatalText(text) {
    if (typeof text !== 'string' || !text) return false;
    POSTNATAL_TEXT.lastIndex = 0;
    let match;
    while ((match = POSTNATAL_TEXT.exec(text)) !== null) {
        if (!NEGATING_PREFIX.test(text.slice(0, match.index).trimEnd())) return true;
    }
    return false;
}

/** The pre-anamnesa form says "after delivery": complaint pasca_salin, or pasca_operasi of an SC up to 6 weeks ago. */
function isPostnatalForm({ complaints, answers } = {}) {
    const list = Array.isArray(complaints) ? complaints : [];
    if (list.includes(POSTNATAL_COMPLAINT)) return true;
    if (!list.includes('pasca_operasi')) return false;
    const a = answers || {};
    return a.jenis_operasi === 'sesar' && SC_FORM_TIMES.has(a.waktu_operasi);
}

function activeSchedules(schedules) {
    return (Array.isArray(schedules) ? schedules : [])
        .map(s => ({ date: toDateString(s && s.surgery_date), location: s && s.location, status: s && s.status }))
        .filter(s => s.date);
}

function newestPassedSc(schedules, today, minDate) {
    const items = activeSchedules(schedules);
    if (items.some(s => s.date >= today && AHEAD_STATUSES.has(s.status))) return null; // rescheduled: a later SC is ahead
    const passed = items.filter(s => s.date < today && s.date >= minDate && PASSED_STATUSES.has(s.status)).sort((a, b) => (a.date < b.date ? 1 : -1));
    return passed[0] || null;
}

function context(pregnancy, today) {
    if (!pregnancy || pregnancy.status !== 'ongoing') return null;
    const dating = datingOf(pregnancy);
    const todayStr = toDateString(today);
    if (!dating || !todayStr) return null;
    const snoozed = toDateString(pregnancy.report_snoozed_until);
    if (snoozed && snoozed >= todayStr) return null;
    const minDate = fromDayNumber(dayNumber(dating.hpht) + MIN_DAYS_SINCE_HPHT);
    if (todayStr < minDate) return null;
    return { dating, today: todayStr, minDate };
}

/** Signs in the order sc_passed, past_hpl, postnatal_text, postnatal_form. */
function computeBirthSignals({ pregnancy, today, schedules, visits, forms, hplGraceDays = 0 } = {}) {
    const ctx = context(pregnancy, today);
    if (!ctx) return [];
    const signs = [];

    const passed = newestPassedSc(schedules, ctx.today, ctx.minDate);
    if (passed) {
        const place = locationLabel(passed.location);
        signs.push({
            code: 'sc_passed',
            text: `Rencana SC ${formatDay(passed.date)}${place ? ` di ${place}` : ''} sudah lewat.`
        });
    }

    if (dayNumber(ctx.today) > dayNumber(ctx.dating.hpl) + hplGraceDays) {
        signs.push({
            code: hplGraceDays > 0 ? `past_hpl_${hplGraceDays}` : 'past_hpl',
            text: `HPL ${formatDay(ctx.dating.hpl)} sudah lewat.`
        });
    }

    const atOrAfterMin = row => {
        const date = toDateString(row && row.date);
        return Boolean(date) && date >= ctx.minDate;
    };
    const visitList = Array.isArray(visits) ? visits : [];
    if (visitList.some(v => atOrAfterMin(v) && (matchesPostnatalText(v.diagnosis) || matchesPostnatalText(v.complaint)))) {
        signs.push({ code: 'postnatal_text', text: 'Kunjungan ini tercatat setelah persalinan.' });
    }
    const formList = Array.isArray(forms) ? forms : [];
    if (formList.some(f => atOrAfterMin(f) && isPostnatalForm(f))) {
        signs.push({ code: 'postnatal_form', text: 'Pasien memilih kontrol setelah melahirkan.' });
    }
    return signs;
}

/** Prefill for the birth form from the newest passed SC, or null. */
function birthPrefill({ pregnancy, today, schedules } = {}) {
    const ctx = context(pregnancy, today);
    if (!ctx) return null;
    const passed = newestPassedSc(schedules, ctx.today, ctx.minDate);
    if (!passed) return null;
    return {
        ended_on: passed.date,
        delivery_method: SC_METHOD,
        delivery_place: locationLabel(passed.location)
    };
}

module.exports = { MIN_DAYS_SINCE_HPHT, matchesPostnatalText, isPostnatalForm, computeBirthSignals, birthPrefill };
