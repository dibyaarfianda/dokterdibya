// Stok Opname (staff): blind counting. The server never sends system stock or differences, and
// this page never shows or implies whether a count matched. Routes: /api/stock-opname/*.
import { isSuperadminUser } from '../role-constants.js';

const MAX_QTY = 1000000;
const KIND_LABELS = { spot: 'Cek acak mingguan', full: 'Hitung penuh', doctor: 'Cek dokter' };

let session = null;
const boundRoots = new WeakSet();
// Where the counting view lives. The staff page uses the defaults; the doctor's Audit Obat page
// mounts the same cards through startDoctorStockCount (other route base, ids and root).
const STAFF_CTX = {
    apiBase: '/api/stock-opname',
    rootId: 'content-stock-opname',
    prefix: 'so-',
    messageId: 'so-message',
    openPath: (id) => `/sessions/${encodeURIComponent(id)}`
};
let ctx = STAFF_CTX;
let submitting = false;
const rowState = new Map();
// Unsaved text per item, restored when cards are re-rendered (search, reopen).
const noteDrafts = new Map();
const qtyDrafts = new Map();
const taskLabels = new Map();
// Item saves still running. "Kirim" waits for them, so the submit never overtakes a count.
const pendingSaves = new Set();
const COUNT_PATTERN = /^(0|[1-9]\d*)$/;
const COUNT_HINT = 'Isi dengan bilangan bulat 0 sampai 1.000.000';
const UNSAVED_MESSAGE = 'Ada hitungan yang belum tersimpan. Periksa obat yang bertanda merah lalu kirim lagi.';

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function el(id) { return document.getElementById(id); }
function so(name) { return document.getElementById(ctx.prefix + name); }
function rootSel() { return '#' + ctx.rootId; }

function showMessage(text, type) {
    const box = el(ctx.messageId);
    if (!box) return;
    if (!text) { box.className = 'alert d-none'; box.textContent = ''; return; }
    box.className = 'alert alert-' + (type || 'danger');
    box.textContent = text;
}

async function opnameFetch(path, options = {}) {
    const token = typeof window.getAuthToken === 'function' ? window.getAuthToken() : null;
    const headers = { Authorization: `Bearer ${token}` };
    if (options.body) headers['Content-Type'] = 'application/json';
    const response = await fetch(ctx.apiBase + path, { ...options, headers, cache: 'no-store' });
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
    if (ctx.onView) { ctx.onView(name); return; }
    so('list-view')?.classList.toggle('d-none', name !== 'list');
    so('count-view')?.classList.toggle('d-none', name !== 'count');
}

function renderTasks(tasks) {
    const box = so('list');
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
    const box = so('list');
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
    const box = so('items');
    if (!box || !session) return;
    const term = (so('search')?.value || '').trim().toLowerCase();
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
    const progress = so('progress');
    if (progress) progress.textContent = `${counted} dari ${total} terisi`;
    const submit = so('submit');
    if (submit) submit.disabled = submitting || total === 0 || counted !== total;
}

// After a save only that card changes (a full re-render would drop the focus of the next card).
function applyCardState(item) {
    const box = so('items');
    const key = CSS.escape(String(item.id));
    const card = document.querySelector(`${rootSel()} [data-so-item="${key}"]`);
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
    const node = document.querySelector(`${rootSel()} [data-so-status="${CSS.escape(String(itemId))}"]`);
    if (!node) return;
    node.textContent = text;
    node.className = 'so-status ' + (kind || '');
}

function setFieldError(itemId, text) {
    const node = document.querySelector(`${rootSel()} [data-so-error="${CSS.escape(String(itemId))}"]`);
    if (node) node.textContent = text || '';
}

function cardValue(itemId, attr) {
    const node = document.querySelector(`${rootSel()} [${attr}="${CSS.escape(String(itemId))}"]`);
    return node ? node.value : '';
}

// Resolves true only when the server stored the count; a failed save (network error included) is false.
async function sendItem(itemId, body) {
    const item = findItem(itemId);
    if (!item || !session) return false;
    setStatus(itemId, 'Menyimpan...', '');
    let res;
    try {
        res = await opnameFetch(`/sessions/${encodeURIComponent(session.id)}/items/${encodeURIComponent(itemId)}`, {
            method: 'PUT',
            body: JSON.stringify(body)
        });
    } catch (_e) {
        res = { ok: false, status: 0, data: null };
    }
    if (!res.ok) {
        const message = errorText(res, 'Gagal menyimpan hitungan');
        rowState.set(item.id, { error: message });
        setStatus(itemId, message, 'is-error');
        return false;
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
    return true;
}

function putItem(itemId, body) {
    const save = sendItem(itemId, body);
    pendingSaves.add(save);
    const done = () => { pendingSaves.delete(save); };
    save.then(done, done);
    return save;
}

export async function saveStockOpnameItem(itemId) {
    const item = findItem(itemId);
    if (!item) return;
    const raw = cardValue(itemId, 'data-so-qty').trim();
    const note = cardValue(itemId, 'data-so-note').trim();
    if (raw === '') {
        // Empty = not counted yet. A saved count is never cleared by emptying the box.
        if (isCounted(item) && !item.not_found) {
            const input = document.querySelector(`${rootSel()} [data-so-qty="${CSS.escape(String(itemId))}"]`);
            if (input) input.value = String(item.counted_qty);
        }
        qtyDrafts.delete(item.id);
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
    const res = await opnameFetch(ctx.openPath(id));
    if (!res.ok) {
        const text = errorText(res, 'Gagal membuka hitungan');
        if (ctx.reportError) ctx.reportError(text); else showMessage(text, 'danger');
        return false;
    }
    session = res.data && res.data.data;
    rowState.clear();
    noteDrafts.clear();
    qtyDrafts.clear();
    const search = so('search');
    if (search) search.value = '';
    const title = so('count-title');
    if (title) {
        const deadline = formatDeadline(session.deadline_at);
        title.textContent = (taskLabels.get(String(session.id)) || kindLabel({ kind: session.kind }))
            + (deadline ? ' - batas ' + deadline : '');
    }
    showView('count');
    renderItems();
    return true;
}

async function waitForPendingSaves() {
    // A save may start while waiting (the field loses focus when "Kirim" is pressed): loop until none.
    let allSaved = true;
    while (pendingSaves.size > 0) {
        const results = await Promise.allSettled(Array.from(pendingSaves));
        if (results.some((r) => r.status !== 'fulfilled' || r.value !== true)) allSaved = false;
    }
    return allSaved;
}

function savedQtyText(item) {
    return isCounted(item) && !item.not_found ? String(item.counted_qty) : '';
}

// Items whose count is not safely stored: a save error on the card, or typed count or note text
// (valid or not) that differs from the last saved value.
function unsavedItemIds() {
    if (!session) return [];
    return session.items.filter((item) => {
        if ((rowState.get(item.id) || {}).error) return true;
        const qty = qtyDrafts.has(item.id) ? String(qtyDrafts.get(item.id)).trim() : savedQtyText(item);
        if (qty !== savedQtyText(item)) return true;
        const savedNote = String(item.note || '').trim();
        const note = noteDrafts.has(item.id) ? String(noteDrafts.get(item.id)).trim() : savedNote;
        return note !== savedNote;
    }).map((item) => Number(item.id));
}

// Marks the unsaved cards red and scrolls to the first one (call after the cards are rendered).
function markUnsaved(ids) {
    for (const id of ids) {
        const draft = qtyDrafts.has(id) ? String(qtyDrafts.get(id)).trim() : '';
        if (draft !== '' && !isValidCount(draft)) setFieldError(id, COUNT_HINT);
        if (!(rowState.get(id) || {}).error) setStatus(id, 'Belum tersimpan', 'is-error');
    }
    const first = Array.from(document.querySelectorAll(`${rootSel()} [data-so-item]`))
        .find((card) => ids.includes(Number(card.dataset.soItem)));
    if (first) first.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

export async function submitStockOpnameSession() {
    if (!session || submitting) return;
    if (!window.confirm('Kirim hitungan? Setelah dikirim tidak bisa diubah.')) return;
    submitting = true;
    renderItems();
    const sessionId = session.id;
    let blocked = [];
    try {
        const allSaved = await waitForPendingSaves();
        blocked = unsavedItemIds();
        if (!allSaved || blocked.length > 0) {
            showMessage(UNSAVED_MESSAGE, 'danger');
            return;
        }
        const res = await opnameFetch(`/sessions/${encodeURIComponent(sessionId)}/submit`, { method: 'POST' });
        if (!res.ok) {
            showMessage(errorText(res, 'Gagal mengirim hitungan'), 'danger');
            return;
        }
        const done = ctx;
        session = null;
        showView('list');
        if (done.onSubmitted) { done.onSubmitted(); return; }
        showMessage('Hitungan terkirim. Terima kasih.', 'success');
        await loadTasks();
        // loadTasks clears the message on success; show the confirmation again.
        showMessage('Hitungan terkirim. Terima kasih.', 'success');
    } finally {
        submitting = false;
        if (blocked.length > 0) {
            // A search could hide the card to fix: show every card again.
            const search = so('search');
            if (search) search.value = '';
        }
        renderItems();
        if (blocked.length > 0) markUnsaved(blocked);
    }
}

function bind() {
    const root = el(ctx.rootId);
    if (!root || boundRoots.has(root)) return;
    boundRoots.add(root);
    root.addEventListener('click', (event) => {
        const open = event.target.closest('[data-so-open]');
        if (open) { openStockOpnameSession(open.dataset.soOpen); return; }
        const notFound = event.target.closest('[data-so-notfound]');
        if (notFound) { markStockOpnameNotFound(notFound.dataset.soNotfound); return; }
        if (event.target.closest('#' + ctx.prefix + 'back')) {
            const current = ctx;
            session = null;
            showView('list');
            if (!current.onBack) loadTasks();
            return;
        }
        if (event.target.closest('#' + ctx.prefix + 'submit')) submitStockOpnameSession();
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
        if (event.target.id === ctx.prefix + 'search') renderItems();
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

// Only the doctor can start a session, and that happens in Audit Obat: tell the doctor where.
function showDoctorHint() {
    const hint = document.getElementById('so-doctor-hint');
    if (!hint) return;
    const user = window.currentStaffUser || window.auth?.currentUser || null;
    hint.classList.toggle('d-none', !isSuperadminUser(user));
    const button = document.getElementById('so-open-audit');
    if (!button || button.dataset.bound === '1') return;
    button.dataset.bound = '1';
    button.addEventListener('click', async () => {
        if (typeof window.showDrugAuditPage !== 'function') return;
        await window.showDrugAuditPage();
        if (window.$) window.$('#drug-audit-tab-opname-link').tab('show');
    });
}

export function initStockOpnamePage() {
    ctx = STAFF_CTX;
    bind();
    showDoctorHint();
    session = null;
    showMessage('');
    showView('list');
    return loadTasks();
}

// Doctor's own count of an open session (Audit Obat). `options` carries the doctor ids and callbacks:
// { apiBase, rootId, prefix, messageId, onView, onBack, onSubmitted, reportError }.
export async function startDoctorStockCount(sessionId, options) {
    ctx = { openPath: (id) => `/sessions/${encodeURIComponent(id)}/count`, ...options };
    submitting = false;
    bind();
    return openStockOpnameSession(sessionId);
}

// Back to the staff defaults once the doctor's count is closed (submit, back or modal hidden).
export function endDoctorStockCount() {
    if (ctx === STAFF_CTX) return;
    ctx = STAFF_CTX;
    session = null;
}

window.initStockOpnamePage = initStockOpnamePage;
window.openStockOpnameSession = openStockOpnameSession;
window.saveStockOpnameItem = saveStockOpnameItem;
window.markStockOpnameNotFound = markStockOpnameNotFound;
window.submitStockOpnameSession = submitStockOpnameSession;
// Audit Obat (drug-audit-opname.js) reaches these through the feature loader, never by import.
window.startDoctorStockCount = startDoctorStockCount;
window.endDoctorStockCount = endDoctorStockCount;
