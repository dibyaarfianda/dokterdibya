/**
 * "Jawaban pasien" panel (Private Clinic anamnesa).
 * Shows the patient's own pre-visit answers and lets staff fill the ERM anamnesa form from them.
 * Fills empty inputs only; nothing is saved until staff press the existing "Simpan".
 * The module never writes medical records or pregnancies.
 */

const PANEL_ID = 'patient-answers-panel';
const AMBER = '#8a5300';
const HIGHLIGHT_MS = 3000;
const STORY_LINES = 4;
const SKIP_IN_APPLY_ALL = new Set(['data_lama']);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

// erm_key -> element id, or { radio: name }
const FIELD_IDS = {
    obstetri: {
        keluhan_utama: 'anamnesa-keluhan-utama',
        riwayat_kehamilan_saat_ini: 'anamnesa-riwayat-kehamilan',
        hpht: 'anamnesa-hpht',
        usia_menarche: 'anamnesa-usia-menarche',
        lama_siklus: 'anamnesa-lama-siklus',
        siklus_teratur: 'anamnesa-siklus-teratur',
        gravida: 'anamnesa-gravida',
        para: 'anamnesa-para',
        abortus: 'anamnesa-abortus',
        anak_hidup: 'anamnesa-anak-hidup',
        riwayat_ektopik: { radio: 'anamnesa-riwayat-ektopik' },
        ektopik_kehamilan_ke: 'ektopik-kehamilan-ke',
        metode_kb_terakhir: 'anamnesa-metode-kb',
        kegagalan_kb: 'anamnesa-kegagalan-kb',
        jenis_kb_gagal: 'anamnesa-jenis-kb-gagal',
        alergi_obat: 'anamnesa-alergi-obat',
        alergi_makanan: 'anamnesa-alergi-makanan',
        alergi_lingkungan: 'anamnesa-alergi-lingkungan',
        detail_riwayat_penyakit: 'anamnesa-detail-riwayat',
        riwayat_keluarga: 'anamnesa-riwayat-keluarga'
    },
    gyn: {
        keluhan_utama: 'anamnesa-keluhan-utama',
        catatan: 'anamnesa-catatan',
        hpht: 'anamnesa-hpht',
        usia_menarche: 'anamnesa-usia-menarche',
        siklus_mens: 'anamnesa-siklus-mens',
        durasi_mens: 'anamnesa-durasi-mens',
        jumlah_perdarahan: 'anamnesa-jumlah-perdarahan',
        dismenore: 'anamnesa-dismenore',
        gravida: 'anamnesa-gravida',
        para: 'anamnesa-para',
        abortus: 'anamnesa-abortus',
        anak_hidup: 'anamnesa-anak-hidup',
        cara_persalinan: 'anamnesa-cara-persalinan',
        metode_kb: 'anamnesa-metode-kb',
        kegagalan_kb: 'anamnesa-kegagalan-kb',
        alergi_obat: 'anamnesa-alergi-obat',
        alergi_makanan: 'anamnesa-alergi-makanan',
        alergi_lingkungan: 'anamnesa-alergi-lingkungan',
        riwayat_keluarga: 'anamnesa-riwayat-keluarga',
        riwayat_kista: 'riwayat-kista',
        riwayat_mioma: 'riwayat-mioma',
        riwayat_endometriosis: 'riwayat-endometriosis',
        riwayat_benjolan: 'riwayat-benjolan',
        riwayat_perdarahan_hub: 'riwayat-perdarahan-hub',
        riwayat_keputihan: 'riwayat-keputihan',
        penyakit_kandungan_lain: 'anamnesa-penyakit-kandungan-lain',
        riwayat_pengobatan_gyn: 'anamnesa-riwayat-pengobatan-gyn',
        skrining_iva: 'skrining-iva',
        skrining_papsmear: 'skrining-papsmear',
        skrining_kolposkopi: 'skrining-kolposkopi',
        hasil_skrining: 'anamnesa-hasil-skrining'
    }
};

// Radios that are pre-checked by the form; this value means "nobody answered yet".
const RADIO_DEFAULTS = { 'anamnesa-riwayat-ektopik': 'Tidak pernah' };

function esc(value) {
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function pad(n) { return String(n).padStart(2, '0'); }

function formatSent(iso) {
    const d = new Date(iso);
    if (!iso || isNaN(d.getTime())) return '';
    return `${d.getDate()} ${MONTHS[d.getMonth()]} ${pad(d.getHours())}.${pad(d.getMinutes())}`;
}

function authHeaders() {
    const token = typeof window.getAuthToken === 'function' ? window.getAuthToken() : (typeof window.getToken === 'function' ? window.getToken() : null);
    return { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
}

function canEdit() {
    return !(typeof window.hasAccountPermission === 'function' && window.hasAccountPermission('anamnesa.edit') === false);
}

function str(value) {
    return value === null || value === undefined ? '' : String(value);
}

function bookingComplaint(state) {
    const a = (state && state.appointmentData) || {};
    const text = str(a.chiefComplaint || a.chief_complaint).trim();
    // '-' = booked without a complaint; the form's own complaint is already shown in the panel.
    const fromForm = str(state && state.preAnamnesaData && state.preAnamnesaData.complaint_text).trim();
    return text === '-' || (fromForm && text === fromForm) ? '' : text;
}

function dangerText(item) {
    if (item && typeof item === 'object') return item.answer ? `${item.label || item.key || ''}: ${item.answer}` : (item.label || item.key || '');
    return str(item);
}

const STYLE_ID = 'patient-answers-panel-style';
const STYLE_CSS = '@keyframes sc-filled-by-patient-fade{from{background-color:#fff3cd;box-shadow:0 0 0 3px #ffe08a}to{background-color:transparent;box-shadow:0 0 0 0 transparent}}'
    + '.sc-filled-by-patient{animation:sc-filled-by-patient-fade 3s ease-out}';

function ensureStyle() {
    if (!document.head || typeof document.createElement !== 'function') return;
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLE_CSS;
    document.head.appendChild(style);
}

const PatientAnswersPanel = {
    PANEL_ID,
    FIELD_IDS,
    esc,

    _state: null,
    _category: 'obstetri',
    _card: null,
    _proposal: null,
    _conflicts: {},
    _reviewedSent: false,
    _storyOpen: false,
    _open: true,

    placeholder() {
        return `<div id="${PANEL_ID}"></div>`;
    },

    // ── pure helpers ──

    /** empty current -> fill; equal -> same; different -> conflict. */
    planFill(fields, readValue) {
        const plan = { fill: [], conflicts: [], same: [] };
        (fields || []).forEach(field => {
            const current = str(readValue(field));
            if (current === '') plan.fill.push(field);
            else if (current === str(field.value)) plan.same.push(field);
            else plan.conflicts.push({ field, current });
        });
        return plan;
    },

    // ── DOM access (form inputs) ──

    _target(ermKey) {
        const map = FIELD_IDS[this._category] || {};
        return map[ermKey] || null;
    },

    _elementOf(ermKey) {
        const t = this._target(ermKey);
        return typeof t === 'string' ? document.getElementById(t) : null;
    },

    _radiosOf(ermKey) {
        const t = this._target(ermKey);
        if (!t || typeof t !== 'object') return [];
        return Array.from(document.querySelectorAll(`input[name="${t.radio}"]`));
    },

    _hasSaved(ermKey) {
        const saved = this._state && this._state.recordData && this._state.recordData.anamnesa;
        return !!saved && saved[ermKey] !== undefined && saved[ermKey] !== null && saved[ermKey] !== '';
    },

    readValue(field) {
        const t = this._target(field.erm_key);
        if (!t) return '';
        if (typeof t === 'object') {
            const checked = this._radiosOf(field.erm_key).find(r => r.checked);
            if (!checked) return '';
            if (checked.value === RADIO_DEFAULTS[t.radio] && !this._hasSaved(field.erm_key)) return '';
            return checked.value;
        }
        const el = document.getElementById(t);
        if (!el) return '';
        if (el.type === 'checkbox') return el.checked ? 'true' : '';
        return str(el.value).trim();
    },

    _fire(el) {
        if (typeof el.dispatchEvent !== 'function' || typeof Event === 'undefined') return;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
    },

    _flash(el) {
        if (!el || !el.classList) return;
        el.classList.add('sc-filled-by-patient');
        setTimeout(() => el.classList.remove('sc-filled-by-patient'), HIGHLIGHT_MS);
    },

    writeValue(field) {
        const t = this._target(field.erm_key);
        if (!t) return false;
        if (typeof t === 'object') {
            const radio = this._radiosOf(field.erm_key).find(r => r.value === str(field.value));
            if (!radio) return false;
            radio.checked = true;
            this._fire(radio);
            this._flash(radio);
            return true;
        }
        const el = document.getElementById(t);
        if (!el) return false;
        if (el.type === 'checkbox') el.checked = field.value === true;
        else el.value = str(field.value);
        this._fire(el);
        this._flash(el);
        return true;
    },

    // ── actions ──

    _groupOf(code) {
        const p = this._proposal;
        return p && Array.isArray(p.groups) ? p.groups.find(g => g.code === code) : null;
    },

    /** What the form holds, in words: a checkbox reads "Ya"/"Tidak", never true/false. */
    _currentDisplay(ermKey, current) {
        const el = this._elementOf(ermKey);
        if (el && el.type === 'checkbox') return current === 'true' ? 'Ya' : 'Tidak';
        return current;
    },

    _applyFields(fields) {
        const plan = this.planFill(fields, f => this.readValue(f));
        const filled = [];
        plan.fill.forEach(f => { if (this.writeValue(f)) filled.push(f); });
        plan.conflicts.forEach(c => {
            this._conflicts[c.field.erm_key] = { ...c, display: this._currentDisplay(c.field.erm_key, c.current) };
        });
        plan.fill.concat(plan.same).forEach(f => { delete this._conflicts[f.erm_key]; });
        return { filled, conflicts: plan.conflicts, same: plan.same };
    },

    async applyGroup(code) {
        const group = this._groupOf(code);
        if (!group) return { filled: [], conflicts: [], same: [] };
        const result = this._applyFields(group.fields || []);
        this.render();
        await this._markReviewed();
        return result;
    },

    async applyAll() {
        const p = this._proposal;
        const out = { filled: [], conflicts: [], same: [] };
        if (!p) return out;
        (p.groups || []).filter(g => !SKIP_IN_APPLY_ALL.has(g.code)).forEach(g => {
            const r = this._applyFields(g.fields || []);
            out.filled.push(...r.filled);
            out.conflicts.push(...r.conflicts);
            out.same.push(...r.same);
        });
        this.render();
        await this._markReviewed();
        return out;
    },

    async replaceField(ermKey) {
        const entry = this._conflicts[ermKey];
        if (!entry) return false;
        const ok = this.writeValue(entry.field);
        delete this._conflicts[ermKey];
        this.render();
        await this._markReviewed();
        return ok;
    },

    async appendStory() {
        const p = this._proposal;
        const el = document.getElementById('anamnesa-keluhan-utama');
        if (!p || !p.story || !el) return false;
        const current = str(el.value);
        el.value = current.trim() ? `${current}\n${p.story}` : p.story;
        this._fire(el);
        this._flash(el);
        await this._markReviewed();
        return true;
    },

    _historyValues(row) {
        const values = { outcome: row.outcome };
        if (row.year) values.year = row.year;
        if (row.term) values.term = row.term;
        if (row.delivery_method) values.delivery_method = row.delivery_method;
        if (row.kuretase) values.kuretase = row.kuretase;
        if (Array.isArray(row.babies) && row.babies.length) values.babies = row.babies;
        return values;
    },

    async addHistory(index) {
        const p = this._proposal;
        const row = p && Array.isArray(p.history) ? p.history[index] : null;
        if (!row || !this._card || typeof this._card.addExternal !== 'function') return false;
        await this._card.addExternal({ values: this._historyValues(row) });
        await this._markReviewed();
        return true;
    },

    async _markReviewed() {
        const p = this._proposal;
        if (!p || !p.id || this._reviewedSent || p.reviewed_at) return;
        this._reviewedSent = true;
        try {
            const response = await fetch(`/api/sunday-clinic/pre-anamnesa/${encodeURIComponent(p.id)}/reviewed`, {
                method: 'POST',
                headers: authHeaders()
            });
            if (!response.ok) this._reviewedSent = false;
            else p.reviewed_at = new Date().toISOString();
        } catch (error) {
            this._reviewedSent = false;
        }
    },

    // ── rendering ──

    _canAddHistory() {
        return this._category === 'obstetri' && !!this._card && canEdit();
    },

    renderHtml() {
        const p = this._proposal;
        const complaint = bookingComplaint(this._state);
        const complaintLine = complaint
            ? `<div class="mb-2"><strong>Keluhan saat booking:</strong> &ldquo;${esc(complaint)}&rdquo;</div>`
            : '';
        if (!p) {
            return complaint
                ? `<div class="sc-card mb-3 p-2" style="border-left:4px solid #17a2b8">${complaintLine}</div>`
                : '';
        }
        const sent = formatSent(p.submitted_at);
        const danger = (Array.isArray(p.danger) ? p.danger : []).map(dangerText).filter(Boolean);
        const dangerHtml = danger.length
            ? `<div class="mb-2 font-weight-bold" style="color:${AMBER}">&#9888; Tanda bahaya dijawab pasien: ${esc(danger.join(', '))}</div>`
            : '';
        const groups = (p.groups || []).map(g => {
            const conflicts = (g.fields || []).filter(f => this._conflicts[f.erm_key]).map(f => {
                const c = this._conflicts[f.erm_key];
                return `<div class="small ml-3" style="color:${AMBER}">Berbeda dengan isian: ${esc(f.label)} &mdash; pasien: ${esc(f.display)}, isian: ${esc(c.display !== undefined ? c.display : c.current)}
                    <button type="button" class="btn btn-xs btn-outline-warning ml-1" data-pa-action="replace" data-pa-key="${esc(f.erm_key)}">Ganti</button></div>`;
            }).join('');
            const origins = g.code === 'data_lama'
                ? `<div class="small text-muted ml-3">${(g.fields || []).map(f => `${esc(f.label)}: ${esc(f.display)}${f.origin ? ` (${esc(f.origin)})` : ''}`).join('<br>')}</div>`
                : '';
            const editable = canEdit();
            return `<div class="d-flex align-items-start mb-1">
                <div style="width:110px" class="font-weight-bold flex-shrink-0">${esc(g.label)}</div>
                <div class="flex-grow-1">${esc(g.summary)}</div>
                ${editable ? `<button type="button" class="btn btn-xs btn-outline-primary ml-2" data-pa-action="group" data-pa-code="${esc(g.code)}">Pakai</button>` : ''}
            </div>${origins}${conflicts}`;
        }).join('');
        const history = (p.history || []).map((row, i) => `<div class="d-flex align-items-start mb-1">
                <div style="width:110px" class="font-weight-bold flex-shrink-0">${i === 0 ? 'Riwayat hamil' : ''}</div>
                <div class="flex-grow-1">${esc(row.display)}</div>
                ${this._canAddHistory() ? `<button type="button" class="btn btn-xs btn-outline-primary ml-2" data-pa-action="history" data-pa-index="${i}">Tambahkan ke riwayat</button>` : ''}
            </div>`).join('');
        const extra = (p.extra_text || []).length
            ? `<div class="small text-muted mb-1">${(p.extra_text || []).map(esc).join('<br>')}</div>`
            : '';
        const story = p.story
            ? `<div class="mt-2"><strong>Cerita pasien</strong>
                <div data-pa-story style="white-space:pre-wrap;${this._storyOpen ? '' : `display:-webkit-box;-webkit-line-clamp:${STORY_LINES};-webkit-box-orient:vertical;overflow:hidden;`}">${esc(p.story)}</div>
                ${canEdit() ? '<button type="button" class="btn btn-xs btn-outline-primary mr-1" data-pa-action="story">Masukkan ke keluhan utama</button>' : ''}
                <button type="button" class="btn btn-xs btn-link" data-pa-action="more">${this._storyOpen ? 'Ringkas' : 'Selengkapnya'}</button></div>`
            : '';
        const applyAll = canEdit() && (p.groups || []).some(g => !SKIP_IN_APPLY_ALL.has(g.code))
            ? '<button type="button" class="btn btn-sm btn-primary" data-pa-action="all">Pakai semua</button>'
            : '';
        // Open state is decided once at mount and then follows the staff member (see render()).
        const open = this._open ? ' open' : '';
        const incomplete = p.complete === false
            ? `<div class="small font-weight-bold" style="color:${AMBER}">Diubah pasien setelah dikirim, belum lengkap</div>`
            : '';
        return `<details class="sc-card mb-3 p-2" style="border-left:4px solid ${danger.length ? AMBER : '#17a2b8'}"${open}>
            <summary class="font-weight-bold" style="cursor:pointer">Jawaban pasien${sent ? ` &middot; dikirim ${esc(sent)}` : ''}${p.reviewed_at ? ' &middot; sudah dilihat' : ''}${incomplete}</summary>
            <div class="mt-2">
                <div class="text-right mb-1">${applyAll}</div>
                ${dangerHtml}${complaintLine}${groups}${history}${extra}${story}
            </div>
        </details>`;
    },

    render() {
        const container = document.getElementById(PANEL_ID);
        if (!container) return;
        // Keep what the staff member did with the <details> (open or closed) across re-renders.
        const details = typeof container.querySelector === 'function' ? container.querySelector('details') : null;
        if (details) this._open = !!details.open;
        container.innerHTML = this.renderHtml();
    },

    _onClick(event) {
        const target = event && event.target && typeof event.target.closest === 'function'
            ? event.target.closest('[data-pa-action]') : null;
        if (!target) return;
        const action = target.getAttribute('data-pa-action');
        const run = promise => promise.catch(error => console.error('[PatientAnswersPanel]', error));
        if (action === 'all') run(this.applyAll());
        else if (action === 'group') run(this.applyGroup(target.getAttribute('data-pa-code')));
        else if (action === 'replace') run(this.replaceField(target.getAttribute('data-pa-key')));
        else if (action === 'story') run(this.appendStory());
        else if (action === 'history') run(this.addHistory(Number(target.getAttribute('data-pa-index'))));
        else if (action === 'more') { this._storyOpen = !this._storyOpen; this.render(); }
    },

    /**
     * Render into the placeholder. opts: { category: 'obstetri'|'gyn', pregnancyCard }.
     * Renders nothing when there is neither a proposal nor a booking complaint.
     */
    mount(state, opts) {
        const o = opts || {};
        this._state = state || {};
        this._category = o.category === 'gyn' ? 'gyn' : 'obstetri';
        this._card = o.pregnancyCard || null;
        this._proposal = (state && state.preAnamnesaData) || null;
        this._conflicts = {};
        this._reviewedSent = false;
        this._storyOpen = false;
        // Decided once: open until staff have used the answers before; never re-decided on render.
        this._initiallyOpen = !(this._proposal && this._proposal.reviewed_at);
        this._open = this._initiallyOpen;
        const container = document.getElementById(PANEL_ID);
        if (!container) return;
        ensureStyle();
        container.innerHTML = '';
        this.render();
        if (!container._paWired && typeof container.addEventListener === 'function') {
            container._paWired = true;
            container.addEventListener('click', e => this._onClick(e));
        }
    }
};

export default PatientAnswersPanel;
