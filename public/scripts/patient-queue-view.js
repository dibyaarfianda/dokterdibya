// Shared by the patient portal and the Staff patient-view preview.
(function(root, factory) {
    const api = factory();
    if (typeof module === "object" && module.exports) module.exports = api;
    if (root) root.PatientQueueView = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
"use strict";
const STATUS_LABELS = {
    menunggu: 'Belum Datang', anamnesa: 'Pasien Hadir', diperiksa: 'Sedang Diperiksa',
    selesai_periksa: 'Selesai Periksa', lunas: 'Lunas', dilayani: 'Sedang Dilayani', selesai: 'Selesai'
};

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}

function renderDoctorStatusHtml(settings = {}) {
    const state = settings.is_on_break ? 'break' : (settings.doctor_arrived ? 'arrived' : 'waiting');
    const labels = { waiting: 'dr. Dibya belum datang', arrived: 'dr. Dibya sudah datang', break: 'dr. Dibya sedang istirahat' };
    const symbols = { waiting: '◷', arrived: '✓', break: 'Ⅱ' };
    return `<span class="patient-doctor-status patient-doctor-status--${state}" role="status"><span aria-hidden="true">${symbols[state]}</span>${labels[state]}</span>`;
}

// A walk-in has no session or slot; the public queue carries no id, so the viewer's own
// walk-in row is the one whose name is not masked.
function isMyBooking(item, myBooking) {
    if (myBooking && myBooking.session == null) {
        return Boolean(item.is_walk_in) && !/\*\*\*$/.test(String(item.masked_name || ''));
    }
    return Boolean(myBooking) && !item.is_walk_in && String(item.session) === String(myBooking.session)
        && String(item.slot_number) === String(myBooking.slot_number);
}

// Walk-ins queue after every scheduled session.
function sessionRank(item) {
    return item.is_walk_in ? Infinity : Number(item.session);
}

// A waiting row carries estimated_call_time ("HH.MM"), recalculated by the server from the
// day's exam durations; other rows show their slot time.
function renderQueueRow(item, mine) {
    const status = Object.hasOwn(STATUS_LABELS, item.queue_status) ? item.queue_status : 'menunggu';
    return `<div class="queue-row status-${status}${mine ? ' is-mine' : ''}">
                <div class="slot-num">${escapeHtml(item.is_walk_in ? (item.queue_position ?? '') : item.slot_number)}</div>
                <div class="queue-info"><div class="queue-name">${escapeHtml(item.masked_name || 'Pasien')}</div>
                <div class="queue-time"><i class="fa fa-clock-o" style="font-size:10px;margin-right:3px;"></i>${escapeHtml(item.estimated_call_time ? 'Perkiraan dipanggil ' + item.estimated_call_time : (item.is_walk_in ? 'Walk-in' : (item.slot_time || '-')))}</div></div>
                <span class="queue-status-badge badge-${status}">${STATUS_LABELS[status]}</span></div>`;
}

const SERVING_STATUSES = new Set(['diperiksa', 'dilayani']);
const FINISHED_STATUSES = new Set(['selesai_periksa', 'lunas', 'selesai']);

// Collapsed view starts at the patient being examined; if nobody is, at the first
// patient not yet finished. The window shifts up so it always holds `count` rows.
function collapsedWindowStart(items, count) {
    let start = items.findIndex(item => SERVING_STATUSES.has(item.queue_status));
    if (start < 0) start = items.findIndex(item => !FINISHED_STATUSES.has(item.queue_status));
    if (start < 0) start = items.length;
    return Math.max(0, Math.min(start, items.length - count));
}

// options.collapsible: show `previewCount` patients from the one being served, plus the viewer's own
// booking (myBooking: {session, slot_number}); `expanded` shows the full list.
function renderPatientQueueHtml(data = [], { visible = true, myBooking = null, collapsible = false, expanded = false, previewCount = 5 } = {}) {
    if (!visible) return '<div class="state-card"><i class="fa fa-eye-slash"></i><p>Antrian belum dibuka hari ini.<br><small>Silakan coba beberapa saat lagi.</small></p></div>';
    if (!Array.isArray(data) || !data.length) return '<div class="state-card"><i class="fa fa-calendar-times"></i><p>Tidak ada antrian hari ini.<br>Klinik mungkin sedang tidak buka.</p></div>';
    const ordered = data.map((item, order) => ({ item, order, mine: isMyBooking(item, myBooking) }))
        .sort((a, b) => (sessionRank(a.item) - sessionRank(b.item)) || (a.order - b.order));
    const canCollapse = collapsible && ordered.length > previewCount;
    const windowStart = canCollapse ? collapsedWindowStart(ordered.map(entry => entry.item), previewCount) : 0;
    const shown = canCollapse && !expanded
        ? ordered.filter((entry, index) => (index >= windowStart && index < windowStart + previewCount) || entry.mine)
        : ordered;
    let html = '';
    let lastSession = null;
    let lastIndex = -1;
    for (const entry of shown) {
        const index = ordered.indexOf(entry);
        if (index > lastIndex + 1) html += '<div class="queue-gap" aria-hidden="true">&middot;&middot;&middot;</div>';
        if (entry.item.session !== lastSession) {
            html += `<div class="session-label"><i class="fa fa-clock-o"></i> ${entry.item.is_walk_in ? 'Walk-in' : 'Sesi ' + escapeHtml(entry.item.session_label)}</div>`;
            lastSession = entry.item.session;
        }
        html += renderQueueRow(entry.item, entry.mine);
        lastIndex = index;
    }
    if (canCollapse) {
        html += expanded
            ? '<button type="button" class="queue-toggle" data-queue-toggle aria-expanded="true">Ringkas daftar <i class="fa fa-chevron-up"></i></button>'
            : `<button type="button" class="queue-toggle" data-queue-toggle aria-expanded="false">Lihat semua (${ordered.length} pasien) <i class="fa fa-chevron-down"></i></button>`;
    }
    return html;
}

return Object.freeze({ renderPatientQueueHtml, renderDoctorStatusHtml });
});
