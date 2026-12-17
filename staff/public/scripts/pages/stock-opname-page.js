// Stok Opname (staff): blind counting. The server never sends system stock or differences, and
// this page never shows or implies whether a count matched. Routes: /api/stock-opname/*.
import { isSuperadminUser } from '../role-constants.js';
import { createImageCache } from '../protected-media.js';
import { shrinkPhoto } from '../shrink-photo.js';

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
// Split of a count by expiry (Rapikan Batch). Rows are checked only against the count the counter
// typed; no other number is known on this page.
const SPLIT_MAX_ROWS = 10;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const SPLIT_SUM_MESSAGE = 'Jumlah rincian harus sama dengan jumlah hitungan.';
const SPLIT_QTY_MESSAGE = 'Jumlah pada rincian harus bilangan bulat 1 atau lebih';
const SPLIT_MONTH_MESSAGE = 'Pilih bulan kedaluwarsa atau centang Tidak ada tanggal';
const SPLIT_MONTH_INVALID = 'Bulan kedaluwarsa tidak valid';
const SPLIT_ROWS_MESSAGE = 'Rincian maksimal 10 baris';
// Split rows being edited per item ({ qty, month, noDate, batch }, as typed), kept across re-renders.
const splitDrafts = new Map();
const splitOpen = new Set();
const splitErrors = new Map();
// Shelf photos: every count needs at least one. The server compresses them; this page only uploads,
// shows the thumbnails (protected images) and never learns anything about the count from them.
const PHOTO_MAX_PER_ITEM = 3;
const PHOTO_MAX_BYTES = 15 * 1024 * 1024;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const PHOTO_REQUIRED_MESSAGE = 'Foto rak wajib sebelum menyimpan hitungan.';
const PHOTO_UNREADABLE_MESSAGE = 'Foto tidak dapat dibaca. Ambil ulang fotonya.';
const PHOTO_SIZE_MESSAGE = 'Ukuran foto maksimal 15 MB.';
const PHOTO_LIMIT_MESSAGE = 'Maksimal 3 foto per obat.';
const PHOTO_FAILED_MESSAGE = 'Foto belum terunggah.';
const UPLOADING_MESSAGE = 'Tunggu sampai foto selesai diunggah, lalu kirim lagi.';
// Upload per item: { percent, error, file (kept only for "Coba lagi"), active }.
const photoUploads = new Map();
const photoMessages = new Map();
// Uploads still running for the session on screen. "Kirim" is blocked while any runs.
const pendingUploads = new Set();
// "Tidak ditemukan" pressed before the card had a photo: saved once the photo is uploaded.
const notFoundWaiting = new Set();
// Fetched thumbnails, kept per photo file address so a redraw (search, saves) downloads nothing.
// Freed when another session opens, a photo is removed or the counting view is left.
const photoThumbs = createImageCache();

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

function blankSplitRow() {
    return { qty: '', month: '', noDate: false, batch: '' };
}

function savedSplitRows(item) {
    return (Array.isArray(item.expiry_split) ? item.expiry_split : []).map((row) => ({
        qty: String(row.quantity ?? ''),
        month: row.expiry_month || '',
        noDate: !row.expiry_month,
        batch: row.batch_number || ''
    }));
}

function splitRows(item) {
    return splitDrafts.has(item.id) ? splitDrafts.get(item.id) : savedSplitRows(item);
}

function draftSplitRows(item) {
    if (!splitDrafts.has(item.id)) splitDrafts.set(item.id, savedSplitRows(item));
    return splitDrafts.get(item.id);
}

function isBlankSplitRow(row) {
    return !String(row.qty).trim() && !row.month && !row.noDate && !String(row.batch).trim();
}

// A row the counter left completely empty is ignored (not sent, not checked).
function filledSplitRows(rows) {
    return rows.filter((row) => !isBlankSplitRow(row));
}

function splitKey(rows) {
    return JSON.stringify(filledSplitRows(rows).map((row) => [
        String(row.qty).trim(), row.noDate ? null : row.month, String(row.batch).trim()
    ]));
}

// '' when the rows can be sent with this count; otherwise the message to show.
function splitProblem(rows, countText) {
    const filled = filledSplitRows(rows);
    if (filled.length === 0) return '';
    if (filled.length > SPLIT_MAX_ROWS) return SPLIT_ROWS_MESSAGE;
    let sum = 0;
    for (const row of filled) {
        const qty = String(row.qty).trim();
        if (!isValidCount(qty) || Number(qty) < 1) return SPLIT_QTY_MESSAGE;
        sum += Number(qty);
    }
    if (sum !== Number(countText)) return SPLIT_SUM_MESSAGE;
    for (const row of filled) {
        if (row.noDate) continue;
        if (!row.month) return SPLIT_MONTH_MESSAGE;
        const year = Number(String(row.month).slice(0, 4));
        if (!MONTH_PATTERN.test(row.month) || year < 2000 || year > 2100) return SPLIT_MONTH_INVALID;
    }
    return '';
}

function splitPayload(rows) {
    return filledSplitRows(rows).map((row) => ({
        quantity: Number(String(row.qty).trim()),
        expiry_month: row.noDate ? null : row.month,
        batch_number: String(row.batch).trim() || null
    }));
}

function splitRowHtml(item, row, index) {
    const id = escapeHtml(item.id);
    const key = `data-so-split-item="${id}" data-so-split-idx="${index}"`;
    const name = escapeHtml(item.name || '');
    return `<div class="so-split-row">
        <input type="text" inputmode="numeric" pattern="[0-9]*" class="form-control so-split-qty" ${key} data-so-split-field="qty" value="${escapeHtml(row.qty)}" placeholder="Jumlah" aria-label="Jumlah rincian ${index + 1} ${name}">
        <input type="month" class="form-control so-split-month" ${key} data-so-split-field="month" value="${escapeHtml(row.month)}"${row.noDate ? ' disabled' : ''} aria-label="Bulan kedaluwarsa rincian ${index + 1} ${name}">
        <label class="so-split-nodate"><input type="checkbox" ${key} data-so-split-field="noDate"${row.noDate ? ' checked' : ''}> Tidak ada tanggal</label>
        <input type="text" class="form-control so-split-batch" ${key} data-so-split-field="batch" maxlength="100" value="${escapeHtml(row.batch)}" placeholder="No. batch (opsional)" aria-label="Nomor batch rincian ${index + 1} ${name}">
        <button type="button" class="btn btn-outline-danger so-btn so-split-remove" ${key} data-so-split-remove="1" aria-label="Hapus rincian ${index + 1}">Hapus</button>
    </div>`;
}

function splitBodyHtml(item) {
    const id = escapeHtml(item.id);
    const rows = splitRows(item);
    const add = rows.length < SPLIT_MAX_ROWS
        ? `<button type="button" class="btn btn-outline-secondary so-btn so-split-add" data-so-split-add="${id}">+ Tambah baris</button>`
        : '';
    return `${rows.map((row, index) => splitRowHtml(item, row, index)).join('')}
        ${add}
        <div class="so-status is-error" data-so-split-error="${id}">${escapeHtml(splitErrors.get(item.id) || '')}</div>`;
}

function splitHtml(item) {
    const id = escapeHtml(item.id);
    const open = splitOpen.has(item.id) || filledSplitRows(splitRows(item)).length > 0;
    const hint = item.needs_expiry_split ? '<div class="so-split-hint">Catat per tanggal kedaluwarsa</div>' : '';
    return `<div class="so-split">
        ${hint}
        <button type="button" class="btn btn-link so-split-toggle" data-so-split-toggle="${id}" aria-expanded="${open ? 'true' : 'false'}">Rincian per kedaluwarsa</button>
        <div class="so-split-body${open ? '' : ' d-none'}" data-so-split-body="${id}">${open ? splitBodyHtml(item) : ''}</div>
    </div>`;
}

function splitNode(attr, itemId) {
    return document.querySelector(`${rootSel()} [${attr}="${CSS.escape(String(itemId))}"]`);
}

function setSplitError(itemId, text) {
    const item = findItem(itemId);
    if (item) {
        if (text) splitErrors.set(item.id, text); else splitErrors.delete(item.id);
    }
    const node = splitNode('data-so-split-error', itemId);
    if (node) node.textContent = text || '';
}

// Re-draws only the rows of one card (add/remove), so the other cards keep their focus.
function renderSplitBody(item, focusIndex) {
    const body = splitNode('data-so-split-body', item.id);
    if (!body) return;
    const open = splitOpen.has(item.id) || filledSplitRows(splitRows(item)).length > 0;
    body.classList.toggle('d-none', !open);
    body.innerHTML = open ? splitBodyHtml(item) : '';
    const toggle = splitNode('data-so-split-toggle', item.id);
    if (toggle) toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (focusIndex !== undefined) {
        body.querySelector(`[data-so-split-idx="${focusIndex}"][data-so-split-field="qty"]`)?.focus();
    }
}

function toggleSplit(itemId) {
    const item = findItem(itemId);
    if (!item) return;
    const rows = splitRows(item);
    if (splitOpen.has(item.id) && filledSplitRows(rows).length === 0) {
        splitOpen.delete(item.id);
        splitDrafts.set(item.id, []);
        renderSplitBody(item);
        return;
    }
    splitOpen.add(item.id);
    if (rows.length === 0) {
        draftSplitRows(item).push(blankSplitRow());
        renderSplitBody(item, 0);
        return;
    }
    renderSplitBody(item);
}

function addSplitRow(itemId) {
    const item = findItem(itemId);
    if (!item) return;
    const rows = draftSplitRows(item);
    if (rows.length >= SPLIT_MAX_ROWS) return;
    rows.push(blankSplitRow());
    splitOpen.add(item.id);
    renderSplitBody(item, rows.length - 1);
}

function removeSplitRow(itemId, index) {
    const item = findItem(itemId);
    if (!item) return;
    const rows = draftSplitRows(item);
    if (index < 0 || index >= rows.length) return;
    rows.splice(index, 1);
    renderSplitBody(item);
    saveAfterSplitChange(item);
}

// A changed split is saved with the count, like a changed note.
function saveAfterSplitChange(item) {
    if (item.not_found && filledSplitRows(splitRows(item)).length === 0) {
        setSplitError(item.id, '');
        return;
    }
    if (cardValue(item.id, 'data-so-qty').trim() !== '') saveStockOpnameItem(item.id);
}

function updateSplitField(node) {
    const item = findItem(node.dataset.soSplitItem);
    if (!item) return null;
    const rows = draftSplitRows(item);
    const row = rows[Number(node.dataset.soSplitIdx)];
    if (!row) return null;
    const field = node.dataset.soSplitField;
    if (field === 'noDate') {
        row.noDate = node.checked;
        const month = node.closest('.so-split-row')?.querySelector('[data-so-split-field="month"]');
        if (month) month.disabled = node.checked;
    } else if (field === 'qty' || field === 'month' || field === 'batch') {
        row[field] = node.value;
    }
    return item;
}

function itemPhotos(item) {
    return Array.isArray(item.photos) ? item.photos : [];
}

function hasPhoto(item) {
    return itemPhotos(item).length > 0;
}

// File route of the active API base (staff page or the doctor count modal): <apiBase>/photos/:id/file.
function photoUrl(photoId) {
    return ctx.apiBase + `/photos/${encodeURIComponent(photoId)}/file`;
}

function photoFileProblem(file) {
    if (!file || !file.size) return PHOTO_UNREADABLE_MESSAGE;
    if (file.type && !PHOTO_TYPES.includes(file.type)) return PHOTO_UNREADABLE_MESSAGE;
    if (file.size > PHOTO_MAX_BYTES) return PHOTO_SIZE_MESSAGE;
    return '';
}

function photosHtml(item) {
    const id = escapeHtml(item.id);
    const photos = itemPhotos(item);
    const upload = photoUploads.get(item.id);
    const busy = Boolean(upload && upload.active);
    const thumbs = photos.map((photo) => `<div class="so-photo">
            <img ${photoThumbs.imageAttributes(photoUrl(photo.id))} alt="Foto rak" loading="lazy">
            <button type="button" class="so-photo-remove" data-so-photo-remove="${id}" data-so-photo-id="${escapeHtml(photo.id)}" aria-label="Hapus foto">&times;</button>
        </div>`).join('');
    const progress = busy
        ? `<div class="so-photo so-photo-busy" data-so-photo-progress="${id}">${upload.preparing ? 'Menyiapkan foto' : `Mengunggah ${escapeHtml(upload.percent || 0)}%`}</div>`
        : '';
    const add = !busy && photos.length < PHOTO_MAX_PER_ITEM
        ? `<label class="btn btn-outline-primary so-btn so-photo-add">Foto rak<input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" class="so-photo-file" data-so-photo-input="${id}"></label>`
        : '';
    const failed = upload && !busy && upload.error
        ? `<div class="so-photo-failed">${escapeHtml(upload.error)}${upload.file ? ` <button type="button" class="btn btn-sm btn-outline-danger so-btn" data-so-photo-retry="${id}">Coba lagi</button>` : ''}</div>`
        : '';
    return `<div class="so-photo-list">${thumbs}${progress}${add}</div>
        ${failed}
        <div class="so-status is-error" data-so-photo-msg="${id}">${escapeHtml(photoMessages.get(item.id) || '')}</div>`;
}

function renderPhotos(item) {
    const box = document.querySelector(`${rootSel()} [data-so-photos="${CSS.escape(String(item.id))}"]`);
    if (box) box.innerHTML = photosHtml(item);
}

function setPhotoMessage(itemId, text) {
    const item = findItem(itemId);
    if (item) {
        if (text) photoMessages.set(item.id, text); else photoMessages.delete(item.id);
    }
    const node = document.querySelector(`${rootSel()} [data-so-photo-msg="${CSS.escape(String(itemId))}"]`);
    if (node) node.textContent = text || '';
}

// Multipart upload with progress. Resolves { ok, status, data }; never rejects.
function sendPhoto(sessionId, itemId, file, onProgress) {
    return new Promise((resolve) => {
        const token = typeof window.getAuthToken === 'function' ? window.getAuthToken() : null;
        const xhr = new XMLHttpRequest();
        xhr.open('POST', ctx.apiBase + `/sessions/${encodeURIComponent(sessionId)}/items/${encodeURIComponent(itemId)}/photos`);
        xhr.setRequestHeader('Authorization', `Bearer ${token}`);
        // A stalled upload ends as a retryable failure ("Coba lagi") instead of blocking "Kirim".
        xhr.timeout = 120000;
        xhr.upload.onprogress = (event) => {
            if (event.lengthComputable && event.total > 0) onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
        };
        xhr.onload = () => {
            let data = null;
            try { data = JSON.parse(xhr.responseText); } catch (_e) { data = null; }
            resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data });
        };
        xhr.onerror = () => resolve({ ok: false, status: 0, data: null });
        xhr.onabort = xhr.onerror;
        xhr.ontimeout = xhr.onerror;
        const form = new FormData();
        form.append('photo', file, file.name || 'foto-rak.jpg');
        xhr.send(form);
    });
}

function uploadPhoto(itemId, file) {
    const item = findItem(itemId);
    if (!item || !session) return;
    const owner = session;
    const current = photoUploads.get(item.id);
    if (current && current.active) return;
    if (itemPhotos(item).length >= PHOTO_MAX_PER_ITEM) { setPhotoMessage(item.id, PHOTO_LIMIT_MESSAGE); return; }
    const problem = photoFileProblem(file);
    if (problem) {
        photoUploads.delete(item.id);
        photoMessages.set(item.id, problem);
        renderPhotos(item);
        return;
    }
    const state = { percent: 0, error: '', file, active: true, preparing: true };
    photoUploads.set(item.id, state);
    photoMessages.delete(item.id);
    renderPhotos(item);
    const showProgress = (percent) => {
        state.percent = percent;
        const node = document.querySelector(`${rootSel()} [data-so-photo-progress="${CSS.escape(String(item.id))}"]`);
        if (node && session === owner) node.textContent = `Mengunggah ${percent}%`;
    };
    // The phone shrinks the photo first (a retry reuses the shrunk file); the server writes the final picture.
    const run = shrinkPhoto(file).then((small) => {
        state.file = small;
        state.preparing = false;
        showProgress(0);
        return sendPhoto(owner.id, item.id, small, showProgress);
    });
    pendingUploads.add(run);
    updateProgress();
    run.then((res) => {
        pendingUploads.delete(run);
        state.active = false;
        if (session !== owner) return;
        if (res.ok && res.data && res.data.data) {
            const saved = res.data.data;
            item.photos = [...itemPhotos(item), { id: saved.id, uploaded_at: saved.uploaded_at }];
            photoUploads.delete(item.id);
            renderPhotos(item);
            updateProgress();
            // A count or a "Tidak ditemukan" that waited for its photo is saved now.
            if (cardValue(item.id, 'data-so-qty').trim() !== '' && unsavedItemIds().includes(Number(item.id))) {
                notFoundWaiting.delete(item.id);
                saveStockOpnameItem(item.id);
            } else if (notFoundWaiting.has(item.id)) {
                notFoundWaiting.delete(item.id);
                markStockOpnameNotFound(item.id);
            }
            return;
        }
        // Network or server trouble can be retried with the same file; a refused file needs a new photo.
        const retry = res.status === 0 || res.status >= 500;
        state.error = errorText(res, retry ? PHOTO_FAILED_MESSAGE : PHOTO_UNREADABLE_MESSAGE);
        if (!retry) state.file = null;
        renderPhotos(item);
        updateProgress();
    });
}

function retryPhoto(itemId) {
    const item = findItem(itemId);
    const upload = item && photoUploads.get(item.id);
    if (!upload || upload.active || !upload.file) return;
    uploadPhoto(item.id, upload.file);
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
        <div class="so-photos" data-so-photos="${escapeHtml(item.id)}">${photosHtml(item)}</div>
        <input type="text" class="form-control so-note" data-so-note="${escapeHtml(item.id)}" maxlength="1000" value="${escapeHtml(noteValue)}" placeholder="Catatan (opsional)" aria-label="Catatan ${escapeHtml(item.name || '')}">
        ${splitHtml(item)}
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
    if (submit) submit.disabled = submitting || total === 0 || counted !== total || pendingUploads.size > 0;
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
    // The draft rows stay (they equal the saved split now); the error line is cleared.
    item.expiry_split = (body.expiry_split || []).map((row) => ({
        quantity: row.quantity, expiry_month: row.expiry_month, batch_number: row.batch_number
    }));
    setSplitError(item.id, '');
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
    const rows = splitRows(item);
    const problem = splitProblem(rows, raw);
    setSplitError(itemId, problem);
    if (problem) {
        // Not sent: the rows must add up to the count typed on this card.
        setStatus(itemId, 'Belum tersimpan', 'is-error');
        return;
    }
    if (!hasPhoto(item)) {
        // Not sent: a count needs a shelf photo first. The typed value stays a draft (unsaved).
        setPhotoMessage(itemId, PHOTO_REQUIRED_MESSAGE);
        setStatus(itemId, 'Belum tersimpan', 'is-error');
        return;
    }
    await putItem(itemId, { counted_qty: raw, note, expiry_split: splitPayload(rows) });
}

export async function markStockOpnameNotFound(itemId) {
    const item = findItem(itemId);
    // Not found = 0, so a split cannot add up to it: the rows must be removed first.
    if (item && filledSplitRows(splitRows(item)).length > 0) {
        setSplitError(itemId, SPLIT_SUM_MESSAGE);
        setStatus(itemId, 'Belum tersimpan', 'is-error');
        return;
    }
    if (item && !hasPhoto(item)) {
        notFoundWaiting.add(item.id);
        setPhotoMessage(itemId, PHOTO_REQUIRED_MESSAGE);
        setStatus(itemId, 'Belum tersimpan', 'is-error');
        return;
    }
    const note = cardValue(itemId, 'data-so-note').trim();
    await putItem(itemId, { not_found: true, note, expiry_split: [] });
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
    splitDrafts.clear();
    splitOpen.clear();
    splitErrors.clear();
    photoUploads.clear();
    photoMessages.clear();
    // Uploads of the session shown before belong to it: they no longer block "Kirim" here.
    pendingUploads.clear();
    notFoundWaiting.clear();
    photoThumbs.clear();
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
        if (splitKey(splitRows(item)) !== splitKey(savedSplitRows(item))) return true;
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
        const item = findItem(id);
        if (item) {
            const qtyText = qtyDrafts.has(id) ? String(qtyDrafts.get(id)).trim() : savedQtyText(item);
            const problem = item.not_found && filledSplitRows(splitRows(item)).length > 0
                ? SPLIT_SUM_MESSAGE
                : splitProblem(splitRows(item), qtyText);
            if (problem) setSplitError(id, problem);
            if (!hasPhoto(item)) setPhotoMessage(id, PHOTO_REQUIRED_MESSAGE);
        }
        if (!(rowState.get(id) || {}).error) setStatus(id, 'Belum tersimpan', 'is-error');
    }
    const first = Array.from(document.querySelectorAll(`${rootSel()} [data-so-item]`))
        .find((card) => ids.includes(Number(card.dataset.soItem)));
    if (first) first.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

export async function submitStockOpnameSession() {
    if (!session || submitting) return;
    if (pendingUploads.size > 0) {
        showMessage(UPLOADING_MESSAGE, 'warning');
        return;
    }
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
        // A photo picked while the saves were finishing: wait for it instead of sending.
        if (pendingUploads.size > 0) {
            showMessage(UPLOADING_MESSAGE, 'warning');
            return;
        }
        const res = await opnameFetch(`/sessions/${encodeURIComponent(sessionId)}/submit`, { method: 'POST' });
        if (!res.ok) {
            showMessage(errorText(res, 'Gagal mengirim hitungan'), 'danger');
            return;
        }
        const done = ctx;
        session = null;
        photoThumbs.clear();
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

async function removePhoto(itemId, photoId) {
    const item = findItem(itemId);
    if (!item || !session) return;
    if (!window.confirm('Hapus foto ini?')) return;
    const owner = session;
    let res;
    try {
        res = await opnameFetch(`/sessions/${encodeURIComponent(owner.id)}/items/${encodeURIComponent(item.id)}/photos/${encodeURIComponent(photoId)}`, {
            method: 'DELETE'
        });
    } catch (_e) {
        res = { ok: false, status: 0, data: null };
    }
    if (session !== owner) return;
    if (!res.ok) {
        setPhotoMessage(item.id, errorText(res, 'Gagal menghapus foto'));
        return;
    }
    item.photos = itemPhotos(item).filter((photo) => String(photo.id) !== String(photoId));
    photoThumbs.forget(photoUrl(photoId));
    photoMessages.delete(item.id);
    renderPhotos(item);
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
        const splitToggle = event.target.closest('[data-so-split-toggle]');
        if (splitToggle) { toggleSplit(splitToggle.dataset.soSplitToggle); return; }
        const splitAdd = event.target.closest('[data-so-split-add]');
        if (splitAdd) { addSplitRow(splitAdd.dataset.soSplitAdd); return; }
        const splitRemove = event.target.closest('[data-so-split-remove]');
        if (splitRemove) { removeSplitRow(splitRemove.dataset.soSplitItem, Number(splitRemove.dataset.soSplitIdx)); return; }
        const photoRemove = event.target.closest('[data-so-photo-remove]');
        if (photoRemove) { removePhoto(photoRemove.dataset.soPhotoRemove, photoRemove.dataset.soPhotoId); return; }
        const photoRetry = event.target.closest('[data-so-photo-retry]');
        if (photoRetry) { retryPhoto(photoRetry.dataset.soPhotoRetry); return; }
        if (event.target.closest('#' + ctx.prefix + 'back')) {
            const current = ctx;
            session = null;
            photoThumbs.clear();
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
            // A typed count replaces a "Tidak ditemukan" that was waiting for its photo.
            if (qty.value.trim() !== '') notFoundWaiting.delete(Number(qty.dataset.soQty));
            setFieldError(qty.dataset.soQty, '');
            return;
        }
        const noteInput = event.target.closest('[data-so-note]');
        if (noteInput) {
            noteDrafts.set(Number(noteInput.dataset.soNote), noteInput.value);
            return;
        }
        const splitField = event.target.closest('[data-so-split-field]');
        if (splitField) { updateSplitField(splitField); return; }
        if (event.target.id === ctx.prefix + 'search') renderItems();
    });
    // "change" fires when the field is left, so each card saves as soon as the count is entered.
    root.addEventListener('change', (event) => {
        const photoInput = event.target.closest('[data-so-photo-input]');
        if (photoInput) {
            const file = photoInput.files && photoInput.files[0];
            const itemId = photoInput.dataset.soPhotoInput;
            photoInput.value = '';
            if (file) uploadPhoto(itemId, file);
            return;
        }
        const qty = event.target.closest('[data-so-qty]');
        if (qty) { saveStockOpnameItem(qty.dataset.soQty); return; }
        const splitField = event.target.closest('[data-so-split-field]');
        if (splitField) {
            const changed = updateSplitField(splitField);
            if (changed) saveAfterSplitChange(changed);
            return;
        }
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
    photoThumbs.clear();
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
    photoThumbs.clear();
}

window.initStockOpnamePage = initStockOpnamePage;
window.openStockOpnameSession = openStockOpnameSession;
window.saveStockOpnameItem = saveStockOpnameItem;
window.markStockOpnameNotFound = markStockOpnameNotFound;
window.submitStockOpnameSession = submitStockOpnameSession;
// Audit Obat (drug-audit-opname.js) reaches these through the feature loader, never by import.
window.startDoctorStockCount = startDoctorStockCount;
window.endDoctorStockCount = endDoctorStockCount;
