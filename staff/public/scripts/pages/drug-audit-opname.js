// Audit Obat (doctor-only): Opname and Kartu Stok tabs, plus the opname parts of the approvals list.
// Routes: /api/drug-audit/opname/*, /api/drug-audit/stock-card/:obatId, /adjustment-requests/:id/recount,
// /api/drug-audit/batch-repair (Rapikan Batch tab).
// The count cards (the Stok Opname page module) are never imported here: they are loaded through the
// feature loader ('stockOpname'), the same URL the Stok Opname page uses, so there is one instance.
import { createImageCache, linkAttributes } from '../protected-media.js';

// Fetched shelf-photo thumbnails, kept per file address so the lists (approvals, sessions, Rapikan
// Batch) redraw without downloading them again. Shared by all tabs, so freed only when the Audit Obat
// page is opened again (resetOpnameState), never while another tab may still show them.
const photoThumbs = createImageCache();

const API_BASE = '/api/drug-audit';
const COUNT_API_BASE = '/api/drug-audit/opname';
const SESSION_LIMIT = 50;
const CARD_PAGE = 50;
const KIND_LABELS = { spot: 'Cek acak', full: 'Hitung penuh', doctor: 'Cek dokter' };
const STATUS_LABELS = {
    scheduled: 'Terjadwal', open: 'Berjalan', submitted: 'Terkirim', closed: 'Selesai',
    missed: 'Terlewat', cancelled: 'Dibatalkan'
};
const STATUS_BADGES = {
    scheduled: 'secondary', open: 'primary', submitted: 'info', closed: 'success',
    missed: 'danger', cancelled: 'secondary'
};
const SPOT_STATUS_LABELS = {
    scheduled: 'Terjadwal', open: 'Berjalan', submitted: 'Sudah dikirim staf', closed: 'Selesai',
    missed: 'Terlewat'
};
const MOVEMENT_LABELS = {
    sale: 'Penjualan', purchase: 'Pembelian', adjustment: 'Penyesuaian', return: 'Retur',
    transfer: 'Mutasi', initial: 'Stok awal'
};

let opnameLoaded = false;
let sessions = [];
let summary = { weekSpotStatus: 'none', baseline: null, doctorMismatches: [] };
let detail = null;
let listToken = 0;
let cardToken = 0;
let recountRequest = null;
let obatCache = null;
let currentCard = null;
let pickedDoctorObat = [];
const boundElements = new WeakSet();
let boundCountModal = false;
let repairToken = 0;
let repairCandidates = [];
// Items whose apply/ignore request is running: a second click or a second press is ignored.
const repairBusy = new Set();

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatMoney(value) {
    const n = Number(value) || 0;
    return (n < 0 ? '-' : '') + 'Rp ' + Math.round(Math.abs(n)).toLocaleString('id-ID');
}

function formatSigned(value) {
    const n = Number(value) || 0;
    return (n > 0 ? '+' : '') + n;
}

function formatWhen(value) {
    const formatter = window.DibyaDateTime;
    const text = formatter && value ? formatter.dateTime(value) : '';
    return text && text !== '-' ? text : '-';
}

function el(id) { return document.getElementById(id); }

// Shelf photos of a count: small protected thumbnails; a click opens the photo through protected media.
function photoThumbsHtml(photos) {
    const list = Array.isArray(photos) ? photos.filter((photo) => photo && photo.url) : [];
    if (!list.length) return '';
    return `<div class="drug-audit-photos">${list.map((photo) => `<a class="drug-audit-photo" ${linkAttributes(photo.url)} title="Buka foto rak">
            <img ${photoThumbs.imageAttributes(photo.url)} alt="Foto rak" loading="lazy">
            <span>${escapeHtml(formatWhen(photo.uploaded_at))}</span>
        </a>`).join('')}</div>`;
}

function showMessage(text, type) {
    const box = el('drug-audit-message');
    if (!box) return;
    if (!text) { box.className = 'alert d-none'; box.textContent = ''; return; }
    box.className = 'alert alert-' + (type || 'danger');
    box.textContent = text;
}

function showModalError(id, text) {
    const box = el(id);
    if (!box) return;
    box.textContent = text || '';
    box.classList.toggle('d-none', !text);
}

function openModal(id) {
    if (!window.$) return;
    const modal = window.$('#' + id);
    modal.appendTo('body');
    modal.modal('show');
}

function closeModal(id) {
    if (window.$) window.$('#' + id).modal('hide');
}

async function auditFetch(path, options = {}) {
    const token = typeof window.getAuthToken === 'function' ? window.getAuthToken() : null;
    const headers = { Authorization: `Bearer ${token}` };
    if (options.body) headers['Content-Type'] = 'application/json';
    const response = await fetch(path, { ...options, headers, cache: 'no-store' });
    let data = null;
    try { data = await response.json(); } catch (_e) { data = null; }
    return { ok: response.ok, status: response.status, data };
}

function errorText(res, fallback) {
    return (res && res.data && res.data.message) || fallback;
}

function forbiddenHtml() {
    return '<div class="alert alert-warning">Halaman ini hanya untuk dokter.</div>';
}

function post(path, body) {
    return auditFetch(API_BASE + path, { method: 'POST', body: JSON.stringify(body || {}) });
}

// ---- Approvals list: opname parts ----

// Text for a pending opname request whose drug had stock written down after the count
// (for example a sale recorded late). Empty when nothing moved.
export function afterCountWarning(r) {
    if (!r || r.source !== 'opname' || r.status !== 'pending') return '';
    const out = Number(r.out_after_count) || 0;
    const into = Number(r.in_after_count) || 0;
    if (out <= 0 && into <= 0) return '';
    const unit = r.unit ? ` ${r.unit}` : '';
    const moved = [out > 0 ? `keluar ${out}${unit}` : '', into > 0 ? `masuk ${into}${unit}` : ''].filter(Boolean).join(', ');
    const head = `Setelah hitungan tercatat ${moved}.`;
    if (r.stock_matches_count) {
        return `${head} Stok sistem sekarang sudah sama dengan hitungan (${r.counted_qty}). Bila disetujui, stok menjadi ${r.stock_if_approved}.`;
    }
    return `${head} Bila disetujui, stok menjadi ${r.stock_if_approved} (hitungan ${r.counted_qty}). Bila mutasi itu terjadi sebelum obat dihitung, selisih sebenarnya lebih kecil.`;
}

export function renderOpnameRequestInfo(r) {
    const parts = [];
    if (r.source === 'opname') {
        const when = r.counted_at ? formatWhen(r.counted_at) : '';
        const whenText = when && when !== '-' ? ` &middot; dihitung ${escapeHtml(when)}` : '';
        const counted = r.counted_qty === null || r.counted_qty === undefined ? '' : ` &middot; hitungan ${escapeHtml(r.counted_qty)}`;
        parts.push(`<div class="drug-audit-meta">Opname sesi #${escapeHtml(r.opname_session_id)}${whenText}${counted}</div>`);
        parts.push(photoThumbsHtml(r.photos));
    }
    if (Number(r.pending_bill_count) > 0) {
        parts.push(`<div class="drug-audit-warning">Ada ${escapeHtml(r.pending_bill_count)} tagihan belum lunas berisi obat ini (${escapeHtml(r.pending_bill_qty)} pcs). Selisih bisa berasal dari sana.</div>`);
    }
    if (r.maybe_unbilled) {
        parts.push('<div class="mt-1"><span class="badge drug-audit-badge-flag">Kemungkinan belum ditagih lunas</span></div>');
    }
    const late = afterCountWarning(r);
    if (late) parts.push(`<div class="drug-audit-warning font-weight-bold">${escapeHtml(late)}</div>`);
    if (Number(r.other_pending_count) > 0) {
        parts.push('<div class="drug-audit-warning">Ada pengajuan lain untuk obat ini</div>');
    }
    return parts.join('');
}

export function renderOpnameRequestActions(r) {
    if (r.source !== 'opname' || r.status !== 'pending') return '';
    const onlySales = (Number(r.in_after_count) || 0) <= 0;
    const late = afterCountWarning(r)
        ? ` <button type="button" class="btn btn-sm btn-outline-primary" onclick="window.reconcileDrugAuditLate(${Number(r.id)})">${onlySales ? 'Penjualan' : 'Mutasi'} ini terjadi sebelum hitungan</button>`
        : '';
    return `<button type="button" class="btn btn-sm btn-outline-secondary" onclick="window.recountDrugAuditRequest(${Number(r.id)})">Hitung ulang</button>${late}`;
}

function recountRequestById(id) {
    return typeof window.getDrugAuditLoadedRequest === 'function' ? window.getDrugAuditLoadedRequest(id) : null;
}

function recountDrugAuditRequest(id) {
    const r = recountRequestById(id);
    recountRequest = { id: Number(id), label: r ? (r.name || `Obat terhapus (#${r.obat_id})`) : `pengajuan #${Number(id)}` };
    el('drug-audit-recount-text').textContent = `Siapa yang menghitung ulang ${recountRequest.label}?`;
    showModalError('drug-audit-recount-error', '');
    openModal('drug-audit-recount-modal');
}

async function submitDrugAuditRecount(byDoctor) {
    if (!recountRequest) return;
    const who = byDoctor ? 'Anda hitung sendiri' : 'dihitung staf';
    if (!window.confirm(`Tutup pengajuan ${recountRequest.label} dan hitung ulang (${who})?`)) return;
    showModalError('drug-audit-recount-error', '');
    try {
        const res = await post(`/adjustment-requests/${encodeURIComponent(recountRequest.id)}/recount`, { by_doctor: byDoctor === true });
        if (!res.ok) { showModalError('drug-audit-recount-error', errorText(res, 'Gagal meminta hitung ulang')); return; }
        closeModal('drug-audit-recount-modal');
        const sessionId = res.data && res.data.data && res.data.data.sessionId;
        recountRequest = null;
        markOpnameStale();
        if (typeof window.loadDrugAuditRequests === 'function') await window.loadDrugAuditRequests();
        opnameLoaded = false;
        if (byDoctor && sessionId) {
            showMessage('Pengajuan ditutup. Silakan hitung sekarang.', 'success');
            await countDrugAuditSession(sessionId);
        } else {
            showMessage('Pengajuan ditutup. Staf akan menghitung ulang.', 'success');
        }
    } catch (_e) {
        showModalError('drug-audit-recount-error', 'Gagal meminta hitung ulang');
    }
}

// ---- Reconciliation helpers ----

export function reconExpectedCell(row) {
    return row.expected_stock === null || row.expected_stock === undefined
        ? '-'
        : `${escapeHtml(row.expected_stock)} ${escapeHtml(row.unit)}`;
}

// ---- Opname tab ----

function summaryHtml() {
    const spot = summary.weekSpotStatus;
    const spotText = !spot || spot === 'none'
        ? 'Cek acak minggu ini belum dibuat'
        : `Cek acak minggu ini: ${SPOT_STATUS_LABELS[spot] || spot}`;
    const baseline = summary.baseline;
    const baselineText = baseline
        ? `Baseline: ${formatWhen(baseline.closed_at)} (sesi #${baseline.id}${baseline.baseline_diff_value === null ? '' : ', temuan awal ' + formatMoney(baseline.baseline_diff_value)})`
        : 'Belum ada baseline';
    return `<div class="drug-audit-summary-line font-weight-bold">${escapeHtml(spotText)}</div>
        <div class="drug-audit-summary-line">${escapeHtml(baselineText)}</div>`;
}

function mismatchHtml() {
    const flags = summary.doctorMismatches || [];
    if (!flags.length) return '';
    return `<div class="alert alert-warning">
        <strong>Hasil staf tidak sesuai</strong>
        ${flags.map((f) => `<div class="mt-1">${escapeHtml(f.name || `Obat #${f.obat_id}`)} <small>${escapeHtml(f.code)}</small>:
            hitungan dokter ${escapeHtml(f.doctor_qty)} ${escapeHtml(f.unit)} (sesi #${escapeHtml(f.doctor_session_id)}),
            hitungan staf ${escapeHtml(f.staff_qty)} (sesi #${escapeHtml(f.staff_session_id)}), seharusnya sekitar ${escapeHtml(f.expected_qty)}</div>`).join('')}
    </div>`;
}

function sessionRowHtml(s) {
    const diffCount = Number(s.diff_count) || 0;
    const counter = s.counted_by_name ? escapeHtml(s.counted_by_name) : '-';
    return `<tr class="drug-audit-session-row" onclick="window.openDrugAuditSession(${Number(s.id)})">
        <td data-label="Sesi">#${Number(s.id)} ${escapeHtml(KIND_LABELS[s.kind] || s.kind)}${Number(s.is_baseline) === 1 ? ' <span class="badge badge-info">Baseline</span>' : ''}</td>
        <td data-label="Status"><span class="badge badge-${STATUS_BADGES[s.status] || 'secondary'}">${escapeHtml(STATUS_LABELS[s.status] || s.status)}</span></td>
        <td data-label="Penghitung">${counter}</td>
        <td data-label="Selisih">${diffCount} dari ${Number(s.item_count) || 0} obat</td>
        <td data-label="Nilai selisih">${escapeHtml(formatMoney(s.diff_value))}</td>
    </tr>`;
}

async function loadDrugAuditOpname() {
    const list = el('drug-audit-opname-list');
    if (!list) return;
    const token = ++listToken;
    detail = null;
    el('drug-audit-opname-detail-view')?.classList.add('d-none');
    el('drug-audit-opname-list-view')?.classList.remove('d-none');
    list.innerHTML = '<div class="text-muted">Memuat...</div>';
    try {
        const [sum, sess] = await Promise.all([
            auditFetch(`${API_BASE}/opname/summary`),
            auditFetch(`${API_BASE}/opname/sessions?limit=${SESSION_LIMIT}`)
        ]);
        if (token !== listToken) return;
        if (sum.status === 403 || sess.status === 403) { list.innerHTML = forbiddenHtml(); return; }
        if (!sum.ok) { list.innerHTML = `<div class="alert alert-danger">${escapeHtml(errorText(sum, 'Gagal memuat ringkasan opname'))}</div>`; return; }
        if (!sess.ok) { list.innerHTML = `<div class="alert alert-danger">${escapeHtml(errorText(sess, 'Gagal memuat daftar sesi'))}</div>`; return; }
        summary = { weekSpotStatus: 'none', baseline: null, doctorMismatches: [], ...(sum.data.data || {}) };
        sessions = sess.data.data || [];
        el('drug-audit-opname-summary').innerHTML = summaryHtml();
        el('drug-audit-opname-mismatch').innerHTML = mismatchHtml();
        list.innerHTML = sessions.length
            ? `<table class="drug-audit-table"><thead><tr><th>Sesi</th><th>Status</th><th>Penghitung</th><th>Selisih</th><th>Nilai selisih</th></tr></thead><tbody>${sessions.map(sessionRowHtml).join('')}</tbody></table>`
            : '<div class="text-muted">Belum ada sesi opname.</div>';
        opnameLoaded = true;
    } catch (_e) {
        if (token === listToken) list.innerHTML = '<div class="alert alert-danger">Gagal memuat opname</div>';
    }
}

async function createDrugAuditSpot() {
    if (!window.confirm('Buat cek acak sekarang? Staf akan langsung melihat daftar hitungannya.')) return;
    showMessage('');
    try {
        const res = await post('/opname/sessions/spot');
        if (!res.ok) { showMessage(errorText(res, 'Gagal membuat cek acak')); return; }
        showMessage('Cek acak dibuat.', 'success');
        await loadDrugAuditOpname();
    } catch (_e) {
        showMessage('Gagal membuat cek acak');
    }
}

function openDrugAuditFullDialog() {
    showModalError('drug-audit-full-error', '');
    const input = el('drug-audit-full-deadline');
    if (input) input.value = '';
    openModal('drug-audit-full-modal');
}

async function submitDrugAuditFull() {
    const value = (el('drug-audit-full-deadline')?.value || '').trim();
    if (!value) { showModalError('drug-audit-full-error', 'Batas waktu wajib diisi'); return; }
    const deadline = new Date(value);
    if (Number.isNaN(deadline.getTime()) || deadline.getTime() <= Date.now()) {
        showModalError('drug-audit-full-error', 'Batas waktu harus setelah sekarang');
        return;
    }
    if (!window.confirm('Mulai hitung penuh? Semua obat aktif akan dihitung staf sebelum batas waktu.')) return;
    showModalError('drug-audit-full-error', '');
    try {
        const res = await post('/opname/sessions/full', { deadline_at: value });
        if (!res.ok) { showModalError('drug-audit-full-error', errorText(res, 'Gagal memulai hitung penuh')); return; }
        closeModal('drug-audit-full-modal');
        showMessage('Hitung penuh dimulai.', 'success');
        await loadDrugAuditOpname();
    } catch (_e) {
        showModalError('drug-audit-full-error', 'Gagal memulai hitung penuh');
    }
}

function renderDoctorChips() {
    const box = el('drug-audit-doctor-chips');
    if (!box) return;
    box.innerHTML = pickedDoctorObat.map((o) => `<span class="drug-audit-chip">${escapeHtml(o.name)}
        <a href="#" data-da-unpick="${Number(o.id)}" aria-label="Hapus ${escapeHtml(o.name)}">&times;</a></span>`).join('')
        || '<span class="text-muted">Belum ada obat dipilih.</span>';
}

function setDoctorMode() {
    const pick = el('drug-audit-doctor-mode-pick')?.checked;
    el('drug-audit-doctor-random')?.classList.toggle('d-none', !!pick);
    el('drug-audit-doctor-pick')?.classList.toggle('d-none', !pick);
}

function openDrugAuditDoctorDialog() {
    showModalError('drug-audit-doctor-error', '');
    pickedDoctorObat = [];
    const random = el('drug-audit-doctor-mode-random');
    if (random) random.checked = true;
    const count = el('drug-audit-doctor-count');
    if (count) count.value = '5';
    const search = el('drug-audit-doctor-search');
    if (search) search.value = '';
    el('drug-audit-doctor-results')?.classList.add('d-none');
    setDoctorMode();
    renderDoctorChips();
    loadObatList();
    openModal('drug-audit-doctor-modal');
}

async function submitDrugAuditDoctor() {
    const pick = el('drug-audit-doctor-mode-pick')?.checked;
    let body;
    if (pick) {
        if (!pickedDoctorObat.length) { showModalError('drug-audit-doctor-error', 'Pilih minimal satu obat'); return; }
        if (pickedDoctorObat.length > 50) { showModalError('drug-audit-doctor-error', 'Pilihan obat maksimal 50'); return; }
        body = { obat_ids: pickedDoctorObat.map((o) => o.id) };
    } else {
        const raw = (el('drug-audit-doctor-count')?.value || '').trim();
        if (!/^[1-9]\d*$/.test(raw) || Number(raw) > 50) { showModalError('drug-audit-doctor-error', 'Jumlah obat harus 1 sampai 50'); return; }
        body = { count: Number(raw) };
    }
    if (!window.confirm('Mulai cek dokter? Sesi ini hanya terlihat oleh dokter.')) return;
    showModalError('drug-audit-doctor-error', '');
    try {
        const res = await post('/opname/sessions/doctor', body);
        if (!res.ok) { showModalError('drug-audit-doctor-error', errorText(res, 'Gagal memulai cek dokter')); return; }
        closeModal('drug-audit-doctor-modal');
        const id = res.data && res.data.data && res.data.data.id;
        showMessage('Cek dokter dimulai.', 'success');
        await loadDrugAuditOpname();
        if (id) await countDrugAuditSession(id);
    } catch (_e) {
        showModalError('drug-audit-doctor-error', 'Gagal memulai cek dokter');
    }
}

function findSession(id) {
    return sessions.find((s) => Number(s.id) === Number(id)) || null;
}

function warningText(item) {
    const parts = [];
    if (Number(item.pending_bill_count) > 0) {
        parts.push(`${Number(item.pending_bill_count)} tagihan belum lunas (${Number(item.pending_bill_qty) || 0} pcs)`);
    }
    if (Number(item.draft_sale_qty) > 0) parts.push(`draf penjualan ${Number(item.draft_sale_qty)}`);
    return parts.join(', ');
}

function detailRowHtml(item, session) {
    const flagged = (summary.doctorMismatches || []).some((f) => Number(f.obat_id) === Number(item.obat_id)
        && (Number(f.doctor_session_id) === Number(session.id) || Number(f.staff_session_id) === Number(session.id)));
    const counted = item.not_found
        ? 'Tidak ditemukan'
        : (item.counted_qty === null || item.counted_qty === undefined ? '-' : String(item.counted_qty));
    const system = item.system_qty_at_count === null || item.system_qty_at_count === undefined ? '-' : String(item.system_qty_at_count);
    const diff = item.difference;
    const diffText = diff === null || diff === undefined ? '-' : formatSigned(diff);
    const value = diff === null || diff === undefined ? '-' : formatMoney(diff < 0 ? -Number(item.difference_value) : Number(item.difference_value));
    const warning = warningText(item);
    return `<tr>
        <td data-label="Obat">${escapeHtml(item.name || `Obat terhapus (#${item.obat_id})`)} <small class="text-muted">${escapeHtml(item.code)}</small>
            ${flagged ? '<br><span class="badge drug-audit-badge-flag">Hasil staf tidak sesuai</span>' : ''}
            ${warning ? `<br><span class="drug-audit-warning">${escapeHtml(warning)}</span>` : ''}
            ${photoThumbsHtml(item.photos)}</td>
        <td data-label="Hitungan">${escapeHtml(counted)} ${escapeHtml(item.unit || '')}</td>
        <td data-label="Stok sistem saat hitung">${escapeHtml(system)}</td>
        <td data-label="Selisih"><span class="drug-audit-delta ${diff > 0 ? 'is-plus' : (diff < 0 ? 'is-minus' : '')}">${escapeHtml(diffText)}</span></td>
        <td data-label="Nilai">${escapeHtml(value)}</td>
    </tr>`;
}

function detailHtml(d) {
    const canCount = d.status === 'open';
    const canCancel = d.status === 'scheduled' || d.status === 'open';
    const canBaseline = d.kind === 'full' && d.status === 'closed' && Number(d.is_baseline) !== 1;
    const buttons = [
        '<button type="button" class="btn btn-sm btn-outline-secondary" onclick="window.loadDrugAuditOpname()">&larr; Kembali</button>',
        canCount ? `<button type="button" class="btn btn-sm btn-primary" onclick="window.countDrugAuditSession(${Number(d.id)})">Hitung sekarang</button>` : '',
        canBaseline ? `<button type="button" class="btn btn-sm btn-success" onclick="window.setDrugAuditBaseline(${Number(d.id)})">Jadikan baseline</button>` : '',
        canCancel ? `<button type="button" class="btn btn-sm btn-outline-danger" onclick="window.cancelDrugAuditSession(${Number(d.id)})">Batalkan sesi</button>` : ''
    ].filter(Boolean).join(' ');
    const items = d.items || [];
    return `<div class="drug-audit-toolbar">${buttons}</div>
        <div class="drug-audit-card">
            <div class="drug-audit-card-title">Sesi #${Number(d.id)} &middot; ${escapeHtml(KIND_LABELS[d.kind] || d.kind)}
                <span class="badge badge-${STATUS_BADGES[d.status] || 'secondary'}">${escapeHtml(STATUS_LABELS[d.status] || d.status)}</span></div>
            <div class="drug-audit-meta">Penghitung: ${escapeHtml(d.counted_by_name || '-')} &middot; dikirim ${escapeHtml(formatWhen(d.submitted_at))} &middot; batas ${escapeHtml(formatWhen(d.deadline_at))}</div>
        </div>
        ${items.length
        ? `<table class="drug-audit-table"><thead><tr><th>Obat</th><th>Hitungan</th><th>Stok sistem saat hitung</th><th>Selisih</th><th>Nilai</th></tr></thead><tbody>${items.map((i) => detailRowHtml(i, d)).join('')}</tbody></table>`
        : '<div class="text-muted">Sesi ini tidak punya obat.</div>'}`;
}

async function openDrugAuditSession(id) {
    const view = el('drug-audit-opname-detail-view');
    if (!view) return;
    showMessage('');
    el('drug-audit-opname-list-view')?.classList.add('d-none');
    view.classList.remove('d-none');
    view.innerHTML = '<div class="text-muted">Memuat...</div>';
    try {
        const res = await auditFetch(`${API_BASE}/opname/sessions/${encodeURIComponent(id)}`);
        if (res.status === 403) { view.innerHTML = forbiddenHtml(); return; }
        if (!res.ok) {
            view.innerHTML = `<div class="alert alert-danger">${escapeHtml(errorText(res, 'Gagal memuat sesi'))}</div>
                <button type="button" class="btn btn-sm btn-outline-secondary" onclick="window.loadDrugAuditOpname()">&larr; Kembali</button>`;
            return;
        }
        detail = res.data.data;
        view.innerHTML = detailHtml(detail);
    } catch (_e) {
        view.innerHTML = '<div class="alert alert-danger">Gagal memuat sesi</div>';
    }
}

function detailDiffValue(id) {
    if (detail && Number(detail.id) === Number(id)) {
        return (detail.items || []).reduce((sum, i) => sum + (Number(i.difference_value) || 0), 0);
    }
    const s = findSession(id);
    return s ? Number(s.diff_value) || 0 : 0;
}

async function cancelDrugAuditSession(id) {
    if (!window.confirm(`Batalkan sesi opname #${Number(id)}? Sesi yang sudah mulai dihitung tidak bisa dibatalkan.`)) return;
    showMessage('');
    try {
        const res = await post(`/opname/sessions/${encodeURIComponent(id)}/cancel`);
        if (!res.ok) { showMessage(errorText(res, 'Gagal membatalkan sesi')); return; }
        showMessage('Sesi dibatalkan.', 'success');
        await loadDrugAuditOpname();
    } catch (_e) {
        showMessage('Gagal membatalkan sesi');
    }
}

async function setDrugAuditBaseline(id) {
    const value = detailDiffValue(id);
    const text = `Jadikan sesi #${Number(id)} baseline? Nilai temuan awal ${formatMoney(value)} dicatat sebagai selisih yang sudah ada sebelum baseline. Baseline lama diganti.`;
    if (!window.confirm(text)) return;
    showMessage('');
    try {
        const res = await post(`/opname/sessions/${encodeURIComponent(id)}/baseline`);
        if (!res.ok) { showMessage(errorText(res, 'Gagal menjadikan baseline')); return; }
        showMessage('Sesi dijadikan baseline.', 'success');
        await loadDrugAuditOpname();
    } catch (_e) {
        showMessage('Gagal menjadikan baseline');
    }
}

async function loadStockCountModule() {
    if (typeof window.ensureStaffFeature === 'function') await window.ensureStaffFeature('stockOpname');
    return typeof window.startDoctorStockCount === 'function';
}

function endDoctorCount() {
    if (typeof window.endDoctorStockCount === 'function') window.endDoctorStockCount();
}

// The doctor counts through the same card UI as staff; the shared module only gets other ids and routes.
async function countDrugAuditSession(id) {
    showMessage('');
    let ready = false;
    try {
        ready = await loadStockCountModule();
    } catch (_e) {
        ready = false;
    }
    if (!ready) { showMessage('Gagal membuka hitungan'); return; }
    const ok = await window.startDoctorStockCount(id, {
        apiBase: COUNT_API_BASE,
        rootId: 'drug-audit-count-modal',
        prefix: 'da-so-',
        messageId: 'da-so-message',
        onView: (name) => {
            if (name === 'count') openModal('drug-audit-count-modal');
            else { closeModal('drug-audit-count-modal'); endDoctorCount(); }
        },
        onBack: () => {},
        onSubmitted: () => { showMessage('Hitungan terkirim. Selisih menjadi pengajuan di tab Persetujuan.', 'success'); },
        reportError: (text) => showMessage(text)
    });
    if (ok && !boundCountModal && window.$) {
        boundCountModal = true;
        window.$('#drug-audit-count-modal').on('hidden.bs.modal', () => {
            endDoctorCount();
            if (el('drug-audit-tab-opname')?.classList.contains('active')) loadDrugAuditOpname();
            if (typeof window.loadDrugAuditRequests === 'function') window.loadDrugAuditRequests();
        });
    }
}

// ---- Obat picker (doctor dialog and stock card) ----

async function loadObatList() {
    if (obatCache) return obatCache;
    const res = await auditFetch('/api/obat?active=all');
    obatCache = res.ok && res.data && Array.isArray(res.data.data)
        ? res.data.data.map((o) => ({ id: Number(o.id), code: o.code, name: o.name, unit: o.unit }))
        : [];
    return obatCache;
}

async function renderPicker(boxId, term, attr) {
    const box = el(boxId);
    if (!box) return;
    const needle = String(term || '').trim().toLowerCase();
    if (!needle) { box.classList.add('d-none'); box.innerHTML = ''; return; }
    const list = await loadObatList();
    const hits = list.filter((o) => String(o.name || '').toLowerCase().includes(needle)).slice(0, 20);
    box.classList.remove('d-none');
    box.innerHTML = hits.length
        ? hits.map((o) => `<button type="button" ${attr}="${o.id}">${escapeHtml(o.name)} <small class="text-muted">${escapeHtml(o.code)}</small></button>`).join('')
        : '<div class="p-2 text-muted">Obat tidak ditemukan.</div>';
}

// Listeners are bound once per element; a replaced fragment brings new elements that bind again.
function bindPickers() {
    const cardSearch = el('drug-audit-card-search');
    const doctorSearch = el('drug-audit-doctor-search');
    if (!cardSearch || !doctorSearch || boundElements.has(cardSearch) || boundElements.has(doctorSearch)) return;
    boundElements.add(cardSearch);
    boundElements.add(doctorSearch);
    cardSearch.addEventListener('input', () => renderPicker('drug-audit-card-results', cardSearch.value, 'data-da-card-obat'));
    el('drug-audit-card-results')?.addEventListener('click', (event) => {
        const b = event.target.closest('[data-da-card-obat]');
        if (!b) return;
        el('drug-audit-card-results').classList.add('d-none');
        loadDrugAuditStockCard(Number(b.dataset.daCardObat), 0);
    });
    doctorSearch.addEventListener('input', () => renderPicker('drug-audit-doctor-results', doctorSearch.value, 'data-da-doctor-obat'));
    el('drug-audit-doctor-results')?.addEventListener('click', async (event) => {
        const b = event.target.closest('[data-da-doctor-obat]');
        if (!b) return;
        const id = Number(b.dataset.daDoctorObat);
        const o = (await loadObatList()).find((x) => x.id === id);
        if (o && !pickedDoctorObat.some((p) => p.id === id)) pickedDoctorObat.push(o);
        el('drug-audit-doctor-results').classList.add('d-none');
        doctorSearch.value = '';
        renderDoctorChips();
    });
    el('drug-audit-doctor-chips')?.addEventListener('click', (event) => {
        const a = event.target.closest('[data-da-unpick]');
        if (!a) return;
        event.preventDefault();
        pickedDoctorObat = pickedDoctorObat.filter((p) => p.id !== Number(a.dataset.daUnpick));
        renderDoctorChips();
    });
    el('drug-audit-doctor-mode-random')?.addEventListener('change', setDoctorMode);
    el('drug-audit-doctor-mode-pick')?.addEventListener('change', setDoctorMode);
}

// ---- Kartu Stok tab ----

function movementLabel(type) {
    return MOVEMENT_LABELS[type] || String(type || '-');
}

function cardRowHtml(m) {
    const q = Number(m.quantity) || 0;
    return `<tr>
        <td data-label="Waktu">${escapeHtml(formatWhen(m.created_at))}</td>
        <td data-label="Jenis">${escapeHtml(movementLabel(m.movement_type))}</td>
        <td data-label="Jumlah"><span class="drug-audit-delta ${q >= 0 ? 'is-plus' : 'is-minus'}">${escapeHtml(formatSigned(q))}</span></td>
        <td data-label="Saldo">${m.balance === null || m.balance === undefined ? '-' : escapeHtml(m.balance)}</td>
        <td data-label="Referensi">${escapeHtml(m.reference_type || '-')} ${escapeHtml(m.reference_id || '')}</td>
        <td data-label="Oleh">${escapeHtml(m.created_by || '-')}</td>
        <td data-label="Batch">${escapeHtml(m.batch_number || '-')}</td>
    </tr>`;
}

function cardCountsHtml(counts) {
    if (!counts || !counts.length) return '';
    return `<h6 class="mt-3">Hitungan opname</h6>
        <table class="drug-audit-table"><thead><tr><th>Waktu</th><th>Sesi</th><th>Hitungan</th><th>Stok sistem saat hitung</th></tr></thead><tbody>
        ${counts.map((c) => `<tr>
            <td data-label="Waktu">${escapeHtml(formatWhen(c.counted_at))}</td>
            <td data-label="Sesi">#${escapeHtml(c.session_id)} ${escapeHtml(KIND_LABELS[c.kind] || c.kind)}</td>
            <td data-label="Hitungan">${escapeHtml(c.counted_qty)}</td>
            <td data-label="Stok sistem saat hitung">${c.system_qty_at_count === null ? '-' : escapeHtml(c.system_qty_at_count)}</td>
        </tr>`).join('')}</tbody></table>`;
}

async function loadDrugAuditStockCard(obatId, offset) {
    const body = el('drug-audit-card-body');
    if (!body) return;
    bindPickers();
    const id = Number(obatId) || (currentCard && currentCard.obatId);
    if (!id) return;
    const start = Math.max(0, Number(offset) || 0);
    const token = ++cardToken;
    body.innerHTML = '<div class="text-muted">Memuat...</div>';
    try {
        const res = await auditFetch(`${API_BASE}/stock-card/${encodeURIComponent(id)}?limit=${CARD_PAGE}&offset=${start}`);
        if (token !== cardToken) return;
        if (res.status === 403) { body.innerHTML = forbiddenHtml(); return; }
        if (!res.ok) { body.innerHTML = `<div class="alert alert-danger">${escapeHtml(errorText(res, 'Gagal memuat kartu stok'))}</div>`; return; }
        const d = res.data.data;
        currentCard = { obatId: id, offset: start };
        const total = Number(d.total) || 0;
        const rows = d.rows || [];
        const hasPrev = start > 0;
        const hasNext = start + CARD_PAGE < total;
        body.innerHTML = `<div class="drug-audit-card">
                <div class="drug-audit-card-title">${escapeHtml(d.obat.name)} <small class="text-muted">${escapeHtml(d.obat.code)}</small></div>
                <div class="drug-audit-meta">Stok sekarang: ${escapeHtml(d.obat.stock)} ${escapeHtml(d.obat.unit)}${Number(d.obat.is_active) === 1 ? '' : ' &middot; Nonaktif'}</div>
                ${d.verified === false ? '<div class="mt-1"><span class="badge drug-audit-badge-flag">Tidak terverifikasi (belum ada baseline)</span></div>' : ''}
            </div>
            ${rows.length
        ? `<table class="drug-audit-table"><thead><tr><th>Waktu</th><th>Jenis</th><th>Jumlah</th><th>Saldo</th><th>Referensi</th><th>Oleh</th><th>Batch</th></tr></thead><tbody>${rows.map(cardRowHtml).join('')}</tbody></table>`
        : '<div class="text-muted">Belum ada mutasi.</div>'}
            <div class="drug-audit-toolbar mt-2">
                <button type="button" class="btn btn-sm btn-outline-secondary" ${hasPrev ? '' : 'disabled'} onclick="window.loadDrugAuditStockCard(${id}, ${Math.max(0, start - CARD_PAGE)})">Sebelumnya</button>
                <span class="text-muted">${total ? `${start + 1}-${Math.min(start + CARD_PAGE, total)} dari ${total}` : '0 mutasi'}</span>
                <button type="button" class="btn btn-sm btn-outline-secondary" ${hasNext ? '' : 'disabled'} onclick="window.loadDrugAuditStockCard(${id}, ${start + CARD_PAGE})">Berikutnya</button>
            </div>
            ${cardCountsHtml(d.counts)}`;
    } catch (_e) {
        if (token === cardToken) body.innerHTML = '<div class="alert alert-danger">Gagal memuat kartu stok</div>';
    }
}

// ---- Rapikan Batch tab ----

function expiryText(value) {
    if (!value) return 'Tidak ada tanggal';
    const formatter = window.DibyaDateTime;
    const text = formatter && typeof formatter.date === 'function' ? formatter.date(value) : String(value);
    return text && text !== '-' ? text : String(value);
}

function purchaseText(value) {
    const formatter = window.DibyaDateTime;
    const text = formatter && typeof formatter.date === 'function' ? formatter.date(value) : String(value);
    return text && text !== '-' ? text : String(value);
}

function repairCurrentHtml(rows) {
    if (!rows.length) return '<div class="text-muted">Tidak ada batch berisi.</div>';
    return `<table class="drug-audit-table"><thead><tr><th>Batch</th><th>Kedaluwarsa</th><th>Sisa</th></tr></thead><tbody>
        ${rows.map((b) => `<tr>
            <td data-label="Batch">${escapeHtml(b.batch_number || '-')}</td>
            <td data-label="Kedaluwarsa">${escapeHtml(expiryText(b.expiry_date))}</td>
            <td data-label="Sisa">${escapeHtml(b.quantity_remaining)}</td>
        </tr>`).join('')}</tbody></table>`;
}

function repairProposedHtml(rows) {
    if (!rows.length) return '<div class="text-muted">Semua batch menjadi 0.</div>';
    return `<table class="drug-audit-table"><thead><tr><th>Batch</th><th>Kedaluwarsa</th><th>Jumlah</th><th>Keterangan</th></tr></thead><tbody>
        ${rows.map((p) => `<tr>
            <td data-label="Batch">${escapeHtml(p.batch_number || '-')}</td>
            <td data-label="Kedaluwarsa">${escapeHtml(expiryText(p.expiry_date))}</td>
            <td data-label="Jumlah">${escapeHtml(p.quantity)}</td>
            <td data-label="Keterangan">${p.batch_id ? (p.purchase_date ? `Batch lama, dibeli ${escapeHtml(purchaseText(p.purchase_date))}` : 'Batch lama') : 'Batch baru'}</td>
        </tr>`).join('')}</tbody></table>`;
}

function repairLabel(c) {
    return c ? (c.name || `Obat terhapus (#${Number(c.obat_id)})`) : '';
}

function repairCardHtml(c) {
    const id = Number(c.item_id);
    const busy = repairBusy.has(id);
    const applyDisabled = c.blocked_reason || busy ? ' disabled' : '';
    const ignoreDisabled = busy ? ' disabled' : '';
    const blocked = c.blocked_reason ? `<div class="drug-audit-warning font-weight-bold">${escapeHtml(c.blocked_reason)}</div>` : '';
    return `<div class="drug-audit-card" data-da-repair="${id}">
        <div class="drug-audit-card-title">${escapeHtml(repairLabel(c))} <small class="text-muted">${escapeHtml(c.code)}</small></div>
        <div class="drug-audit-meta">Hitungan ${escapeHtml(c.counted_qty)} ${escapeHtml(c.unit)} &middot; dihitung ${escapeHtml(formatWhen(c.counted_at))} &middot; sesi #${escapeHtml(c.session_id)} &middot; stok sekarang ${escapeHtml(c.stock)} ${escapeHtml(c.unit)}</div>
        ${blocked}
        ${photoThumbsHtml(c.photos)}
        <div class="drug-audit-repair-grid">
            <div><h6 class="mt-2">Batch sekarang</h6>${repairCurrentHtml(c.current_batches || [])}</div>
            <div><h6 class="mt-2">Batch usulan</h6>${repairProposedHtml(c.proposed || [])}</div>
        </div>
        <div class="drug-audit-actions">
            <button type="button" class="btn btn-sm btn-success"${applyDisabled} onclick="window.applyDrugAuditBatchRepair(${id})">Terapkan</button>
            <button type="button" class="btn btn-sm btn-outline-secondary"${ignoreDisabled} onclick="window.ignoreDrugAuditBatchRepair(${id})">Abaikan</button>
        </div>
    </div>`;
}

function renderRepairList() {
    const box = el('drug-audit-batch-repair');
    if (!box) return;
    box.innerHTML = repairCandidates.length
        ? repairCandidates.map(repairCardHtml).join('')
        : '<div class="text-muted">Tidak ada rincian batch yang menunggu.</div>';
}

async function loadDrugAuditBatchRepair() {
    const box = el('drug-audit-batch-repair');
    if (!box) return;
    const token = ++repairToken;
    box.innerHTML = '<div class="text-muted">Memuat...</div>';
    try {
        const res = await auditFetch(`${API_BASE}/batch-repair`);
        if (token !== repairToken) return;
        if (res.status === 403) { box.innerHTML = forbiddenHtml(); return; }
        if (!res.ok) { box.innerHTML = `<div class="alert alert-danger">${escapeHtml(errorText(res, 'Gagal memuat rincian batch'))}</div>`; return; }
        repairCandidates = Array.isArray(res.data && res.data.data) ? res.data.data : [];
        renderRepairList();
    } catch (_e) {
        if (token === repairToken) box.innerHTML = '<div class="alert alert-danger">Gagal memuat rincian batch</div>';
    }
}

function findRepair(id) {
    return repairCandidates.find((c) => Number(c.item_id) === Number(id)) || null;
}

async function decideRepair(id, action, confirmText, successText, failText) {
    if (!id || repairBusy.has(id)) return;
    if (!window.confirm(confirmText)) return;
    repairBusy.add(id);
    renderRepairList();
    showMessage('');
    try {
        const res = await post(`/batch-repair/${encodeURIComponent(id)}/${action}`);
        if (!res.ok) showMessage(errorText(res, failText));
        else showMessage(successText, 'success');
    } catch (_e) {
        showMessage(failText);
    } finally {
        repairBusy.delete(id);
        await loadDrugAuditBatchRepair();
    }
}

async function applyDrugAuditBatchRepair(itemId) {
    const id = Number(itemId);
    if (!id || repairBusy.has(id)) return;
    const label = repairLabel(findRepair(id)) || `rincian #${id}`;
    await decideRepair(id, 'apply',
        `Terapkan rincian batch ${label}? Stok tidak berubah; hanya batch obat ini yang disamakan dengan rincian hitungan.`,
        `Batch ${label} dirapikan.`, 'Gagal menerapkan rincian batch');
}

async function ignoreDrugAuditBatchRepair(itemId) {
    const id = Number(itemId);
    if (!id || repairBusy.has(id)) return;
    const label = repairLabel(findRepair(id)) || `rincian #${id}`;
    await decideRepair(id, 'ignore',
        `Abaikan rincian batch ${label}? Batch tidak diubah; obat ini menunggu hitungan berikutnya.`,
        `Rincian batch ${label} diabaikan.`, 'Gagal mengabaikan rincian batch');
}

// ---- Page hooks ----

export function bindOpnameTabs() {
    bindPickers();
    if (!window.$) return;
    window.$('#drug-audit-tabs a[data-toggle="tab"]').on('shown.bs.tab', (event) => {
        const href = event.target && event.target.getAttribute('href');
        if (href === '#drug-audit-tab-opname' && !opnameLoaded) loadDrugAuditOpname();
        if (href === '#drug-audit-tab-stock-card') { bindPickers(); loadObatList(); }
        if (href === '#drug-audit-tab-batch-repair') loadDrugAuditBatchRepair();
    });
}

export function resetOpnameState() {
    photoThumbs.clear();
    opnameLoaded = false;
    detail = null;
    currentCard = null;
}

// An approval, rejection or recount changes sessions and requests: reload the Opname tab when opened.
export function markOpnameStale() {
    opnameLoaded = false;
}

// Exported to window by drug-audit-page.js (onclick handlers).
export {
    loadDrugAuditOpname,
    createDrugAuditSpot,
    openDrugAuditFullDialog,
    submitDrugAuditFull,
    openDrugAuditDoctorDialog,
    submitDrugAuditDoctor,
    cancelDrugAuditSession,
    openDrugAuditSession,
    setDrugAuditBaseline,
    countDrugAuditSession,
    recountDrugAuditRequest,
    submitDrugAuditRecount,
    loadDrugAuditStockCard,
    loadDrugAuditBatchRepair,
    applyDrugAuditBatchRepair,
    ignoreDrugAuditBatchRepair
};
