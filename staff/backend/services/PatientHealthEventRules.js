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
    const staffDays = live.filter((e) => e.source === 'staff').map((e) => dayNumber(effectiveDay(e)));
    const kept = live.filter((e) => {
        if (e.source === 'staff') return true;
        const day = dayNumber(effectiveDay(e));
        return !staffDays.some((s) => Math.abs(s - day) <= C.SAME_EVENT_DAYS);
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

module.exports = { validateEvent, effectiveDay, countedEvents, defaultPlannedDoses, billSuggestion };
