/**
 * Patient "Tambah riwayat" form for the cards Skrining leher rahim, KB and Vaksin HPV (kesehatan-saya.html).
 * Writes through POST /api/patient/health-events, PUT|DELETE /api/patient/health-events/:id (own patient rows).
 * A month-only date is sent as event_month 'YYYY-MM' (the server stores the 1st, precision 'month').
 * No imports: the module is loaded by kesehatan-saya.js and by unit tests.
 */

const URL_BASE = '/api/patient/health-events';
const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const MIN_YEAR = 1950;

// Patient choices (spec 6.2): no kolposkopi, result Normal / Tidak normal / Tidak tahu.
export const METHOD_CHOICES = { pap: 'Pap smear', iva: 'IVA', hpv_dna: 'Tes HPV DNA' };
export const RESULT_CHOICES = { normal: 'Normal', tidak_normal: 'Tidak normal', tidak_tahu: 'Tidak tahu' };
export const DEVICE_CHOICES = {
    iud_tembaga: 'IUD tembaga',
    iud_hormonal_52: 'IUD hormonal 52 mg',
    iud_hormonal_lain: 'IUD hormonal (lainnya)',
    implan_1: 'Implan 1 batang',
    implan_2: 'Implan 2 batang'
};
export const KB_ACTIONS = { kb_pasang: 'Pasang', kb_kontrol: 'Kontrol', kb_lepas: 'Lepas' };

// Card group of an event kind: one form per card.
export function groupOf(kind) {
    if (kind === 'skrining_serviks') return 'skrining_serviks';
    if (kind === 'hpv_dosis') return 'hpv_dosis';
    if (/^kb_/.test(String(kind || '')) || kind === 'kb') return 'kb';
    return null;
}

function esc(value) {
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function todayLocal() {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

function options(map, selected, placeholder) {
    let html = placeholder ? `<option value="">${esc(placeholder)}</option>` : '';
    Object.keys(map).forEach((key) => {
        html += `<option value="${esc(key)}"${String(selected) === key ? ' selected' : ''}>${esc(map[key])}</option>`;
    });
    return html;
}

function field(label, control, showFor) {
    const show = showFor ? ` data-show-for="${esc(showFor)}"` : '';
    return `<div class="gyn-field"${show}><label class="gyn-label">${esc(label)}</label>${control}</div>`;
}

function select(name, map, selected, placeholder) {
    return `<select class="gyn-input" name="${esc(name)}">${options(map, selected, placeholder)}</select>`;
}

/**
 * Form HTML for one card. kind: 'skrining_serviks' | 'kb' (or any kb_* kind) | 'hpv_dosis'.
 * event: the eventView of a patient row being edited (optional); its own life_years and planned_doses
 * prefill the form. planned: planned HPV doses of the card, used only when the row has none (or for a new entry).
 */
export function formHtml(kind, { today, event, planned } = {}) {
    const group = groupOf(kind);
    if (!group) return '';
    const now = today || todayLocal();
    const ev = event && typeof event === 'object' ? event : null;
    const monthOnly = Boolean(ev && ev.date_precision === 'month');
    const evDate = ev ? String(ev.date || '').slice(0, 10) : '';
    const year = Number(now.slice(0, 4));
    const years = {};
    for (let y = year; y >= MIN_YEAR; y -= 1) years[String(y)] = String(y);
    const monthMap = {};
    MONTHS.forEach((name, i) => { monthMap[String(i + 1).padStart(2, '0')] = name; });

    let html = `<form class="gyn-form" data-health-form data-group="${esc(group)}"${ev ? ` data-event-id="${esc(ev.id)}"` : ''} novalidate>`;
    if (group === 'kb') {
        const action = ev ? ev.kind : (/^kb_/.test(kind) ? kind : 'kb_pasang');
        html += field('Catatan', select('kb_action', KB_ACTIONS, action));
    }
    html += field('Tanggal', `<input type="date" class="gyn-input" name="event_date" max="${esc(now)}" value="${esc(monthOnly ? '' : evDate)}">`, 'day');
    html += '<div class="gyn-field" data-show-for="month">'
        + '<label class="gyn-label">Bulan dan tahun</label>'
        + `<div class="gyn-row">${select('event_month_m', monthMap, monthOnly ? evDate.slice(5, 7) : '', 'Bulan')}`
        + `${select('event_month_y', years, monthOnly ? evDate.slice(0, 4) : '', 'Tahun')}</div></div>`;
    html += `<label class="gyn-check"><input type="checkbox" name="month_only"${monthOnly ? ' checked' : ''}> Saya hanya ingat bulan dan tahunnya</label>`;

    if (group === 'skrining_serviks') {
        html += field('Jenis pemeriksaan', select('method', METHOD_CHOICES, ev ? ev.method : '', 'Pilih'));
        html += field('Hasil', select('result', RESULT_CHOICES, ev ? ev.result : '', 'Pilih'));
    } else if (group === 'kb') {
        html += field('Alat KB', select('device', DEVICE_CHOICES, ev ? ev.device : '', 'Pilih'), 'kb_pasang');
        html += field('Masa pakai (tahun, 1-10)', `<input type="number" class="gyn-input" name="life_years" min="1" max="10" step="1" value="${esc(ev && ev.device === 'iud_hormonal_lain' && ev.life_years ? ev.life_years : '')}">`, 'iud_hormonal_lain');
        html += `<label class="gyn-check" data-show-for="kb_lepas"><input type="checkbox" name="replaced"${ev && ev.replaced ? ' checked' : ''}> Langsung dipasang alat baru pada hari yang sama (catat juga pemasangannya)</label>`;
    } else {
        html += field('Dosis ke', select('dose_no', { 1: '1', 2: '2', 3: '3' }, ev ? ev.dose_no : '', 'Pilih'));
        html += field('Jumlah dosis yang direncanakan', select('planned_doses', { 2: '2 dosis', 3: '3 dosis' }, (ev && ev.planned_doses) || planned || '', 'Pilih'));
    }
    html += field('Tempat (tidak wajib)', `<input type="text" class="gyn-input" name="place" maxlength="120" value="${esc(ev && ev.place ? ev.place : '')}" placeholder="Misalnya Puskesmas">`);
    html += '<div class="gyn-row">'
        + '<button type="button" class="gyn-btn" data-health-save>Simpan</button>'
        + '<button type="button" class="gyn-btn gyn-btn-plain" data-health-cancel>Batal</button></div>'
        + '<div class="gyn-text" data-health-message></div></form>';
    return html;
}

function control(root, name) {
    return root && typeof root.querySelector === 'function' ? root.querySelector(`[name="${name}"]`) : null;
}

function value(root, name) {
    const el = control(root, name);
    return el && el.value !== undefined && el.value !== null ? String(el.value).trim() : '';
}

function checked(root, name) {
    const el = control(root, name);
    return Boolean(el && el.checked);
}

function formGroup(root) {
    if (!root) return null;
    if (typeof root.getAttribute === 'function') return root.getAttribute('data-group');
    return root.dataset ? root.dataset.group : null;
}

/** Shows only the fields that belong to the current choices (date or month, KB action, device). */
export function syncForm(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const active = new Set([checked(root, 'month_only') ? 'month' : 'day']);
    if (formGroup(root) === 'kb') {
        const action = value(root, 'kb_action');
        active.add(action);
        if (action === 'kb_pasang' && value(root, 'device') === 'iud_hormonal_lain') active.add('iud_hormonal_lain');
    }
    root.querySelectorAll('[data-show-for]').forEach((el) => {
        el.hidden = !active.has(el.getAttribute('data-show-for'));
    });
}

/** Reads the form into the API body, or { error } when something is missing. */
export function readForm(root) {
    const group = formGroup(root);
    if (!group) return { error: 'Formulir tidak dikenal.' };
    const input = {};
    if (checked(root, 'month_only')) {
        const m = value(root, 'event_month_m');
        const y = value(root, 'event_month_y');
        if (!m || !y) return { error: 'Pilih bulan dan tahun.' };
        input.event_month = `${y}-${m}`;
        input.date_precision = 'month';
    } else {
        const date = value(root, 'event_date');
        if (!date) return { error: 'Tanggal belum diisi.' };
        input.event_date = date;
        input.date_precision = 'day';
    }
    if (group === 'skrining_serviks') {
        const method = value(root, 'method');
        const result = value(root, 'result');
        if (!method) return { error: 'Pilih jenis pemeriksaan.' };
        if (!result) return { error: 'Pilih hasilnya.' };
        input.kind = 'skrining_serviks';
        input.detail = { method, result };
    } else if (group === 'kb') {
        const action = value(root, 'kb_action');
        if (!KB_ACTIONS[action]) return { error: 'Pilih catatan KB.' };
        input.kind = action;
        if (action === 'kb_pasang') {
            const device = value(root, 'device');
            if (!device) return { error: 'Pilih alat KB.' };
            input.detail = { device };
            if (device === 'iud_hormonal_lain') {
                const life = Number(value(root, 'life_years'));
                if (!Number.isInteger(life) || life < 1 || life > 10) return { error: 'Isi masa pakai 1 sampai 10 tahun.' };
                input.detail.life_years = life;
            }
        } else if (action === 'kb_lepas') {
            input.detail = { replaced: checked(root, 'replaced') };
        } else {
            input.detail = {};
        }
    } else {
        const dose = Number(value(root, 'dose_no'));
        const planned = Number(value(root, 'planned_doses'));
        if (!dose) return { error: 'Pilih dosis ke berapa.' };
        if (!planned) return { error: 'Pilih jumlah dosis yang direncanakan.' };
        if (dose > planned) return { error: 'Dosis ke tidak boleh lebih dari jumlah dosis yang direncanakan.' };
        input.kind = 'hpv_dosis';
        input.detail = { dose_no: dose, planned_doses: planned };
    }
    input.place = value(root, 'place');
    return input;
}

async function send(url, method, body, { token, fetchImpl } = {}) {
    if (!token) return { ok: false, message: 'Sesi berakhir. Silakan masuk lagi.' };
    const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!doFetch) return { ok: false, message: 'Tidak dapat menyimpan saat ini.' };
    try {
        const init = {
            method,
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'Cache-Control': 'no-cache' }
        };
        if (body !== undefined) init.body = JSON.stringify(body);
        const response = await doFetch(url, init);
        let result = null;
        try { result = await response.json(); } catch (_) { result = null; }
        if (response.ok && result && result.success) return { ok: true, message: 'Tersimpan.' };
        return { ok: false, message: (result && result.message) || 'Gagal menyimpan. Coba lagi.' };
    } catch (_) {
        return { ok: false, message: 'Gagal menyimpan. Coba lagi.' };
    }
}

/** POST (new) or PUT (id given). Returns { ok, message }. */
export async function saveEvent(input, { token, fetchImpl, id } = {}) {
    if (!input || input.error) return { ok: false, message: (input && input.error) || 'Data belum lengkap.' };
    const key = encodeURIComponent(id || '');
    const url = id ? URL_BASE + '/' + key : URL_BASE;
    return send(url, id ? 'PUT' : 'POST', input, { token, fetchImpl });
}

/** Deletes one of the patient's own entries. Returns { ok, message }. */
export async function deleteEvent(id, { token, fetchImpl } = {}) {
    if (!id) return { ok: false, message: 'Catatan tidak ditemukan.' };
    const key = encodeURIComponent(id);
    const result = await send(URL_BASE + '/' + key, 'DELETE', undefined, { token, fetchImpl });
    return result.ok ? { ok: true, message: 'Dihapus.' } : result;
}
