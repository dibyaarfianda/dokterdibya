/**
 * Card "Skrining, KB & Vaksin HPV" (Private Clinic anamnesa: gyn_repro, gyn_special, obstetri).
 * Data comes from /api/health-events. The card saves on its own; it never joins the anamnesa
 * "Simpan" and never changes record_data (no input of this card lives in the anamnesa form).
 *
 * The label objects below must equal staff/backend/constants/healthEvents.js
 * (checked by ResumeMatchesForms.test.js and HealthEventsCard.test.js).
 */

const CARD_ID = 'health-events-card';
const API = '/api/health-events';
const LOAD_ERROR = 'Skrining, KB & vaksin HPV belum dapat dimuat';

export const METHOD_LABELS = { pap: 'Pap smear', iva: 'IVA', hpv_dna: 'Tes HPV DNA', kolposkopi: 'Kolposkopi' };
export const RESULT_LABELS = {
    normal: 'Normal',
    tidak_normal: 'Tidak normal',
    belum_keluar: 'Hasil belum keluar',
    tidak_tahu: 'Tidak tahu'
};
export const DEVICE_LABELS = {
    iud_tembaga: 'IUD tembaga',
    iud_hormonal_52: 'IUD hormonal 52 mg',
    iud_hormonal_lain: 'IUD hormonal (lainnya)',
    implan_1: 'Implan 1 batang',
    implan_2: 'Implan 2 batang'
};
export const DEVICE_LIFE_YEARS = { iud_tembaga: 10, iud_hormonal_52: 8, implan_1: 3, implan_2: 3 };
export const LIST_TITLES = { skrining: 'Skrining leher rahim', kb: 'KB (IUD/implan)', hpv: 'Vaksin HPV' };
export const KIND_LABELS = {
    skrining_serviks: 'Skrining leher rahim',
    kb_pasang: 'Pasang',
    kb_kontrol: 'Kontrol',
    kb_lepas: 'Lepas',
    hpv_dosis: 'Vaksin HPV'
};
const LIST_KINDS = {
    skrining: ['skrining_serviks'],
    kb: ['kb_pasang', 'kb_kontrol', 'kb_lepas'],
    hpv: ['hpv_dosis']
};
// Staff may not record "Tidak tahu" (patient-only answer).
const STAFF_RESULTS = ['normal', 'tidak_normal', 'belum_keluar'];
const KB_ACTIONS = { pasang: 'Pasang', kontrol: 'Kontrol', lepas: 'Lepas', lepas_pasang: 'Lepas Pasang' };
const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

const STYLE = `
.health-events-card .he-title { font-size: 14px !important; font-weight: 600 !important; }
.health-events-card .he-list-title { font-size: 13px !important; font-weight: 600 !important; margin: 8px 0 4px !important; }
.health-events-card .he-row, .health-events-card .he-empty, .health-events-card .he-suggest { font-size: 13px !important; line-height: 1.5 !important; }
.health-events-card .he-meta { font-size: 11px !important; color: #6c757d !important; }
.health-events-card .badge { font-size: 10px !important; }
.health-events-card .btn { font-size: 12px !important; }
.health-events-card .he-row { padding: 4px 0 !important; border-bottom: 1px solid #eef0f2 !important; }
.health-events-card .he-suggest { padding: 4px 6px !important; margin-bottom: 4px !important; background: #fff8e6 !important; border-radius: 4px !important; }
`;

export function esc(value) {
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function pad(n) { return String(n).padStart(2, '0'); }

function ymdOf(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function todayLocal() {
    return ymdOf(new Date());
}

/** A date-only string stays as it is; a timestamp is read in local (WIB) time, never toISOString. */
export function localDay(value) {
    if (!value) return null;
    const text = String(value);
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    const d = new Date(text);
    return isNaN(d.getTime()) ? null : ymdOf(d);
}

export function formatDate(ymd, precision) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
    if (!m || !MONTHS[Number(m[2]) - 1]) return '';
    const month = MONTHS[Number(m[2]) - 1];
    return precision === 'month' ? `${month} ${m[1]}` : `${Number(m[3])} ${month} ${m[1]}`;
}

/** Same rule as PatientHealthEventRules.defaultPlannedDoses (age at dose 1: 14 or younger = 2 doses). */
export function defaultPlannedDoses(ageAtDose1) {
    return typeof ageAtDose1 === 'number' && Number.isFinite(ageAtDose1) && ageAtDose1 <= 14 ? 2 : 3;
}

function listOf(kind) {
    return Object.keys(LIST_KINDS).find(list => LIST_KINDS[list].includes(kind)) || null;
}

export function sourceText(event) {
    if (event.source === 'patient') return event.place ? `Menurut pasien, ${event.place}` : 'Menurut pasien';
    return event.mr_id ? `Klinik, ${event.mr_id}` : 'Klinik';
}

export function whatText(event) {
    const d = event.detail && typeof event.detail === 'object' ? event.detail : {};
    if (event.kind === 'skrining_serviks') {
        const method = METHOD_LABELS[d.method] || 'Skrining';
        const result = RESULT_LABELS[d.result];
        return result ? `${method}: ${result}` : method;
    }
    if (event.kind === 'kb_pasang') {
        const device = DEVICE_LABELS[d.device] || 'IUD/implan';
        return Number(d.life_years) > 0 ? `Pasang ${device} (masa pakai ${d.life_years} tahun)` : `Pasang ${device}`;
    }
    if (event.kind === 'kb_kontrol') return 'Kontrol IUD/implan';
    if (event.kind === 'kb_lepas') return d.replaced ? 'Lepas pasang IUD/implan' : 'Lepas IUD/implan';
    if (event.kind === 'hpv_dosis') {
        return d.dose_no ? `Dosis ${d.dose_no}${d.planned_doses ? ` dari ${d.planned_doses}` : ''}` : 'Dosis';
    }
    return '';
}

function newestFirst(list) {
    return list.slice().sort((a, b) => {
        const x = String(a.event_date || '');
        const y = String(b.event_date || '');
        if (x !== y) return x < y ? 1 : -1;
        return Number(b.id) - Number(a.id);
    });
}

function renderRow(event, { canEdit, canConfirm }) {
    const d = event.detail && typeof event.detail === 'object' ? event.detail : {};
    const id = esc(event.id);
    const buttons = [];
    if (event.source === 'patient') {
        if (canConfirm) buttons.push(`<button type="button" class="btn btn-xs btn-outline-success ml-1" data-he-action="confirm" data-he-id="${id}">Konfirmasi</button>`);
    } else {
        if (canEdit) buttons.push(`<button type="button" class="btn btn-xs btn-outline-primary ml-1" data-he-action="edit" data-he-id="${id}">Ubah</button>`);
        if (canConfirm) buttons.push(`<button type="button" class="btn btn-xs btn-outline-danger ml-1" data-he-action="void" data-he-id="${id}">Hapus</button>`);
    }
    const badge = event.source === 'patient' ? ' <span class="badge badge-secondary">Menurut pasien</span>' : '';
    const note = event.source === 'staff' && typeof d.note === 'string' && d.note
        ? `<div class="he-meta">Catatan staf: ${esc(d.note)}</div>` : '';
    return `<div class="he-row d-flex justify-content-between align-items-start">
        <div><strong>${esc(formatDate(event.event_date, event.date_precision))}</strong> · ${esc(whatText(event))}${badge}
            <div class="he-meta">${esc(sourceText(event))}</div>${note}</div>
        <div class="text-nowrap">${buttons.join('')}</div>
    </div>`;
}

/** Pure: the three lists. data = { events }. */
export function renderLists(data, { canEdit = false, canConfirm = false } = {}) {
    const events = Array.isArray(data && data.events) ? data.events.filter(e => e && !e.voided_at) : [];
    return Object.keys(LIST_KINDS).map(list => {
        const rows = newestFirst(events.filter(e => LIST_KINDS[list].includes(e.kind)));
        const add = canEdit
            ? `<button type="button" class="btn btn-xs btn-outline-primary" data-he-action="add" data-he-list="${list}">+ Tambah</button>`
            : '';
        const body = rows.length
            ? rows.map(e => renderRow(e, { canEdit, canConfirm })).join('')
            : '<div class="he-empty text-muted">Belum ada catatan.</div>';
        return `<div class="he-list" data-he-list-block="${list}">
            <div class="d-flex justify-content-between align-items-center"><div class="he-list-title">${esc(LIST_TITLES[list])}</div>${add}</div>
            ${body}
        </div>`;
    }).join('');
}

/** Pure: bill suggestions ("Dari tagihan DRDxxxx <date>: <item name>"). */
export function renderSuggestions(list) {
    const items = Array.isArray(list) ? list : [];
    if (!items.length) return '';
    return `<div class="he-suggestions mb-2">${items.map((s, index) => {
        const where = s.mr_id ? `Dari tagihan ${s.mr_id} ${formatDate(s.date)}` : `Dari tagihan ${formatDate(s.date)}`;
        return `<div class="he-suggest d-flex justify-content-between align-items-center">
            <div>${esc(where)}: ${esc(s.item_name)}</div>
            <div class="text-nowrap">
                <button type="button" class="btn btn-xs btn-outline-primary ml-1" data-he-action="catat" data-he-index="${index}">Catat</button>
                <button type="button" class="btn btn-xs btn-outline-secondary ml-1" data-he-action="abaikan" data-he-index="${index}">Abaikan</button>
            </div>
        </div>`;
    }).join('')}</div>`;
}

// ── Form ──

function optionList(map, keys, selected, placeholder) {
    const head = placeholder ? `<option value="">${esc(placeholder)}</option>` : '';
    return head + keys.map(k => `<option value="${esc(k)}" ${selected === k ? 'selected' : ''}>${esc(map[k])}</option>`).join('');
}

/**
 * Pure: the form HTML. o = { list, actions (kb only), values, today, family ('iud'|'implan'|null) }.
 * values: { action, event_date, method, result, note, device, life_years, dose_no, planned_doses }.
 */
export function formHtml(o) {
    const v = o.values || {};
    const today = o.today || todayLocal();
    const parts = [`<div class="text-left" id="he-form" data-he-list="${esc(o.list)}">`,
        `<div class="form-group"><label>Tanggal</label><input type="date" id="he-date" class="form-control" max="${esc(today)}" value="${esc(v.event_date || '')}">${v.date_hint ? `<small class="text-muted d-block mt-1" id="he-date-hint">${esc(v.date_hint)} (isi tanggal pastinya)</small>` : ''}</div>`];
    if (o.list === 'skrining') {
        parts.push(`<div class="form-group"><label>Metode</label><select id="he-method" class="form-control">${optionList(METHOD_LABELS, Object.keys(METHOD_LABELS), v.method, 'Pilih metode')}</select></div>`);
        parts.push(`<div class="form-group"><label>Hasil</label><select id="he-result" class="form-control">${optionList(RESULT_LABELS, STAFF_RESULTS, v.result, 'Pilih hasil')}</select></div>`);
        parts.push(`<div class="form-group"><label>Catatan staf (tidak terlihat oleh pasien)</label><textarea id="he-note" class="form-control" rows="2" maxlength="500">${esc(v.note || '')}</textarea></div>`);
    } else if (o.list === 'kb') {
        const actions = o.actions || Object.keys(KB_ACTIONS);
        const devices = Object.keys(DEVICE_LABELS).filter(k => !o.family || k.startsWith(o.family));
        parts.push(`<div class="form-group"><label>Tindakan</label><select id="he-action" class="form-control">${optionList(KB_ACTIONS, actions, v.action || actions[0])}</select></div>`);
        parts.push(`<div class="form-group" id="he-device-block"><label>Jenis alat</label><select id="he-device" class="form-control">${optionList(DEVICE_LABELS, devices, v.device, 'Pilih alat')}</select>
            <input type="number" id="he-life" class="form-control mt-1" min="1" max="10" step="1" placeholder="Masa pakai (tahun, 1-10)" value="${esc(v.life_years || '')}"></div>`);
    } else if (o.list === 'hpv') {
        const doses = { 1: 'Dosis 1', 2: 'Dosis 2', 3: 'Dosis 3' };
        const planned = { 2: '2 dosis', 3: '3 dosis' };
        parts.push(`<div class="form-group"><label>Dosis ke</label><select id="he-dose" class="form-control">${optionList(doses, ['1', '2', '3'], v.dose_no ? String(v.dose_no) : '', 'Pilih dosis')}</select></div>`);
        parts.push(`<div class="form-group"><label>Jumlah dosis direncanakan</label><select id="he-planned" class="form-control">${optionList(planned, ['2', '3'], String(v.planned_doses || 3))}</select></div>`);
    }
    parts.push('</div>');
    return parts.join('');
}

/**
 * Pure: turn form values into API bodies. Returns { error } or { bodies: [{ kind, event_date, detail }] }.
 * "Lepas Pasang" gives two bodies (kb_lepas replaced + kb_pasang) on the same date.
 */
export function readValues(list, v, today) {
    const date = String(v.event_date || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'Tanggal belum diisi.' };
    if (date > (today || todayLocal())) return { error: 'Tanggal tidak boleh di masa depan.' };
    if (list === 'skrining') {
        if (!METHOD_LABELS[v.method]) return { error: 'Pilih metode skrining.' };
        if (!STAFF_RESULTS.includes(v.result)) return { error: 'Pilih hasil skrining.' };
        const detail = { method: v.method, result: v.result };
        const note = typeof v.note === 'string' ? v.note.trim() : '';
        if (note) detail.note = note;
        return { bodies: [{ kind: 'skrining_serviks', event_date: date, detail }] };
    }
    if (list === 'kb') {
        const pasang = () => {
            if (!DEVICE_LABELS[v.device]) return { error: 'Pilih jenis alat.' };
            let life = DEVICE_LIFE_YEARS[v.device];
            if (v.device === 'iud_hormonal_lain') {
                life = Number(v.life_years);
                if (!Number.isInteger(life) || life < 1 || life > 10) return { error: 'Masa pakai harus 1-10 tahun.' };
            }
            return { body: { kind: 'kb_pasang', event_date: date, detail: { device: v.device, life_years: life } } };
        };
        if (v.action === 'kontrol') return { bodies: [{ kind: 'kb_kontrol', event_date: date, detail: {} }] };
        if (v.action === 'lepas') return { bodies: [{ kind: 'kb_lepas', event_date: date, detail: { replaced: false } }] };
        if (v.action === 'pasang' || v.action === 'lepas_pasang') {
            const p = pasang();
            if (p.error) return p;
            if (v.action === 'pasang') return { bodies: [p.body] };
            return { bodies: [{ kind: 'kb_lepas', event_date: date, detail: { replaced: true } }, p.body] };
        }
        return { error: 'Pilih tindakan KB.' };
    }
    if (list === 'hpv') {
        const dose = Number(v.dose_no);
        const planned = Number(v.planned_doses);
        if (![1, 2, 3].includes(dose)) return { error: 'Pilih dosis ke berapa.' };
        if (![2, 3].includes(planned)) return { error: 'Pilih jumlah dosis direncanakan.' };
        if (dose > planned) return { error: 'Dosis ke tidak boleh lebih dari jumlah dosis direncanakan.' };
        return { bodies: [{ kind: 'hpv_dosis', event_date: date, detail: { dose_no: dose, planned_doses: planned } }] };
    }
    return { error: 'Jenis catatan tidak dikenal.' };
}

/** Form values from an existing event (edit / confirm). A patient "Tidak tahu" result is left for staff to pick. */
export function valuesFromEvent(event) {
    const d = event.detail && typeof event.detail === 'object' ? event.detail : {};
    const v = { event_date: String(event.event_date || '').slice(0, 10) };
    // A month-only patient date is never turned into an exact day: staff enter the real day.
    if (event.date_precision === 'month') {
        v.date_hint = `Menurut pasien: ${formatDate(event.event_date, 'month')}`;
        v.event_date = '';
    }
    if (event.kind === 'skrining_serviks') {
        v.method = METHOD_LABELS[d.method] ? d.method : '';
        v.result = STAFF_RESULTS.includes(d.result) ? d.result : '';
        v.note = d.note || '';
    } else if (event.kind === 'kb_pasang') {
        v.action = 'pasang';
        v.device = d.device || '';
        v.life_years = d.life_years || '';
    } else if (event.kind === 'kb_kontrol') {
        v.action = 'kontrol';
    } else if (event.kind === 'kb_lepas') {
        v.action = 'lepas';
    } else if (event.kind === 'hpv_dosis') {
        v.dose_no = d.dose_no || '';
        v.planned_doses = d.planned_doses || 3;
    }
    return v;
}

/** Editing or confirming a "Lepas" row keeps whether it was a "Lepas Pasang" (the form shows only Lepas). */
export function keepReplaced(row, body) {
    if (row && row.kind === 'kb_lepas' && body && body.kind === 'kb_lepas') {
        body.detail = Object.assign({}, body.detail, { replaced: (row.detail || {}).replaced === true });
    }
    return body;
}

/** Form options from a bill suggestion ("Catat"): kind and date prefilled; method/dose left when unknown. */
export function optionsFromSuggestion(s, { defaultDate, plannedDoses } = {}) {
    const sug = (s && s.suggestion) || {};
    const detail = sug.detail || {};
    const date = s && s.date ? s.date : defaultDate;
    const list = listOf(sug.kind);
    if (!list) return null;
    const values = { event_date: date };
    let family = null;
    if (list === 'skrining') values.method = detail.method || '';
    if (list === 'hpv') values.planned_doses = plannedDoses || 3;
    if (sug.kind === 'kb_lepas') values.action = sug.also ? 'lepas_pasang' : 'lepas';
    if (sug.kind === 'kb_pasang') values.action = 'pasang';
    if (sug.also && sug.also.detail) family = sug.also.detail.device_family || null;
    if (sug.kind === 'kb_pasang') family = detail.device_family || null;
    return { list, values, family };
}

// ── Page wiring ──

function toast(type, message) {
    if (typeof window.showToast === 'function') window.showToast(type, message);
}

function authHeaders() {
    const token = typeof window.getAuthToken === 'function' ? window.getAuthToken() : null;
    return { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
}

async function api(method, url, body) {
    const sep = url.includes('?') ? '&' : '?';
    const response = await fetch(`${url}${sep}_t=${Date.now()}`, {
        method,
        headers: authHeaders(),
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    let json = null;
    try { json = await response.json(); } catch (e) { json = null; }
    if (!response.ok || !json || json.success === false) {
        const error = new Error((json && json.message) || 'Permintaan gagal');
        error.status = response.status;
        throw error;
    }
    return json;
}

function canEditNow() {
    return !(typeof window.hasAccountPermission === 'function' && window.hasAccountPermission('anamnesa.edit') === false);
}

// Konfirmasi and Hapus are dokter/bidan only (the server enforces it with assertCanClose).
// When the role helper or the user is not known yet, show the button and let the server answer.
function canConfirmNow() {
    const user = typeof window.currentStaffUser !== 'undefined' ? window.currentStaffUser : null;
    if (typeof window.isPregnancyCloserUser !== 'function' || !user) return true;
    return !!window.isPregnancyCloserUser(user);
}

function ensureStyle() {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
    if (document.getElementById('health-events-card-style')) return;
    const style = document.createElement('style');
    style.id = 'health-events-card-style';
    style.textContent = STYLE;
    if (document.head) document.head.appendChild(style);
}

function readForm(popup) {
    const val = id => {
        const el = popup.querySelector(`#${id}`);
        return el ? el.value : '';
    };
    return {
        event_date: val('he-date'),
        method: val('he-method'),
        result: val('he-result'),
        note: val('he-note'),
        action: val('he-action'),
        device: val('he-device'),
        life_years: val('he-life'),
        dose_no: val('he-dose'),
        planned_doses: val('he-planned')
    };
}

function wireForm(popup) {
    const action = popup.querySelector('#he-action');
    const device = popup.querySelector('#he-device');
    const block = popup.querySelector('#he-device-block');
    const life = popup.querySelector('#he-life');
    const sync = () => {
        const needsDevice = !action || action.value === 'pasang' || action.value === 'lepas_pasang';
        if (block) block.style.display = needsDevice ? '' : 'none';
        if (life) life.style.display = device && device.value === 'iud_hormonal_lain' ? '' : 'none';
    };
    if (action) action.addEventListener('change', sync);
    if (device) device.addEventListener('change', sync);
    sync();
}

async function openForm({ title, confirmText, list, values, actions, family }) {
    const today = todayLocal();
    const result = await Swal.fire({
        title,
        html: formHtml({ list, values, actions, family, today }),
        width: 520,
        showCancelButton: true,
        confirmButtonText: confirmText || 'Simpan',
        cancelButtonText: 'Batal',
        didOpen: popup => { if (popup && popup.querySelector) wireForm(popup); },
        preConfirm: () => {
            const popup = typeof Swal.getPopup === 'function' ? Swal.getPopup() : document;
            const read = readValues(list, readForm(popup), today);
            if (read.error) {
                if (typeof Swal.showValidationMessage === 'function') Swal.showValidationMessage(read.error);
                return false;
            }
            return read.bodies;
        }
    });
    if (!result || !result.isConfirmed) return null;
    return result.value;
}

const HealthEventsCard = {
    CARD_ID,
    LOAD_ERROR,
    METHOD_LABELS,
    RESULT_LABELS,
    DEVICE_LABELS,
    DEVICE_LIFE_YEARS,
    LIST_TITLES,
    KIND_LABELS,
    esc,
    formatDate,
    localDay,
    defaultPlannedDoses,
    sourceText,
    whatText,
    renderLists,
    renderSuggestions,
    formHtml,
    readValues,
    valuesFromEvent,
    keepReplaced,
    optionsFromSuggestion,

    placeholder() {
        return `<div id="${CARD_ID}"></div>`;
    },

    patientIdOf(state) {
        // stateManager.loadRecord stores recordData flat ({...record, anamnesa, ...}); keep the
        // nested `record` form as a fallback for callers that pass the raw API payload.
        const data = (state && state.recordData) || {};
        const record = data.record || {};
        const patient = (state && state.patientData) || {};
        return data.patientId || data.patient_id || record.patientId || record.patient_id || patient.id || null;
    },

    mrIdOf(state) {
        return (state && (state.currentMrId || (state.recordData && (state.recordData.mrId || state.recordData.mr_id)))) || null;
    },

    /** The visit date (appointment, else record creation), never later than today. */
    visitDateOf(state) {
        const appointment = (state && state.appointmentData) || {};
        const data = (state && state.recordData) || {};
        const record = data.record || {};
        const day = localDay(appointment.appointment_date || data.visit_date || data.created_at || record.created_at);
        const today = todayLocal();
        return !day || day > today ? today : day;
    },

    /** Planned HPV doses: the newest recorded plan, else from the patient's age. */
    plannedDosesFor(data) {
        const hpv = newestFirst(((data && data.events) || []).filter(e => e && e.kind === 'hpv_dosis'));
        const recorded = hpv.map(e => Number((e.detail || {}).planned_doses)).find(n => n === 2 || n === 3);
        return recorded || defaultPlannedDoses(data ? data.age : null);
    },

    render(data) {
        const canEdit = canEditNow();
        const canConfirm = canConfirmNow();
        const suggestions = canEdit ? renderSuggestions(data.suggestions) : '';
        return `<div class="card mb-3 health-events-card"><div class="card-header py-2">
            <span class="he-title">Skrining, KB &amp; Vaksin HPV</span></div>
            <div class="card-body p-2">${suggestions}${renderLists(data, { canEdit, canConfirm })}</div></div>`;
    },

    async fetchData(patientId) {
        const id = encodeURIComponent(patientId);
        const [main, suggestions] = await Promise.all([
            api('GET', `${API}/patient/${id}`),
            api('GET', `${API}/patient/${id}/bill-suggestions`).catch(() => ({ data: [] }))
        ]);
        const data = main.data || {};
        return {
            events: Array.isArray(data.events) ? data.events : [],
            age: typeof data.age === 'number' ? data.age : null,
            suggestions: Array.isArray(suggestions.data) ? suggestions.data : []
        };
    },

    /** Fetch and render into the placeholder. Never throws; failures show a neutral line. */
    async mount(state) {
        const container = document.getElementById(CARD_ID);
        if (!container) return null;
        ensureStyle();
        this._state = state;
        const patientId = this.patientIdOf(state);
        if (!patientId) { container.innerHTML = `<div class="text-muted small mb-3">${esc(LOAD_ERROR)}</div>`; return null; }
        let data;
        try {
            data = await this.fetchData(patientId);
        } catch (error) {
            container.innerHTML = `<div class="text-muted small mb-3">${esc(LOAD_ERROR)}</div>`;
            return null;
        }
        // The visit may have changed while loading.
        if (document.getElementById(CARD_ID) !== container || this.patientIdOf(this._state) !== patientId) return null;
        this._data = data;
        container.innerHTML = this.render(data);
        if (!container.dataset.bound) {
            container.dataset.bound = '1';
            container.addEventListener('click', event => this.onClick(event));
        }
        return data;
    },

    async reload() {
        return this.mount(this._state);
    },

    async onClick(event) {
        const target = event.target && event.target.closest ? event.target.closest('[data-he-action]') : null;
        if (!target) return;
        const action = target.dataset.heAction;
        // One action at a time: a second click before the card re-renders must not send a second request.
        if (this._busy) return;
        this._busy = true;
        this.setButtonsDisabled(true);
        try {
            if (action === 'add') await this.add(target.dataset.heList);
            else if (action === 'edit') await this.edit(Number(target.dataset.heId));
            else if (action === 'void') await this.voidRow(Number(target.dataset.heId));
            else if (action === 'confirm') await this.confirmRow(Number(target.dataset.heId));
            else if (action === 'catat') await this.record(Number(target.dataset.heIndex));
            else if (action === 'abaikan') await this.dismiss(Number(target.dataset.heIndex));
        } catch (error) {
            toast('error', error.message || 'Gagal menyimpan catatan');
            this.setButtonsDisabled(false);
            await this.reload();
        } finally {
            this._busy = false;
            // A cancelled form sent nothing and left the old buttons on screen.
            this.setButtonsDisabled(false);
        }
    },

    setButtonsDisabled(disabled) {
        const container = document.getElementById(CARD_ID);
        if (!container || typeof container.querySelectorAll !== 'function') return;
        container.querySelectorAll('[data-he-action]').forEach(button => { button.disabled = disabled; });
    },

    findEvent(id) {
        return ((this._data && this._data.events) || []).find(e => Number(e.id) === id) || null;
    },

    /** POST each body in order ("Lepas Pasang" = two rows). */
    /** mrId: the visit the events belong to (the bill's visit for "Catat"); default the open visit. */
    async createAll(bodies, mrId) {
        const patientId = this.patientIdOf(this._state);
        const visitId = mrId || this.mrIdOf(this._state);
        for (let i = 0; i < bodies.length; i += 1) {
            try {
                await api('POST', `${API}/patient/${encodeURIComponent(patientId)}`, Object.assign({ mr_id: visitId }, bodies[i]));
            } catch (error) {
                if (i > 0) error.message = `Lepas tersimpan, pasang gagal: ${error.message}`;
                throw error;
            }
        }
        toast('success', 'Catatan tersimpan');
        await this.reload();
    },

    async add(list, preset) {
        if (!LIST_KINDS[list]) return;
        const p = preset || {};
        const values = Object.assign({ event_date: this.visitDateOf(this._state) }, p.values || {});
        if (list === 'hpv' && !values.planned_doses) values.planned_doses = this.plannedDosesFor(this._data);
        const bodies = await openForm({
            title: `Tambah: ${LIST_TITLES[list]}`,
            confirmText: 'Simpan',
            list,
            values,
            family: p.family || null
        });
        if (!bodies) return;
        await this.createAll(bodies, p.mrId || null);
    },

    async record(index) {
        const s = ((this._data && this._data.suggestions) || [])[index];
        if (!s) return;
        const opts = optionsFromSuggestion(s, {
            defaultDate: this.visitDateOf(this._state),
            plannedDoses: this.plannedDosesFor(this._data)
        });
        if (!opts) return;
        // An event recorded from a bill belongs to the visit the item was billed on.
        await this.add(opts.list, { values: opts.values, family: opts.family, mrId: s.mr_id || null });
    },

    async dismiss(index) {
        const s = ((this._data && this._data.suggestions) || [])[index];
        if (!s) return;
        const patientId = this.patientIdOf(this._state);
        await api('POST', `${API}/patient/${encodeURIComponent(patientId)}/bill-suggestions/dismiss`,
            { item_table: s.item_table, item_id: s.item_id });
        await this.reload();
    },

    async edit(id) {
        const row = this.findEvent(id);
        if (!row || row.source !== 'staff') return;
        const list = listOf(row.kind);
        const values = valuesFromEvent(row);
        const bodies = await openForm({
            title: `Ubah: ${LIST_TITLES[list]}`,
            list,
            values,
            actions: list === 'kb' ? [values.action] : undefined
        });
        if (!bodies) return;
        const patientId = this.patientIdOf(this._state);
        await api('PUT', `${API}/${encodeURIComponent(id)}`, Object.assign({ patient_id: patientId }, keepReplaced(row, bodies[0])));
        toast('success', 'Catatan diperbarui');
        await this.reload();
    },

    /** Konfirmasi: the form opens prefilled from the patient row; staff must pick a valid result. */
    async confirmRow(id) {
        const row = this.findEvent(id);
        if (!row || row.source !== 'patient') return;
        const list = listOf(row.kind);
        const values = valuesFromEvent(row);
        const bodies = await openForm({
            title: `Konfirmasi: ${LIST_TITLES[list]}`,
            confirmText: 'Konfirmasi',
            list,
            values,
            actions: list === 'kb' ? [values.action] : undefined
        });
        if (!bodies) return;
        const patientId = this.patientIdOf(this._state);
        await api('POST', `${API}/${encodeURIComponent(id)}/confirm`,
            Object.assign({ patient_id: patientId, mr_id: this.mrIdOf(this._state) }, keepReplaced(row, bodies[0])));
        toast('success', 'Catatan dikonfirmasi');
        await this.reload();
    },

    async voidRow(id) {
        const row = this.findEvent(id);
        if (!row || row.source !== 'staff') return;
        const ask = await Swal.fire({
            title: 'Hapus catatan ini?',
            input: 'text',
            inputPlaceholder: 'Alasan (opsional)',
            icon: 'warning',
            showCancelButton: true,
            confirmButtonText: 'Hapus',
            cancelButtonText: 'Batal'
        });
        if (!ask || !ask.isConfirmed) return;
        const patientId = this.patientIdOf(this._state);
        const reason = typeof ask.value === 'string' ? ask.value.trim() : '';
        const query = `patient_id=${encodeURIComponent(patientId)}${reason ? `&reason=${encodeURIComponent(reason)}` : ''}`;
        await api('DELETE', `${API}/${encodeURIComponent(id)}?${query}`);
        toast('success', 'Catatan dihapus');
        await this.reload();
    }
};

export default HealthEventsCard;
