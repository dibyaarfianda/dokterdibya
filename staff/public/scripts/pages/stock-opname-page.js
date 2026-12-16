// Stok Opname (staff): blind counting. The server never sends system stock or differences, and
// this page never shows or implies whether a count matched. Routes: /api/stock-opname/*.
const API_BASE = '/api/stock-opname';
const MAX_QTY = 1000000;
const KIND_LABELS = { spot: 'Cek acak mingguan', full: 'Hitung penuh', doctor: 'Cek dokter' };

let session = null;
let bound = false;
let submitting = false;
const rowState = new Map();
// Unsaved text per item, restored when cards are re-rendered (search, reopen).
const noteDrafts = new Map();
const qtyDrafts = new Map();
const taskLabels = new Map();
const COUNT_PATTERN = /^(0|[1-9]\d*)$/;
const COUNT_HINT = 'Isi dengan bilangan bulat 0 sampai 1.000.000';

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function el(id) { return document.getElementById(id); }

function showMessage(text, type) {
    const box = el('so-message');
    if (!box) return;
    if (!text) { box.className = 'alert d-none'; box.textContent = ''; return; }
    box.className = 'alert alert-' + (type || 'danger');
    box.textContent = text;
}

async function opnameFetch(path, options = {}) {
    const token = typeof window.getAuthToken === 'function' ? window.getAuthToken() : null;
    const headers = { Authorization: `Bearer ${token}` };
    if (options.body) headers['Content-Type'] = 'application/json';
    const response = await fetch(API_BASE + path, { ...options, headers, cache: 'no-store' });
    let data = null;
    try { data = await response.json(); } catch (_e) { data = null; }
    return { ok: response.ok, status: response.status, data };
}

function errorText(res, fallback) {
    return (res && res.data && res.data.message) || fallback;
}

function formatDeadline(value) {
    const formatter = window.DibyaDateTime;
    const text = formatter && value ? formatter.dateTime(value) : '';
    return text && text !== '-' ? text + ' WIB' : '';
}

function kindLabel(item) {
    if (item.is_recount) return 'Hitung ulang';
    return KIND_LABELS[item.kind] || 'Hitungan';
}

function showView(name) {
    el('so-list-view')?.classList.toggle('d-none', name !== 'list');
    el('so-count-view')?.classList.toggle('d-none', name !== 'count');
}

function renderTasks(tasks) {
    const box = el('so-list');
    if (!box) return;
    if (!tasks.length) {
        box.innerHTML = '<div class="text-muted">Tidak ada hitungan yang perlu dikerjakan.</div>';
        return;
    }
    taskLabels.clear();
    box.innerHTML = tasks.map((task) => {
        taskLabels.set(String(task.id), kindLabel(task));
        const deadline = formatDeadline(task.deadline_at);
        return `<button type="button" class="so-task" data-so-open="${escapeHtml(task.id)}">
            <div class="so-task-title">${escapeHtml(kindLabel(task))}</div>
            <div class="so-meta">${deadline ? 'Batas: ' + escapeHtml(deadline) + ' &middot; ' : ''}${escapeHtml(task.counted_count)} dari ${escapeHtml(task.item_count)} terisi</div>
        </button>`;
    }).join('');
}

async function loadTasks() {
    const box = el('so-list');
    if (box) box.innerHTML = '<div class="text-muted">Memuat...</div>';
    const res = await opnameFetch('/sessions');
    if (!res.ok) {
        showMessage(errorText(res, 'Gagal memuat daftar hitungan'), 'danger');
        if (box) box.innerHTML = '';
        return;
    }
    showMessage('');
    renderTasks(Array.isArray(res.data && res.data.data) ? res.data.data : []);
}

function isCounted(item) {
    return item.counted_qty !== null && item.counted_qty !== undefined;
}

function isValidCount(raw) {
    return COUNT_PATTERN.test(raw) && Number(raw) <= MAX_QTY;
}

function cardHtml(item) {
    const counted = isCounted(item);
    const savedValue = counted && !item.not_found ? String(item.counted_qty) : '';
    const value = qtyDrafts.has(item.id) ? qtyDrafts.get(item.id) : savedValue;
    const noteValue = noteDrafts.has(item.id) ? noteDrafts.get(item.id) : (item.note || '');
    const state = rowState.get(item.id) || {};
    const statusText = state.error || (state.saved || counted ? 'Tersimpan' : '');
    const statusClass = state.error ? 'is-error' : (statusText ? 'is-ok' : '');
    const notFoundLabel = item.not_found ? 'Tidak ditemukan (dipilih)' : 'Tidak ditemukan';
    return `<div class="so-card${counted ? ' is-counted' : ''}" data-so-item="${escapeHtml(item.id)}">
        <div class="so-name">${escapeHtml(item.name || 'Obat tidak ditemukan')}</div>
        <div class="so-meta">${escapeHtml(item.code || '-')} &middot; ${escapeHtml(item.unit || '-')}</div>
        <div class="so-row">
            <input type="text" inputmode="numeric" pattern="[0-9]*" class="form-control so-qty" data-so-qty="${escapeHtml(item.id)}" value="${escapeHtml(value)}" placeholder="Jumlah" aria-label="Jumlah hitungan ${escapeHtml(item.name || '')}">
            <button type="button" class="btn ${item.not_found ? 'btn-warning' : 'btn-outline-warning'} so-btn" data-so-notfound="${escapeHtml(item.id)}">${notFoundLabel}</button>
            <span class="so-status ${statusClass}" data-so-status="${escapeHtml(item.id)}">${escapeHtml(statusText)}</span>
        </div>
        <div class="so-status is-error" data-so-error="${escapeHtml(item.id)}"></div>
        <input type="text" class="form-control so-note" data-so-note="${escapeHtml(item.id)}" maxlength="1000" value="${escapeHtml(noteValue)}" placeholder="Catatan (opsional)" aria-label="Catatan ${escapeHtml(item.name || '')}">
    </div>`;
}

function renderItems() {
    const box = el('so-items');
    if (!box || !session) return;
    const term = (el('so-search')?.value || '').trim().toLowerCase();
    const visible = session.items.filter((item) => !term || String(item.name || '').toLowerCase().includes(term));
    // Counted cards go to the bottom; the server order (by name) is kept inside each group.
    const open = visible.filter((item) => !isCounted(item));
    const done = visible.filter(isCounted);
    box.innerHTML = [...open, ...done].map(cardHtml).join('')
        || '<div class="text-muted">Obat tidak ditemukan.</div>';
    updateProgress();
}

function updateProgress() {
    if (!session) return;
    const total = session.items.length;
    const counted = session.items.filter(isCounted).length;
    const progress = el('so-progress');
    if (progress) progress.textContent = `${counted} dari ${total} terisi`;
    const submit = el('so-submit');
    if (submit) submit.disabled = submitting || total === 0 || counted !== total;
}

// After a save only that card changes (a full re-render would drop the focus of the next card).
function applyCardState(item) {
    const box = el('so-items');
    const key = CSS.escape(String(item.id));
    const card = document.querySelector(`#content-stock-opname [data-so-item="${key}"]`);
    if (card && box) {
        card.classList.toggle('is-counted', isCounted(item));
        const input = card.querySelector('[data-so-qty]');
        if (input && item.not_found) input.value = '';
        const button = card.querySelector('[data-so-notfound]');
        if (button) {
            button.className = `btn ${item.not_found ? 'btn-warning' : 'btn-outline-warning'} so-btn`;
            button.textContent = item.not_found ? 'Tidak ditemukan (dipilih)' : 'Tidak ditemukan';
        }
        setStatus(item.id, 'Tersimpan', 'is-ok');
        if (isCounted(item)) box.appendChild(card);
    }
    updateProgress();
}

function findItem(itemId) {
    return session && session.items.find((item) => String(item.id) === String(itemId));
}

function setStatus(itemId, text, kind) {
    const node = document.querySelector(`#content-stock-opname [data-so-status="${CSS.escape(String(itemId))}"]`);
    if (!node) return;
    node.textContent = text;
    node.className = 'so-status ' + (kind || '');
}

function setFieldError(itemId, text) {
    const node = document.querySelector(`#content-stock-opname [data-so-error="${CSS.escape(String(itemId))}"]`);
    if (node) node.textContent = text || '';
}

function cardValue(itemId, attr) {
    const node = document.querySelector(`#content-stock-opname [${attr}="${CSS.escape(String(itemId))}"]`);
    return node ? node.value : '';
}

async function putItem(itemId, body) {
    const item = findItem(itemId);
    if (!item || !session) return;
    setStatus(itemId, 'Menyimpan...', '');
    const res = await opnameFetch(`/sessions/${encodeURIComponent(session.id)}/items/${encodeURIComponent(itemId)}`, {
        method: 'PUT',
        body: JSON.stringify(body)
    });
    if (!res.ok) {
        const message = errorText(res, 'Gagal menyimpan hitungan');
        rowState.set(item.id, { error: message });
        setStatus(itemId, message, 'is-error');
        return;
    }
    const saved = (res.data && res.data.data) || {};
    item.counted_qty = Number(saved.counted_qty);
    item.not_found = saved.not_found === true;
    item.note = body.note || '';
    rowState.set(item.id, { saved: true });
    noteDrafts.delete(item.id);
    qtyDrafts.delete(item.id);
    setFieldError(item.id, '');
    applyCardState(item);
}

export async function saveStockOpnameItem(itemId) {
    const item = findItem(itemId);
    if (!item) return;
    const raw = cardValue(itemId, 'data-so-qty').trim();
    const note = cardValue(itemId, 'data-so-note').trim();
    if (raw === '') {
        // Empty = not counted yet. A saved count is never cleared by emptying the box.
        if (isCounted(item) && !item.not_found) {
            const input = document.querySelector(`#content-stock-opname [data-so-qty="${CSS.escape(String(itemId))}"]`);
            if (input) input.value = String(item.counted_qty);
        }
        return;
    }
    if (!isValidCount(raw)) {
        // Never strip or guess: keep what was typed and do not send it.
        setFieldError(itemId, COUNT_HINT);
        return;
    }
    setFieldError(itemId, '');
    await putItem(itemId, { counted_qty: raw, note });
}

export async function markStockOpnameNotFound(itemId) {
    const note = cardValue(itemId, 'data-so-note').trim();
    await putItem(itemId, { not_found: true, note });
}

export async function openStockOpnameSession(id) {
    showMessage('');
    const res = await opnameFetch(`/sessions/${encodeURIComponent(id)}`);
    if (!res.ok) {
        showMessage(errorText(res, 'Gagal membuka hitungan'), 'danger');
        return;
    }
    session = res.data && res.data.data;
    rowState.clear();
    noteDrafts.clear();
    qtyDrafts.clear();
    const search = el('so-search');
    if (search) search.value = '';
    const title = el('so-count-title');
    if (title) {
        const deadline = formatDeadline(session.deadline_at);
        title.textContent = (taskLabels.get(String(session.id)) || kindLabel({ kind: session.kind }))
            + (deadline ? ' - batas ' + deadline : '');
    }
    showView('count');
    renderItems();
}

export async function submitStockOpnameSession() {
    if (!session || submitting) return;
    if (!window.confirm('Kirim hitungan? Setelah dikirim tidak bisa diubah.')) return;
    submitting = true;
    renderItems();
    try {
        const res = await opnameFetch(`/sessions/${encodeURIComponent(session.id)}/submit`, { method: 'POST' });
        if (!res.ok) {
            showMessage(errorText(res, 'Gagal mengirim hitungan'), 'danger');
            return;
        }
        session = null;
        showView('list');
        showMessage('Hitungan terkirim. Terima kasih.', 'success');
        await loadTasks();
        // loadTasks clears the message on success; show the confirmation again.
        showMessage('Hitungan terkirim. Terima kasih.', 'success');
    } finally {
        submitting = false;
        renderItems();
    }
}

function bind() {
    if (bound) return;
    const root = el('content-stock-opname');
    if (!root) return;
    bound = true;
    root.addEventListener('click', (event) => {
        const open = event.target.closest('[data-so-open]');
        if (open) { openStockOpnameSession(open.dataset.soOpen); return; }
        const notFound = event.target.closest('[data-so-notfound]');
        if (notFound) { markStockOpnameNotFound(notFound.dataset.soNotfound); return; }
        if (event.target.closest('#so-back')) {
            session = null;
            showView('list');
            loadTasks();
            return;
        }
        if (event.target.closest('#so-submit')) submitStockOpnameSession();
    });
    root.addEventListener('input', (event) => {
        const qty = event.target.closest('[data-so-qty]');
        if (qty) {
            qtyDrafts.set(Number(qty.dataset.soQty), qty.value);
            setFieldError(qty.dataset.soQty, '');
            return;
        }
        const noteInput = event.target.closest('[data-so-note]');
        if (noteInput) {
            noteDrafts.set(Number(noteInput.dataset.soNote), noteInput.value);
            return;
        }
        if (event.target.id === 'so-search') renderItems();
    });
    // "change" fires when the field is left, so each card saves as soon as the count is entered.
    root.addEventListener('change', (event) => {
        const qty = event.target.closest('[data-so-qty]');
        if (qty) { saveStockOpnameItem(qty.dataset.soQty); return; }
        const note = event.target.closest('[data-so-note]');
        if (!note) return;
        const item = findItem(note.dataset.soNote);
        if (!item) return;
        if (item.not_found) markStockOpnameNotFound(item.id);
        else if (cardValue(item.id, 'data-so-qty').trim() !== '') saveStockOpnameItem(item.id);
    });
}

export function initStockOpnamePage() {
    bind();
    session = null;
    showMessage('');
    showView('list');
    return loadTasks();
}

window.initStockOpnamePage = initStockOpnamePage;
window.openStockOpnameSession = openStockOpnameSession;
window.saveStockOpnameItem = saveStockOpnameItem;
window.markStockOpnameNotFound = markStockOpnameNotFound;
window.submitStockOpnameSession = submitStockOpnameSession;
