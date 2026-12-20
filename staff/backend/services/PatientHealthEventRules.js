'use strict';

const C = require('../constants/healthEvents');
const { validYmd } = require('./PatientGynCardsRules');

const MIN_DATE = '1950-01-01';
const NOTE_MAX = 500;
const PLACE_MAX = 120;
const BAD_CHOICE = 'Pilihan tidak valid.';

const fail = (error) => ({ ok: false, error });

function dayNumber(ymd) {
    const [y, m, d] = ymd.split('-').map(Number);
    return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

function effectiveDay(event) {
    const text = String(event.event_date || '');
    if (event.date_precision === 'month') return `${text.slice(0, 7)}-15`;
    return text.slice(0, 10);
}

function resolveDate(input, source, today) {
    if (input.event_month !== undefined && input.event_month !== null && input.event_month !== '') {
        if (source !== 'patient') return { error: BAD_CHOICE };
        const m = /^(\d{4})-(\d{2})$/.exec(String(input.event_month));
        if (!m || !validYmd(`${m[1]}-${m[2]}-01`)) return { error: 'Tanggal tidak valid.' };
        const first = `${m[1]}-${m[2]}-01`;
        if (first < MIN_DATE) return { error: 'Tanggal tidak valid.' };
        if (first > `${today.slice(0, 7)}-01`) return { error: 'Tanggal tidak boleh di masa depan.' };
        return { date: first, precision: 'month' };
    }
    if (!input.event_date) return { error: 'Tanggal belum diisi.' };
    const date = validYmd(String(input.event_date));
    if (!date) return { error: 'Tanggal tidak valid.' };
    if (date < MIN_DATE) return { error: 'Tanggal tidak valid.' };
    if (date > today) return { error: 'Tanggal tidak boleh di masa depan.' };
    return { date, precision: 'day' };
}

function cleanNote(value) {
    if (typeof value !== 'string') return undefined;
    const text = value.trim().slice(0, NOTE_MAX);
    return text || undefined;
}

function validateDetail(kind, raw, source) {
    const d = raw && typeof raw === 'object' ? raw : {};
    if (kind === 'skrining_serviks') {
        const methods = source === 'staff' ? ['pap', 'iva', 'hpv_dna', 'kolposkopi'] : ['pap', 'iva', 'hpv_dna'];
        const results = source === 'staff' ? ['normal', 'tidak_normal', 'belum_keluar'] : ['normal', 'tidak_normal', 'tidak_tahu'];
        if (!methods.includes(d.method) || !results.includes(d.result)) return null;
        const detail = { method: d.method, result: d.result };
        const note = source === 'staff' ? cleanNote(d.note) : undefined;
        if (note) detail.note = note;
        return detail;
    }
    if (kind === 'kb_pasang') {
        if (!Object.prototype.hasOwnProperty.call(C.DEVICE_LABELS, d.device)) return null;
        let life = C.DEVICE_LIFE_YEARS[d.device];
        if (d.device === 'iud_hormonal_lain') {
            life = Number(d.life_years);
            if (!Number.isInteger(life) || life < 1 || life > 10) return null;
        }
        return { device: d.device, life_years: life };
    }
    if (kind === 'kb_kontrol') return {};
    if (kind === 'kb_lepas') {
        if (d.replaced !== undefined && typeof d.replaced !== 'boolean') return null;
        return { replaced: d.replaced === true };
    }
    if (kind === 'hpv_dosis') {
        const dose = Number(d.dose_no);
        const planned = Number(d.planned_doses);
        if (![1, 2, 3].includes(dose) || ![2, 3].includes(planned) || dose > planned) return null;
        return { dose_no: dose, planned_doses: planned };
    }
    return null;
}

function validateEvent(input, { source, today } = {}) {
    const body = input && typeof input === 'object' ? input : {};
    if (!C.KINDS.includes(body.kind)) return fail('Jenis catatan tidak dikenal.');
    const now = validYmd(today);
    if (!now) return fail('Tanggal tidak valid.');
    const when = resolveDate(body, source, now);
    if (when.error) return fail(when.error);
    const detail = validateDetail(body.kind, body.detail, source);
    if (!detail) return fail(BAD_CHOICE);
    let place = null;
    if (source === 'patient' && typeof body.place === 'string') {
        place = body.place.trim().slice(0, PLACE_MAX) || null;
    }
    return { ok: true, value: { kind: body.kind, event_date: when.date, date_precision: when.precision, detail, place } };
}

function countedEvents(events, kind) {
    const live = (Array.isArray(events) ? events : []).filter((e) => e && e.kind === kind && !e.voided_at);
    // HPV doses merge only with a staff row of the same dose number.
    const sameEvent = (a, b) => kind !== 'hpv_dosis'
        || Number((a.detail || {}).dose_no) === Number((b.detail || {}).dose_no);
    const staff = live.filter((e) => e.source === 'staff');
    const kept = live.filter((e) => {
        if (e.source === 'staff') return true;
        const day = dayNumber(effectiveDay(e));
        return !staff.some((s) => sameEvent(s, e) && Math.abs(dayNumber(effectiveDay(s)) - day) <= C.SAME_EVENT_DAYS);
    });
    return kept.sort((a, b) => {
        const da = effectiveDay(a);
        const db = effectiveDay(b);
        if (da !== db) return da < db ? 1 : -1;
        return Number(b.id) - Number(a.id);
    });
}

function defaultPlannedDoses(ageAtDose1) {
    return typeof ageAtDose1 === 'number' && Number.isFinite(ageAtDose1) && ageAtDose1 <= 14 ? 2 : 3;
}

function billSuggestion(itemName) {
    const name = String(itemName || '').toLowerCase().replace(/\s+/g, ' ');
    const device = (text) => {
        if (/\biud\b/.test(text)) return 'iud';
        if (/\bimplan(t)?\b/.test(text)) return 'implan';
        return null;
    };
    const family = device(name);
    if (/\blepas pasang\b/.test(name) && family) {
        return { kind: 'kb_lepas', detail: { replaced: true }, also: { kind: 'kb_pasang', detail: { device_family: family } } };
    }
    if (/\blepas\b/.test(name) && family) return { kind: 'kb_lepas', detail: { replaced: false } };
    if (/\bpasang\b/.test(name) && family) return { kind: 'kb_pasang', detail: { device_family: family } };
    if (/pap\s?smear/.test(name)) return { kind: 'skrining_serviks', detail: { method: 'pap' } };
    if (/\biva\b/.test(name)) return { kind: 'skrining_serviks', detail: { method: 'iva' } };
    if (/\bvaksin hpv\b/.test(name)) return { kind: 'hpv_dosis', detail: {} };
    return null;
}

// ---- Cards and due items (pure) ----

function pad(n) {
    return String(n).padStart(2, '0');
}

// mysql2 can return Date objects for DATE columns: read local components, never toISOString.
function dateText(value) {
    if (value instanceof Date) return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
    return String(value || '').slice(0, 10);
}

function normalized(events) {
    return (Array.isArray(events) ? events : []).filter(Boolean).map((e) => ({ ...e, event_date: dateText(e.event_date) }));
}

function addMonths(ymd, months) {
    const [y, m, d] = ymd.split('-').map(Number);
    const total = (y * 12 + (m - 1)) + months;
    const ny = Math.floor(total / 12);
    const nm = total % 12;
    const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
    return `${ny}-${pad(nm + 1)}-${pad(Math.min(d, last))}`;
}

function dueState(date, today) {
    return { date, state: date < today ? 'overdue' : 'upcoming' };
}

function eventView(e) {
    const detail = e.detail && typeof e.detail === 'object' ? e.detail : {};
    const view = {
        id: e.id,
        kind: e.kind,
        date: e.event_date,
        date_precision: e.date_precision || 'day',
        source: e.source,
        place: e.place || null,
        mr_id: e.mr_id || null
    };
    if (detail.method) {
        view.method = detail.method;
        view.method_label = C.METHOD_LABELS[detail.method] || null;
    }
    if (detail.result) {
        view.result = detail.result;
        view.result_label = C.RESULT_LABELS[detail.result] || null;
    }
    if (detail.device) {
        view.device = detail.device;
        view.device_label = C.DEVICE_LABELS[detail.device] || null;
    }
    if (detail.life_years) view.life_years = detail.life_years;
    if (detail.dose_no) view.dose_no = detail.dose_no;
    if (detail.planned_doses) view.planned_doses = detail.planned_doses;
    return view;
}

const cmpDay = (a, b) => {
    const x = effectiveDay(a);
    const y = effectiveDay(b);
    return x === y ? 0 : (x < y ? -1 : 1);
};

function inAgeRange(age, min, max) {
    return typeof age === 'number' && Number.isFinite(age) && age >= min && age <= max;
}

function screeningCard(events, { age, today, approved } = {}) {
    const list = countedEvents(normalized(events), 'skrining_serviks');
    if (!list.length) {
        return inAgeRange(age, 30, 65) ? { latest: null, next: null, advice: null, empty: true } : null;
    }
    const top = list[0];
    const detail = top.detail || {};
    let advice = null;
    if (detail.method === 'kolposkopi' || detail.result === 'tidak_normal') advice = 'Ikuti anjuran dokter';
    else if (detail.result === 'belum_keluar') advice = 'Hasil belum keluar';
    else if (detail.result === 'tidak_tahu') advice = 'Tanyakan hasilnya ke dokter';
    let next = null;
    const years = C.SCREENING_YEARS[detail.method];
    if (approved && !advice && detail.result === 'normal' && years) {
        next = dueState(addMonths(effectiveDay(top), years * 12), today);
    }
    return { latest: eventView(top), next, advice, empty: false };
}

function kbCard(events, { metodeKb, today, approved } = {}) {
    const all = normalized(events);
    const pasangs = countedEvents(all, 'kb_pasang');
    const lepas = countedEvents(all, 'kb_lepas');
    const kontrol = countedEvents(all, 'kb_kontrol');
    let device = pasangs[0] || null;
    let removed = null;
    if (device) {
        const from = effectiveDay(device);
        // A removal ends the device only when it is on a later day: same day never ends it.
        removed = lepas.find((e) => (e.detail || {}).replaced !== true && effectiveDay(e) > from) || null;
    } else {
        removed = lepas.find((e) => (e.detail || {}).replaced !== true) || null;
    }
    const endedDevice = removed && device ? device : null;
    if (removed) device = null;
    const metodeFamily = /^iud$/i.test(String(metodeKb || '').trim()) ? 'iud'
        : /^implan(t)?$/i.test(String(metodeKb || '').trim()) ? 'implan' : null;
    const familyOf = (e) => {
        const kind = e && (e.detail || {}).device;
        if (/^iud/.test(kind || '')) return 'iud';
        if (/^implan/.test(kind || '')) return 'implan';
        return null;
    };
    const missingDate = !device && !removed && Boolean(metodeFamily);
    // The pill has no dated record: the card only offers the daily alarm (user decision 20 Dec 2026).
    const pillAlarm = !device && !removed && !missingDate && /^pil$/i.test(String(metodeKb || '').trim());
    if (pillAlarm) {
        return { device: null, removed: null, family: 'pil', check: null, life: null, missing_date: false, pill_alarm: true };
    }
    if (!device && !removed && !missingDate) return null;
    const family = familyOf(device) || familyOf(endedDevice) || metodeFamily;
    const removedView = removed ? eventView(removed) : null;
    if (removedView && endedDevice) {
        const ended = eventView(endedDevice);
        removedView.device = ended.device;
        removedView.device_label = ended.device_label;
    }

    let check = null;
    let life = null;
    if (device && approved) {
        const from = effectiveDay(device);
        const kind = (device.detail || {}).device;
        // Only "IUD hormonal (lainnya)" carries its own life; the others follow the constant, also rows saved earlier.
        const years = C.DEVICE_LIFE_YEARS[kind] || Number((device.detail || {}).life_years);
        if (years) life = dueState(addMonths(from, years * 12), today);
        if (/^iud/.test(kind || '')) {
            const lastCheck = kontrol.map(effectiveDay).filter((d) => d >= from)[0];
            check = dueState(addMonths(lastCheck || from, C.IUD_CHECK_MONTHS), today);
        }
    }
    return {
        device: device ? eventView(device) : null,
        removed: removedView,
        family,
        check,
        life,
        missing_date: missingDate,
        pill_alarm: false
    };
}

function hpvCard(events, { age, today, approved } = {}) {
    const list = countedEvents(normalized(events), 'hpv_dosis');
    if (!list.length) return inAgeRange(age, 9, 26) ? { doses: [], planned: null, next: null, complete: false, empty: true } : null;
    const byDose = (e) => Number((e.detail || {}).dose_no) || 0;
    const newest = list.slice().sort((a, b) => byDose(b) - byDose(a) || cmpDay(b, a) || Number(b.id) - Number(a.id))[0];
    const planned = Number((newest.detail || {}).planned_doses) || null;
    const lastNo = byDose(newest);
    const complete = Boolean(planned) && lastNo >= planned;
    const doses = list.slice().sort((a, b) => cmpDay(a, b) || Number(a.id) - Number(b.id)).map(eventView);
    let next = null;
    const first = list.find((e) => byDose(e) === 1);
    if (approved && planned && !complete && first) {
        const offset = (C.HPV_DOSE_MONTHS[planned] || [])[lastNo];
        if (offset !== undefined) next = { dose_no: lastNo + 1, ...dueState(addMonths(effectiveDay(first), offset), today) };
    }
    return { doses, planned, next, complete, empty: false };
}

function dueItems({ screening, kb, hpv } = {}) {
    const items = [];
    const due = (d) => d && (d.state === 'upcoming' || d.state === 'overdue') && d.date;
    if (screening && due(screening.next)) {
        items.push({ key: 'skrining', due_date: screening.next.date, text: 'Jadwal skrining leher rahim Anda sudah dekat.' });
    }
    if (kb && kb.device) {
        const name = /^implan/.test(kb.device.device || '') ? 'Implan' : 'IUD';
        if (due(kb.check)) items.push({ key: 'kb_kontrol', due_date: kb.check.date, text: 'Jadwal kontrol USG IUD Anda sudah dekat.' });
        if (due(kb.life)) items.push({ key: 'kb_masa_pakai', due_date: kb.life.date, text: `${name} Anda mendekati batas masa pakai.` });
    }
    if (hpv && due(hpv.next)) {
        items.push({ key: `hpv_dosis_${hpv.next.dose_no}`, due_date: hpv.next.date, text: 'Dosis vaksin HPV berikutnya sudah dekat.' });
    }
    return items;
}

module.exports = {
    validateEvent,
    effectiveDay,
    countedEvents,
    defaultPlannedDoses,
    billSuggestion,
    screeningCard,
    kbCard,
    hpvCard,
    dueItems
};
