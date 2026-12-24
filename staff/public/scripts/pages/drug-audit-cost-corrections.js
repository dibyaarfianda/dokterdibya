// Audit Obat, "Koreksi harga batch": the doctor approves or rejects a correction of a purchase price.
// Approving rewrites money records, so only the fingerprint of the impact shown on the card is sent,
// and a changed impact is shown again for another press.
// No import of drug-audit-page.js: it is loaded with ?v=, so importing it here would run it twice.
const API_BASE = '/api/drug-audit';
const STATUS_LABELS = { approved: 'Disetujui', rejected: 'Ditolak' };
const IMPACT_CHANGED_NOTICE = 'Dampak berubah karena ada transaksi baru. Periksa lagi lalu setujui.';
// Refusals after which the list on screen is out of date.
const RELOAD_CODES = ['SALE_IN_PROGRESS', 'BATCH_COST_CHANGED', 'ALREADY_DECIDED'];

let filter = 'pending';
let rows = [];
let listToken = 0;
let rejectId = null;
const busy = new Set();
const notices = new Map();

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatDateTime(value) {
    if (!value) return '-';
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return '-';
    const pad = (x) => String(x).padStart(2, '0');
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// An old price can carry sen; a new price is whole rupiah. DECIMAL fields arrive as strings.
const rupiahExact = (value) => `Rp${Number(value).toLocaleString('id-ID', { maximumFractionDigits: 2 })}`;
const rupiahWhole = (value) => `Rp${Math.round(Number(value)).toLocaleString('id-ID')}`;

function el(id) { return document.getElementById(id); }

function showMessage(text, type) {
    const box = el('drug-audit-cost-message');
    if (!box) return;
    box.className = text ? 'alert alert-' + (type || 'danger') : 'alert d-none';
    box.textContent = text;
}

async function api(path, options = {}) {
    const token = typeof window.getAuthToken === 'function' ? window.getAuthToken() : null;
    const headers = { Authorization: `Bearer ${token}` };
    if (options.body) headers['Content-Type'] = 'application/json';
    const response = await fetch(API_BASE + path, { ...options, headers });
    let data = null;
    try { data = await response.json(); } catch (_e) { data = null; }
    return { ok: response.ok, status: response.status, data };
}

function hppLine(impact) {
    const hpp = Math.round(Number(impact.hpp_delta) || 0);
    return hpp ? `HPP ${hpp > 0 ? 'naik' : 'turun'} ${rupiahWhole(Math.abs(hpp))}` : '';
}

// Same lines and counting rule as the request form (legacy/patient-tools.js). Plain text.
function costImpactLines(impact) {
    const unit = impact.batch.unit || 'satuan';
    const movements = impact.movements || [];
    const purchases = movements.filter((m) => m.movement_type === 'purchase').length;
    // Stock coming in (purchase, or the adjustment that added the batch) is not stock that left.
    const out = movements.filter((m) => m.movement_type !== 'purchase'
        && !(m.movement_type === 'adjustment' && Number(m.quantity) > 0)).length;
    const lines = [`${purchases} pembelian, ${out} stok keluar (${impact.units_out} ${unit}), ${(impact.sales || []).length} penjualan obat`];
    const hpp = Math.round(Number(impact.hpp_delta) || 0);
    if (hpp) lines.push(hppLine(impact));
    // The profit report counts sales only, so its change is not the HPP change.
    const profit = Math.round(Number(impact.report_profit_delta) || 0);
    if (profit) lines.push(`Laba laporan ${profit < 0 ? 'turun' : 'naik'} ${rupiahWhole(Math.abs(profit))}`);
    lines.push(`${impact.batch.quantity_remaining} ${unit} sisa ikut harga baru`);
    if (impact.default_cost_follows) lines.push(`Harga dasar obat ikut menjadi ${rupiahExact(impact.new_cost)}`);
    return lines;
}

const obatLabel = (row) => row.obat_name || `Obat terhapus (#${row.obat_id})`;
const priceLine = (row) => `${rupiahExact(row.old_cost)} → ${rupiahWhole(row.new_cost)}`;
const saleInProgress = (impact) => (impact.warnings || []).find((w) => w.code === 'SALE_IN_PROGRESS');

function impactHtml(impact) {
    const lines = costImpactLines(impact).map((line) => `<div>${escapeHtml(line)}</div>`);
    const warnings = (impact.warnings || []).map((w) => {
        const sales = w.code === 'SALE_IN_PROGRESS'
            ? `<div class="text-warning">${escapeHtml((w.ids || []).map((id) => `Penjualan obat #${id}`).join(', '))}</div>`
            : '';
        return `<div class="text-warning">${escapeHtml(w.message)}</div>${sales}`;
    });
    return `<div class="mt-2">${lines.join('')}${warnings.join('')}</div>`;
}

function actionButton(row, action, style, label, disabled) {
    return `<button type="button" class="btn btn-sm ${style}" data-cost-action="${action}" data-id="${Number(row.id)}"${disabled ? ' disabled' : ''}>${label}</button>`;
}

function cardHtml(row) {
    const pending = row.status === 'pending';
    const impact = pending ? row.current_impact : null;
    const badge = pending ? ''
        : ` <span class="badge badge-${row.status === 'approved' ? 'success' : 'secondary'}">${escapeHtml(STATUS_LABELS[row.status] || row.status)}</span>`;
    let footer;
    if (pending) {
        const running = busy.has(Number(row.id));
        const approve = impact ? actionButton(row, 'approve', 'btn-success', 'Setujui', running || !!saleInProgress(impact)) : '';
        footer = `${notices.has(Number(row.id)) ? `<div class="alert alert-warning mt-2 mb-0">${escapeHtml(notices.get(Number(row.id)))}</div>` : ''}
        ${impact ? impactHtml(impact) : '<div class="drug-audit-warning">Harga batch sudah berubah</div>'}
        <div class="drug-audit-actions">${approve}${actionButton(row, 'reject', 'btn-outline-danger', 'Tolak', running)}</div>`;
    } else {
        footer = `<div class="drug-audit-meta">Diputuskan: ${escapeHtml(row.decided_by_name || '-')} · ${escapeHtml(formatDateTime(row.decided_at))}</div>
        ${row.decision_note ? `<div class="drug-audit-meta">Catatan keputusan: ${escapeHtml(row.decision_note)}</div>` : ''}`;
    }
    return `<div class="drug-audit-card" data-correction-id="${Number(row.id)}">
        <div class="drug-audit-card-head">
            <div class="drug-audit-card-title">${escapeHtml(obatLabel(row))}${badge}</div>
            <div class="drug-audit-delta">${escapeHtml(priceLine(row))}</div>
        </div>
        <div class="drug-audit-meta">Batch ${escapeHtml(row.batch_number || '-')} · Faktur ${escapeHtml(row.invoice_number || '-')}</div>
        <div class="drug-audit-meta">Alasan: ${escapeHtml(row.reason || '-')}</div>
        <div class="drug-audit-meta">${escapeHtml(row.requested_by_name || '-')} · ${escapeHtml(formatDateTime(row.requested_at))}</div>
        ${footer}
    </div>`;
}

function render() {
    const box = el('drug-audit-cost-corrections');
    if (!box) return;
    box.innerHTML = rows.length
        ? rows.map(cardHtml).join('')
        : '<div class="text-muted">Tidak ada pengajuan koreksi harga.</div>';
}

export async function loadCostCorrections(status = 'pending') {
    // A reload of the same list keeps the outcome of the decision on screen.
    if (status !== filter) showMessage('');
    filter = status;
    const box = el('drug-audit-cost-corrections');
    if (!box) return;
    const token = ++listToken;
    rows = [];
    notices.clear();
    box.innerHTML = '<div class="text-muted">Memuat...</div>';
    const failed = (text) => { box.innerHTML = `<div class="alert alert-danger">${escapeHtml(text)}</div>`; };
    try {
        const res = await api(`/cost-corrections?status=${encodeURIComponent(filter)}&limit=100`);
        if (token !== listToken) return;
        if (!res.ok) { failed(res.data?.message || 'Gagal memuat koreksi harga'); return; }
        rows = res.data.data || [];
        render();
    } catch (_e) {
        if (token === listToken) failed('Gagal memuat koreksi harga');
    }
}

const findRow = (id) => rows.find((row) => Number(row.id) === id);
// After an answer: a list that is loading (or failed to load) has no rows and must not be drawn over.
const redraw = (id) => { if (findRow(id)) render(); };
const decide = (id, action, body) => api(`/cost-corrections/${id}/${action}`, { method: 'POST', body });

async function approveCostCorrection(id) {
    const row = findRow(id);
    const impact = row?.status === 'pending' ? row.current_impact : null;
    if (!impact || busy.has(id) || saleInProgress(impact)) return;
    // Taken before the question: what is sent is what was on the card.
    const { fingerprint } = impact;
    const hpp = hppLine(impact);
    const question = `Setujui koreksi harga ${obatLabel(row)}, batch ${row.batch_number || '-'}?\n${priceLine(row)}${hpp ? `\n${hpp}` : ''}`;
    if (!window.confirm(question)) return;
    busy.add(id);
    notices.delete(id);
    showMessage('');
    render();
    let res = null;
    try {
        res = await decide(id, 'approve', JSON.stringify({ fingerprint }));
    } catch (_e) { /* no answer: it may or may not have been applied */ }
    busy.delete(id);

    const code = res?.data?.code;
    if (!res) {
        showMessage('Hasil persetujuan belum pasti. Periksa daftar sebelum mencoba lagi.');
        await loadCostCorrections(filter);
    } else if (res.ok) {
        showMessage('Koreksi harga disetujui.', 'success');
        await loadCostCorrections(filter);
    } else if (code === 'IMPACT_CHANGED' && res.data.data?.impact) {
        const current = findRow(id);
        if (current) {
            current.current_impact = res.data.data.impact;
            notices.set(id, IMPACT_CHANGED_NOTICE);
            render();
        } else {
            // The list is reloading, so there is no card to say it on.
            showMessage(IMPACT_CHANGED_NOTICE);
        }
    } else {
        showMessage(res.data?.message || 'Gagal menyetujui koreksi harga');
        if (RELOAD_CODES.includes(code) || code === 'IMPACT_CHANGED') await loadCostCorrections(filter);
        else redraw(id);
    }
}

function showRejectError(text) {
    const box = el('drug-audit-cost-reject-error');
    if (!box) return;
    box.className = text ? 'alert alert-danger' : 'alert alert-danger d-none';
    box.textContent = text;
}

function toggleRejectModal(action) {
    if (!window.$) return;
    const modal = window.$('#drug-audit-cost-reject-modal');
    if (action === 'show') modal.appendTo('body');
    modal.modal(action);
}

function openReject(id) {
    if (busy.has(id)) return;
    rejectId = id;
    el('drug-audit-cost-reject-note').value = '';
    el('drug-audit-cost-reject-submit').disabled = false;
    showRejectError('');
    toggleRejectModal('show');
}

async function submitReject() {
    const id = rejectId;
    if (!id || busy.has(id)) return;
    const note = el('drug-audit-cost-reject-note').value.trim();
    const button = el('drug-audit-cost-reject-submit');
    busy.add(id);
    button.disabled = true;
    showMessage('');
    showRejectError('');
    render();
    let res = null;
    try {
        res = await decide(id, 'reject', JSON.stringify({ decision_note: note }));
    } catch (_e) { /* handled below */ }
    busy.delete(id);
    // The modal may have been opened for another request while this one was on its way.
    const sameModal = rejectId === id;
    if (sameModal) button.disabled = false;

    const code = res?.data?.code;
    if (res?.ok || RELOAD_CODES.includes(code)) {
        if (sameModal) toggleRejectModal('hide');
        if (res.ok) showMessage('Pengajuan koreksi ditolak.', 'success');
        else showMessage(res.data.message || 'Gagal menolak pengajuan');
        await loadCostCorrections(filter);
        return;
    }
    const failure = res?.data?.message || 'Gagal menolak pengajuan';
    if (sameModal) showRejectError(failure);
    else showMessage(failure);
    redraw(id);
}

function onListClick(event) {
    const button = event.target.closest('button[data-cost-action]');
    if (!button || button.disabled) return undefined;
    const id = Number(button.dataset.id);
    return button.dataset.costAction === 'approve' ? approveCostCorrection(id) : openReject(id);
}

// Called each time the page opens; the listeners go on once per element.
export function bindCostCorrections() {
    showMessage('');
    const list = el('drug-audit-cost-corrections');
    const submit = el('drug-audit-cost-reject-submit');
    if (list && !list.dataset.bound) {
        list.dataset.bound = '1';
        list.addEventListener('click', onListClick);
    }
    if (submit && !submit.dataset.bound) {
        submit.dataset.bound = '1';
        submit.addEventListener('click', submitReject);
    }
}
