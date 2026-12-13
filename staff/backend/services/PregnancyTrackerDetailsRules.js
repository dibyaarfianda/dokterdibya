'use strict';

const { VISIT_LOCATION_CONFIG } = require('../constants/visitLocations');

const DAY_MS = 86400000;
const WALK_IN_LABEL = 'Walk-in';
const KLINIK_LABEL = 'Klinik Privat';
const SUNDAY_ACTIVE = ['confirmed', 'pending', 'pending_confirmation'];
const HOSPITAL_INACTIVE = ['cancelled', 'completed', 'no_show'];

const TRIMESTER_OBJECT = { first: 'trimester_1', second: 'trimester_2', screening: 'screening', third: 'trimester_3' };
const PRESENTATION_LABEL = { cephalic: 'Kepala di bawah', breech: 'Bokong', shoulder: 'Lintang' };

function ymdToUtcDay(ymd) {
    if (ymd instanceof Date) {
        if (Number.isNaN(ymd.getTime())) return null;
        return Date.UTC(ymd.getFullYear(), ymd.getMonth(), ymd.getDate()) / DAY_MS;
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
    if (!m) return null;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS;
}

function utcDayToYmd(day) {
    const d = new Date(day * DAY_MS);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function text(value) {
    if (value === null || value === undefined) return null;
    const s = String(value).trim();
    return s === '' ? null : s;
}

function trimesterOf(weeks) {
    if (weeks < 14) return 1;
    if (weeks < 28) return 2;
    return 3;
}

function hphtOf(pregnancy) {
    if (!pregnancy) return null;
    const hpl = ymdToUtcDay(pregnancy.hpl);
    if (hpl !== null) return utcDayToYmd(hpl - 280);
    const hpht = ymdToUtcDay(pregnancy.hpht);
    return hpht === null ? null : utcDayToYmd(hpht);
}

function daysBetween(fromYmd, toYmd) {
    const a = ymdToUtcDay(fromYmd);
    const b = ymdToUtcDay(toYmd);
    if (a === null || b === null) return null;
    return b - a;
}

function gaLabel(days) {
    if (typeof days !== 'number' || !Number.isFinite(days) || days < 0 || days > 315) return null;
    return `${Math.floor(days / 7)} mgg ${days % 7} hr`;
}

function parseEfwGrams(value) {
    const s = text(value);
    if (!s) return null;
    const m = /\d[\d.,]*/.exec(s);
    if (!m) return null;
    let token = m[0].replace(/[.,]+$/, '');
    if (/^\d{1,3}(\.\d{3})+$/.test(token)) token = token.replace(/\./g, '');
    else token = token.replace(',', '.');
    let n = Number(token);
    if (!Number.isFinite(n)) return null;
    if (/kg/i.test(s.slice(m.index + m[0].length))) n *= 1000;
    n = Math.round(n);
    return n >= 50 && n <= 6000 ? n : null;
}

function parseWeightKg(value) {
    const s = text(value);
    if (!s) return null;
    const m = /\d+(?:[.,]\d+)?/.exec(s);
    if (!m) return null;
    const n = Math.round(Number(m[0].replace(',', '.')) * 10) / 10;
    return n >= 30 && n <= 200 ? n : null;
}

function parseBp(value) {
    const m = /^\s*(\d{2,3})\s*\/\s*(\d{2,3})/.exec(String(value === null || value === undefined ? '' : value));
    return m ? `${m[1]}/${m[2]}` : null;
}

function presentationText(value) {
    const s = text(value);
    if (!s) return null;
    return PRESENTATION_LABEL[s.toLowerCase()] || s;
}

const FLUID_LABEL = { adequate: 'Cukup', low: 'Kurang' };
const COUNT_LABEL = { single: 'Tunggal', multiple: 'Kembar', not_visible: null };

function countText(value) {
    const s = text(value);
    if (!s) return null;
    return Object.prototype.hasOwnProperty.call(COUNT_LABEL, s) ? COUNT_LABEL[s] : s;
}

function screeningFilled(recordData) {
    if (!recordData || typeof recordData !== 'object' || recordData.current_trimester !== 'screening') return false;
    const sc = recordData.screening;
    if (!sc || typeof sc !== 'object') return false;
    const twins = sc.fetuses && typeof sc.fetuses === 'object' ? [sc.fetuses.a, sc.fetuses.b] : [];
    return [sc, ...twins].some((part) => part && Object.keys(part).some((k) => {
        if (k === 'fetus_count' || k === 'embryo_count') return false;
        const v = part[k];
        if (typeof v === 'string') return v.trim() !== '';
        if (v === true) return true;
        if (Array.isArray(v)) return v.length > 0;
        return false;
    }));
}

function pickUsg(recordData, visitDateYmd) {
    if (!recordData || typeof recordData !== 'object') return null;
    const key = recordData.current_trimester;
    if (key && TRIMESTER_OBJECT[key]) {
        const t = recordData[TRIMESTER_OBJECT[key]];
        if (!t || typeof t !== 'object') return null;
        const out = {
            date: text(t.date) || visitDateYmd || null,
            trimester_key: key,
            heart_rate: text(t.heart_rate),
            count: countText(t.embryo_count) || countText(t.fetus_count),
            crl: text(t.crl) || text(t.crl_cm),
            efw_g: parseEfwGrams(t.efw),
            efw_text: text(t.efw),
            presentation: presentationText(t.presentation),
            afi: text(t.afi) || FLUID_LABEL[t.amniotic_fluid] || null
        };
        const hasValue = ['heart_rate', 'crl', 'efw_g', 'efw_text', 'presentation', 'afi'].some((k) => out[k] !== null);
        return hasValue ? out : null;
    }
    const flat = {
        efw_text: text(recordData.berat_janin),
        presentation: presentationText(recordData.presentasi),
        afi: text(recordData.ketuban),
        hasil: text(recordData.hasil_usg)
    };
    if (!flat.efw_text && !flat.presentation && !flat.afi && !flat.hasil) return null;
    return {
        date: visitDateYmd || null,
        trimester_key: 'flat',
        heart_rate: null,
        count: null,
        crl: null,
        efw_g: parseEfwGrams(flat.efw_text),
        efw_text: flat.efw_text,
        presentation: flat.presentation,
        afi: flat.afi
    };
}

function hhmm(value) {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(value || ''));
    return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
}

function pickNextBooking(sundayRows, hospitalRows, todayYmd) {
    const candidates = [];
    (sundayRows || []).forEach((row) => {
        if (!row || !row.date || row.date < todayYmd || !SUNDAY_ACTIVE.includes(row.status)) return;
        const walkIn = Boolean(row.is_walk_in);
        candidates.push({
            rank: 0,
            value: {
                date: row.date,
                time_label: walkIn ? WALK_IN_LABEL : (row.session_label || null),
                location_label: KLINIK_LABEL,
                is_walk_in: walkIn
            }
        });
    });
    (hospitalRows || []).forEach((row) => {
        if (!row || !row.date || row.date < todayYmd || HOSPITAL_INACTIVE.includes(row.status)) return;
        const cfg = VISIT_LOCATION_CONFIG[row.hospital_location];
        candidates.push({
            rank: 1,
            value: {
                date: row.date,
                time_label: hhmm(row.appointment_time),
                location_label: cfg ? cfg.shortName : String(row.hospital_location || ''),
                is_walk_in: false
            }
        });
    });
    if (!candidates.length) return null;
    candidates.sort((a, b) => (a.value.date < b.value.date ? -1 : a.value.date > b.value.date ? 1 : a.rank - b.rank));
    return candidates[0].value;
}

module.exports = {
    trimesterOf, hphtOf, daysBetween, gaLabel,
    parseEfwGrams, screeningFilled, parseWeightKg, parseBp, pickUsg, pickNextBooking
};
