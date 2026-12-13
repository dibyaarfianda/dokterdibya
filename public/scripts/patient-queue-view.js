// Patient queue list, used by antrian.html and the Beranda panel.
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

function sortQueue(data) {
    return (Array.isArray(data) ? data : []).map((item, order) => ({ item, order }))
        .sort((a, b) => (sessionRank(a.item) - sessionRank(b.item)) || (a.order - b.order))
        .map(entry => entry.item);
}

// Beranda panel: where the viewer stands. "Ahead" = every unfinished patient of the day before
// her, earlier sessions included; a walk-in uses the server's patients_ahead.
// waiting = she has not arrived yet (the "Datang saat tersisa 2 antrian" line applies).
function homeProgress(data, myBooking) {
    const items = sortQueue(data);
    const index = items.findIndex(item => isMyBooking(item, myBooking));
    if (index < 0) return { text: '', waiting: true };
    const mine = items[index];
    if (FINISHED_STATUSES.has(mine.queue_status)) return { text: 'Pemeriksaan Anda sudah selesai', waiting: false };
    if (SERVING_STATUSES.has(mine.queue_status)) return { text: 'Anda sedang diperiksa', waiting: false };
    const ahead = mine.is_walk_in && typeof mine.patients_ahead === 'number'
        ? mine.patients_ahead
        : items.slice(0, index).filter(item => !FINISHED_STATUSES.has(item.queue_status)).length;
    const time = mine.estimated_call_time || mine.slot_time;
    return {
        text: (ahead ? `${ahead} pasien lagi sebelum Anda` : 'Giliran Anda berikutnya')
            + (time ? ` \u00b7 ${mine.estimated_call_time ? 'perkiraan dipanggil' : 'jadwal'} ${time}` : ''),
        waiting: mine.queue_status !== 'anamnesa'
    };
}

function homeBoxTime(item) {
    if (SERVING_STATUSES.has(item.queue_status)) return 'Diperiksa';
    if (FINISHED_STATUSES.has(item.queue_status)) return 'Selesai';
    return item.estimated_call_time ? '\u00b1 ' + item.estimated_call_time : (item.slot_time || 'Menunggu');
}

// Clock time in WIB (UTC+7, no daylight saving) as "HH:MM", whatever the phone's time zone.
function wibTime() {
    return new Date(Date.now() + 7 * 3600000).toISOString().slice(11, 16);
}

// Beranda panel: `count` boxes from the patient being examined; the viewer's own box is always
// one of them. Breaks that are over (endTime <= now, "HH:MM") are left out.
function renderHomeQueueHtml(data, myBooking, { breaks = [], onBreak = false, now = wibTime(), renderBreak = () => '', count = 4 } = {}) {
    const items = sortQueue(data);
    const start = collapsedWindowStart(items, count);
    const mine = items.findIndex(item => isMyBooking(item, myBooking));
    const shown = items.map((item, index) => index).slice(start, start + count);
    if (mine >= 0 && !shown.includes(mine)) {
        if (shown.length >= count) shown.pop();
        shown.push(mine);
        shown.sort((a, b) => a - b);
    }
    const rows = shown.map(index => ({ item: items[index], mine: index === mine }));
    for (const rest of [...breaks].sort((a, b) => a.startTime.localeCompare(b.startTime))) {
        if (!onBreak && rest.endTime <= now) continue;
        const at = rows.findIndex(row => row.item && row.item.slot_time >= rest.startTime);
        rows.splice(at < 0 ? rows.length : at, 0, { rest });
    }
    return rows.map(row => {
        if (row.rest) return renderBreak(row.rest, onBreak);
        const item = row.item;
        return `<div class="live-queue-item${row.mine ? ' is-mine' : ''}${SERVING_STATUSES.has(item.queue_status) ? ' is-serving' : ''}">`
            + `<div class="live-queue-number">${escapeHtml(item.slot_number || item.queue_position || '-')}</div>`
            + `<div class="live-queue-name">${row.mine ? 'Anda' : escapeHtml(item.masked_name || 'Pasien')}</div>`
            + `<div class="live-queue-time">${escapeHtml(homeBoxTime(item))}</div></div>`;
    }).join('');
}

return Object.freeze({ renderPatientQueueHtml, renderDoctorStatusHtml, homeProgress, renderHomeQueueHtml });
});
