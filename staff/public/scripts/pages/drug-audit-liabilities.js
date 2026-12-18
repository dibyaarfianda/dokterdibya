// Audit Obat, tab "Tanggungan": which staff bear an approved shortage and what has been paid.
// Record only: nothing here changes stock or payroll. The approver names staff and amounts;
// the page never proposes a person. Modals are built here (not in the page fragment).
const API_BASE = '/api/drug-audit';
const METHOD_LABELS = { tunai: 'Tunai', transfer: 'Transfer', potong_gaji: 'Potong gaji' };
const STATE_LABELS = { open: 'Belum lunas', paid: 'Lunas', waived: 'Dihapus' };
const STATE_BADGES = { open: 'warning', paid: 'success', waived: 'secondary' };
const MAX_ROWS = 10;
const INPUT_STYLE = 'min-height:44px !important;font-size:16px !important;';

let staffList = [];
let liabilities = [];
let filter = 'open';
let loadToken = 0;
let tabBound = false;
let modalsBound = false;
let assignTarget = null;
let assignDone = null;
let payTarget = null;
let busy = false;

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function formatRupiah(value) {
    return 'Rp ' + Math.round(Number(value) || 0).toLocaleString('id-ID');
}

function el(id) { return document.getElementById(id); }

// A DATE column arrives as a timestamp or as YYYY-MM-DD; show the calendar day in local time.
export function formatDay(value) {
    if (!value) return '-';
    const text = String(value);
    const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    const d = plain ? new Date(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3])) : new Date(text);
    if (Number.isNaN(d.getTime())) return '-';
    const pad = (x) => String(x).padStart(2, '0');
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function todayInput() {
    const d = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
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

function errorText(res, fallback) {
    return (res && res.data && res.data.message) || fallback;
}

function showTabMessage(text, type) {
    const box = el('drug-audit-liability-message');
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

// Equal shares in whole Rupiah; the remainder goes to the first rows.
export function splitEvenly(total, count) {
    const n = Math.max(1, Number(count) || 1);
    const sum = Math.max(0, Math.round(Number(total) || 0));
    const base = Math.floor(sum / n);
    const extra = sum - base * n;
    return Array.from({ length: n }, (_x, i) => base + (i < extra ? 1 : 0));
}

function paymentsHtml(row) {
    if (!row.payments || !row.payments.length) return '';
    return `<div class="drug-audit-meta">Pembayaran: ${row.payments.map((pay) =>
        `${escapeHtml(formatDay(pay.paid_on))} ${escapeHtml(formatRupiah(pay.amount_idr))} (${escapeHtml(METHOD_LABELS[pay.method] || pay.method)})`
    ).join(' &middot; ')}</div>`;
}

export function renderLiabilityCard(row) {
    const open = row.state === 'open';
    const actions = open
        ? `<div class="drug-audit-actions">
              <button type="button" class="btn btn-sm btn-success" data-liability-pay="${Number(row.id)}">Catat pembayaran</button>
              <button type="button" class="btn btn-sm btn-outline-danger" data-liability-waive="${Number(row.id)}">Hapus tanggungan</button>
           </div>`
        : '';
    const waived = row.state === 'waived'
        ? `<div class="drug-audit-meta">Dihapus oleh ${escapeHtml(row.waived_by_name || '-')}: ${escapeHtml(row.waived_reason || '-')}</div>`
        : '';
    return `<div class="drug-audit-card" data-liability-id="${Number(row.id)}">
        <div class="drug-audit-card-head">
            <div class="drug-audit-card-title">${escapeHtml(row.obat_name)} <span class="badge badge-${STATE_BADGES[row.state] || 'secondary'}">${escapeHtml(STATE_LABELS[row.state] || row.state)}</span></div>
            <div class="drug-audit-delta">${escapeHtml(formatRupiah(row.remaining_idr))}</div>
        </div>
        <div class="drug-audit-meta">Selisih ${escapeHtml(row.quantity)} ${escapeHtml(row.unit)} &middot; tanggungan ${escapeHtml(formatRupiah(row.amount_idr))} &middot; dibayar ${escapeHtml(formatRupiah(row.paid_idr))}</div>
        <div class="drug-audit-meta">Dicatat ${escapeHtml(formatDay(row.created_at))} oleh ${escapeHtml(row.created_by_name || '-')}${row.note ? ' &middot; ' + escapeHtml(row.note) : ''}</div>
        ${paymentsHtml(row)}
        ${waived}
        ${actions}
    </div>`;
}

export function renderLiabilityList(rows) {
    if (!rows.length) return '<div class="text-muted">Tidak ada tanggungan.</div>';
    const groups = new Map();
    for (const row of rows) {
        if (!groups.has(row.staff_id)) groups.set(row.staff_id, { name: row.staff_name, rows: [] });
        groups.get(row.staff_id).rows.push(row);
    }
    return [...groups.values()].map((group) => {
        const remaining = group.rows.reduce((sum, row) => sum + Number(row.remaining_idr || 0), 0);
        return `<div class="drug-audit-liability-group mb-3">
            <div class="d-flex justify-content-between align-items-baseline flex-wrap mb-1" style="gap:8px;">
                <strong style="font-size:14px;">${escapeHtml(group.name)}</strong>
                <span style="font-size:13px;">Sisa ${escapeHtml(formatRupiah(remaining))}</span>
            </div>
            ${group.rows.map(renderLiabilityCard).join('')}
        </div>`;
    }).join('');
}

export async function loadDrugAuditLiabilities() {
    const list = el('drug-audit-liability-list');
    if (!list) return;
    const token = ++loadToken;
    list.innerHTML = '<div class="text-muted">Memuat...</div>';
    try {
        const res = await api(`/liabilities?status=${encodeURIComponent(filter)}`);
        if (token !== loadToken) return;
        if (!res.ok) {
            list.innerHTML = `<div class="alert alert-danger">${escapeHtml(errorText(res, 'Gagal memuat tanggungan'))}</div>`;
            return;
        }
        liabilities = res.data.data || [];
        staffList = res.data.staff || staffList;
        const total = liabilities.reduce((sum, row) => sum + Number(row.remaining_idr || 0), 0);
        const summary = el('drug-audit-liability-summary');
        if (summary) summary.textContent = `Sisa seluruhnya ${formatRupiah(total)}`;
        list.innerHTML = renderLiabilityList(liabilities);
    } catch (_e) {
        if (token === loadToken) list.innerHTML = '<div class="alert alert-danger">Gagal memuat tanggungan</div>';
    }
}

function modalHtml(id, title, body, saveLabel) {
    return `<div class="modal fade" id="${id}" tabindex="-1" role="dialog" aria-hidden="true">
        <div class="modal-dialog modal-dialog-scrollable" role="document">
            <div class="modal-content">
                <div class="modal-header">
                    <h5 class="modal-title" style="font-size:16px;">${title}</h5>
                    <button type="button" class="close" data-dismiss="modal" aria-label="Tutup"><span aria-hidden="true">&times;</span></button>
                </div>
                <div class="modal-body" style="font-size:13px;">${body}</div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" data-dismiss="modal">Batal</button>
                    <button type="button" class="btn btn-primary" id="${id}-save">${saveLabel}</button>
                </div>
            </div>
        </div>
    </div>`;
}

function ensureModals() {
    if (modalsBound || !document.body) return;
    modalsBound = true;
    const holder = document.createElement('div');
    holder.innerHTML = modalHtml('drug-audit-liability-modal', 'Tanggungan petugas', `
            <div id="drug-audit-liability-info" class="mb-2"></div>
            <div id="drug-audit-liability-rows"></div>
            <div class="d-flex flex-wrap mt-2" style="gap:8px;">
                <button type="button" class="btn btn-sm btn-outline-secondary" id="drug-audit-liability-add" style="min-height:40px;">+ Tambah petugas</button>
                <button type="button" class="btn btn-sm btn-outline-secondary" id="drug-audit-liability-split" style="min-height:40px;">Bagi rata</button>
            </div>
            <label for="drug-audit-liability-note" class="mt-3 mb-1">Catatan (boleh kosong)</label>
            <input type="text" class="form-control" id="drug-audit-liability-note" maxlength="500" style="${INPUT_STYLE}">
            <div id="drug-audit-liability-error" class="alert alert-danger mt-2 d-none"></div>`, 'Simpan')
        + modalHtml('drug-audit-liability-pay-modal', 'Catat pembayaran', `
            <div id="drug-audit-liability-pay-info" class="mb-2"></div>
            <label for="drug-audit-liability-pay-date" class="mb-1">Tanggal</label>
            <input type="date" class="form-control" id="drug-audit-liability-pay-date" style="${INPUT_STYLE}">
            <label for="drug-audit-liability-pay-amount" class="mt-2 mb-1">Jumlah (Rp)</label>
            <input type="number" inputmode="numeric" min="1" step="1" class="form-control" id="drug-audit-liability-pay-amount" style="${INPUT_STYLE}">
            <label for="drug-audit-liability-pay-method" class="mt-2 mb-1">Cara bayar</label>
            <select class="form-control" id="drug-audit-liability-pay-method" style="${INPUT_STYLE}">
                ${Object.entries(METHOD_LABELS).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}
            </select>
            <label for="drug-audit-liability-pay-note" class="mt-2 mb-1">Catatan (boleh kosong)</label>
            <input type="text" class="form-control" id="drug-audit-liability-pay-note" maxlength="500" style="${INPUT_STYLE}">
            <div id="drug-audit-liability-pay-error" class="alert alert-danger mt-2 d-none"></div>`, 'Simpan');
    while (holder.firstChild) document.body.appendChild(holder.firstChild);

    el('drug-audit-liability-add').addEventListener('click', () => addAssignRow(''));
    el('drug-audit-liability-split').addEventListener('click', splitAssignRows);
    el('drug-audit-liability-rows').addEventListener('click', (event) => {
        const remove = event.target.closest('[data-liability-remove]');
        if (!remove) return;
        const rows = el('drug-audit-liability-rows');
        if (rows.children.length > 1) remove.closest('.drug-audit-liability-row').remove();
    });
    el('drug-audit-liability-modal-save').addEventListener('click', submitAssign);
    el('drug-audit-liability-pay-modal-save').addEventListener('click', submitPayment);
}

function staffOptions() {
    return '<option value="">Pilih petugas</option>'
        + staffList.map((s) => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('');
}

function addAssignRow(amount) {
    const rows = el('drug-audit-liability-rows');
    if (!rows || rows.children.length >= MAX_ROWS) return;
    const row = document.createElement('div');
    row.className = 'drug-audit-liability-row d-flex flex-wrap align-items-center mb-2';
    row.style.gap = '8px';
    row.innerHTML = `
        <select class="form-control drug-audit-liability-staff" aria-label="Petugas" style="flex:1 1 100px;min-width:0;${INPUT_STYLE}">${staffOptions()}</select>
        <input type="number" inputmode="numeric" min="1" step="1" class="form-control drug-audit-liability-amount" aria-label="Jumlah Rupiah" placeholder="Rp" value="${escapeHtml(amount)}" style="flex:1 1 80px;min-width:0;${INPUT_STYLE}">
        <button type="button" class="btn btn-outline-danger" data-liability-remove="1" aria-label="Hapus baris" style="min-height:44px;min-width:44px;">&times;</button>`;
    rows.appendChild(row);
}

function splitAssignRows() {
    if (!assignTarget) return;
    const inputs = [...document.querySelectorAll('#drug-audit-liability-rows .drug-audit-liability-amount')];
    const left = Math.max(0, Number(assignTarget.liability_suggested || 0));
    splitEvenly(left, inputs.length).forEach((share, i) => { inputs[i].value = share > 0 ? share : ''; });
}

// request: a row of the approval list (approved, quantity_delta < 0). onSaved runs after a save.
export async function openLiabilityAssign(request, onSaved) {
    if (!request || !window.$) return;
    ensureModals();
    assignTarget = request;
    assignDone = typeof onSaved === 'function' ? onSaved : null;
    showModalError('drug-audit-liability-error', '');
    if (!staffList.length) {
        const res = await api('/liabilities?status=open');
        if (res.ok) staffList = res.data.staff || [];
    }
    const qty = Math.abs(Number(request.quantity_delta) || 0);
    const recorded = Number(request.liability_total || 0);
    el('drug-audit-liability-info').innerHTML = `
        <div><strong>${escapeHtml(request.name || `Obat #${request.obat_id}`)}</strong>, kurang ${escapeHtml(qty)} ${escapeHtml(request.unit || '')}</div>
        <div class="text-muted">Nilai beli ${escapeHtml(formatRupiah(request.liability_suggested))} &middot; nilai jual ${escapeHtml(formatRupiah(request.liability_cap))} (batas tertinggi)</div>
        ${recorded > 0 ? `<div class="text-muted">Sudah dicatat sebelumnya: ${escapeHtml(formatRupiah(recorded))}</div>` : ''}
        <div class="text-muted">Pilih sendiri petugasnya. Sistem tidak tahu siapa penyebab selisih.</div>`;
    el('drug-audit-liability-rows').innerHTML = '';
    el('drug-audit-liability-note').value = '';
    addAssignRow(recorded > 0 ? '' : (Number(request.liability_suggested) || ''));
    const modal = window.$('#drug-audit-liability-modal');
    modal.modal('show');
}

async function submitAssign() {
    if (!assignTarget || busy) return;
    const entries = [...document.querySelectorAll('#drug-audit-liability-rows .drug-audit-liability-row')].map((row) => ({
        staff_id: row.querySelector('.drug-audit-liability-staff').value,
        amount_idr: Number(row.querySelector('.drug-audit-liability-amount').value)
    }));
    if (entries.some((entry) => !entry.staff_id)) { showModalError('drug-audit-liability-error', 'Petugas harus dipilih.'); return; }
    if (entries.some((entry) => !Number.isInteger(entry.amount_idr) || entry.amount_idr <= 0)) {
        showModalError('drug-audit-liability-error', 'Jumlah harus bilangan bulat lebih dari 0.');
        return;
    }
    busy = true;
    try {
        const res = await api(`/adjustment-requests/${encodeURIComponent(assignTarget.id)}/liabilities`, {
            method: 'POST',
            body: JSON.stringify({ entries, note: el('drug-audit-liability-note').value })
        });
        if (!res.ok) { showModalError('drug-audit-liability-error', errorText(res, 'Gagal menyimpan tanggungan')); return; }
        window.$('#drug-audit-liability-modal').modal('hide');
        const done = assignDone;
        assignTarget = null;
        assignDone = null;
        if (done) await done();
    } catch (_e) {
        showModalError('drug-audit-liability-error', 'Gagal menyimpan tanggungan');
    } finally {
        busy = false;
    }
}

function openPayment(id) {
    const row = liabilities.find((x) => x.id === Number(id));
    if (!row || !window.$) return;
    ensureModals();
    payTarget = row;
    showModalError('drug-audit-liability-pay-error', '');
    el('drug-audit-liability-pay-info').innerHTML =
        `<strong>${escapeHtml(row.staff_name)}</strong>, ${escapeHtml(row.obat_name)}. Sisa ${escapeHtml(formatRupiah(row.remaining_idr))}.`;
    el('drug-audit-liability-pay-date').value = todayInput();
    el('drug-audit-liability-pay-date').max = todayInput();
    el('drug-audit-liability-pay-amount').value = row.remaining_idr;
    el('drug-audit-liability-pay-method').value = 'tunai';
    el('drug-audit-liability-pay-note').value = '';
    window.$('#drug-audit-liability-pay-modal').modal('show');
}

async function submitPayment() {
    if (!payTarget || busy) return;
    const amount = Number(el('drug-audit-liability-pay-amount').value);
    if (!Number.isInteger(amount) || amount <= 0) {
        showModalError('drug-audit-liability-pay-error', 'Jumlah harus bilangan bulat lebih dari 0.');
        return;
    }
    busy = true;
    try {
        const res = await api(`/liabilities/${encodeURIComponent(payTarget.id)}/payments`, {
            method: 'POST',
            body: JSON.stringify({
                paid_on: el('drug-audit-liability-pay-date').value,
                amount_idr: amount,
                method: el('drug-audit-liability-pay-method').value,
                note: el('drug-audit-liability-pay-note').value
            })
        });
        if (!res.ok) { showModalError('drug-audit-liability-pay-error', errorText(res, 'Gagal menyimpan pembayaran')); return; }
        window.$('#drug-audit-liability-pay-modal').modal('hide');
        payTarget = null;
        showTabMessage('Pembayaran dicatat.', 'success');
        await loadDrugAuditLiabilities();
    } catch (_e) {
        showModalError('drug-audit-liability-pay-error', 'Gagal menyimpan pembayaran');
    } finally {
        busy = false;
    }
}

async function waive(id) {
    const row = liabilities.find((x) => x.id === Number(id));
    if (!row || busy) return;
    const reason = window.prompt(
        `Hapus tanggungan ${row.staff_name} untuk ${row.obat_name}? Sisa ${formatRupiah(row.remaining_idr)} tidak ditagih lagi.\n\nTulis alasannya:`, ''
    );
    if (reason === null) return;
    if (!reason.trim()) { showTabMessage('Alasan penghapusan wajib diisi.'); return; }
    busy = true;
    try {
        const res = await api(`/liabilities/${encodeURIComponent(row.id)}/waive`, {
            method: 'POST', body: JSON.stringify({ reason })
        });
        if (!res.ok) { showTabMessage(errorText(res, 'Gagal menghapus tanggungan')); return; }
        showTabMessage('Tanggungan dihapus.', 'success');
        await loadDrugAuditLiabilities();
    } catch (_e) {
        showTabMessage('Gagal menghapus tanggungan');
    } finally {
        busy = false;
    }
}

export function bindLiabilityTab() {
    if (tabBound) return;
    tabBound = true;
    const list = el('drug-audit-liability-list');
    if (list) {
        list.addEventListener('click', (event) => {
            const pay = event.target.closest('[data-liability-pay]');
            if (pay) { openPayment(pay.getAttribute('data-liability-pay')); return; }
            const drop = event.target.closest('[data-liability-waive]');
            if (drop) waive(drop.getAttribute('data-liability-waive'));
        });
    }
    el('drug-audit-liability-filter')?.addEventListener('change', (event) => {
        filter = event.target.value === 'all' ? 'all' : 'open';
        loadDrugAuditLiabilities();
    });
    if (window.$) {
        window.$('#drug-audit-tabs a[data-toggle="tab"]').on('shown.bs.tab', (event) => {
            if (event.target && event.target.getAttribute('href') === '#drug-audit-tab-liabilities') {
                showTabMessage('');
                loadDrugAuditLiabilities();
            }
        });
    }
}
