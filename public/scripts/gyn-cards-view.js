/**
 * Gyn cards (non-pregnant patients): Kontrol berikutnya, Siklus haid, Hasil USG ginekologi.
 * Data: GET /api/patient/gyn-cards. Styles: /styles/gyn-cards.css (.gyn-cards).
 * No imports: the module is loaded by Beranda, by kesehatan-saya.html and by unit tests.
 */

// Pattern notes of the cycle card stay hidden until dr. Dibya approves the texts.
export const APPROVED_STATIC_CONTENT = false;

const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const PAGE_URL = '/kesehatan-saya.html';
const BOOKING_URL = '/booking-klinik.html';
const CALENDAR_URL = '/fertility-calendar.html';
const ALBUM_URL = '/album-usg.html';
const SAVE_URL = '/api/fertility-calendar';
const INVITATION = 'Catat hari pertama haid terakhir Anda';

function esc(value) {
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function parts(ymd) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
    if (!match || !MONTHS[Number(match[2]) - 1]) return null;
    return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

// 'YYYY-MM-DD' -> '9 Januari 2027' from the parts (never new Date('YYYY-MM-DD')).
export function formatDate(ymd) {
    const p = parts(ymd);
    return p ? `${p.d} ${MONTHS[p.m - 1]} ${p.y}` : '';
}

// 'YYYY-MM-DD' -> 'Sabtu, 9 Januari 2027'.
export function formatDayDate(ymd) {
    const p = parts(ymd);
    if (!p) return '';
    const day = DAYS[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()];
    return `${day}, ${formatDate(ymd)}`;
}

function todayLocal() {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

function filled(value) {
    return value !== null && value !== undefined && String(value).trim() !== '';
}

function dayText(kontrol) {
    if (kontrol.state === 'booked') {
        const when = formatDate(kontrol.booking_date);
        return when ? `Sudah booking: ${when}` : 'Sudah booking';
    }
    if (kontrol.state === 'upcoming') return Number(kontrol.days) === 0 ? 'Hari ini' : `${kontrol.days} hari lagi`;
    return '';
}

function kontrolTitle(kontrol) {
    return kontrol.state === 'overdue' ? 'Jadwal kontrol sudah lewat' : 'Kontrol berikutnya';
}

// Beranda shows the cycle as its own card (user decision 19 Dec 2026), tied to Kalender Kesuburan.
// Under 20 the patient logs the date on the card itself and never gets the calendar link.
function cycleHomeCard(cycle) {
    const details = [];
    let value = null;
    if (!cycle.source) {
        details.push(INVITATION);
    } else {
        if (Number(cycle.cycle_day) > 0) value = `Hari ke-${cycle.cycle_day}`;
        if (filled(cycle.last_period)) details.push(`Haid terakhir ${formatDate(cycle.last_period)}`);
        if (cycle.next_period) details.push(`Perkiraan haid berikutnya ± ${formatDate(cycle.next_period)}`);
        if (Number(cycle.average_days) > 0) details.push(`Rata-rata siklus ${cycle.average_days} hari`);
        if (cycle.source === 'clinic' && filled(cycle.source_date)) {
            details.push(`Menurut catatan klinik ${formatDate(cycle.source_date)}`);
        }
    }
    const log = cycle.can_log === 'inline';
    let action = null;
    if (cycle.can_log === 'page') action = { label: 'Kalender Kesuburan', href: CALENDAR_URL };
    else if (!log) action = { label: 'Lihat', href: PAGE_URL };
    return { id: 'cycle', card: true, title: 'Siklus haid', value, details, action, log };
}

/** 0 to 3 Beranda entries: Kontrol and USG are compact lines, the cycle is a card (`card: true`). */
export function homeLines(data) {
    if (!data || !data.available) return [];
    const lines = [];
    const seeAction = { label: 'Lihat', href: PAGE_URL };
    const kontrol = data.kontrol;
    if (kontrol && kontrol.date) {
        const text = dayText(kontrol);
        const booking = kontrol.state === 'upcoming' || kontrol.state === 'overdue';
        lines.push({
            id: 'kontrol',
            title: kontrolTitle(kontrol),
            desc: text ? `${formatDayDate(kontrol.date)} · ${text}` : formatDayDate(kontrol.date),
            action: booking ? { label: 'Booking', href: BOOKING_URL } : seeAction
        });
    }
    if (data.cycle) {
        lines.push(cycleHomeCard(data.cycle));
    }
    const latest = data.usg && data.usg.latest;
    if (latest) {
        lines.push({
            id: 'usg',
            title: 'Hasil USG terakhir',
            desc: [formatDate(latest.date), latest.location_label, latest.mr_id].filter(filled).join(' · '),
            action: seeAction
        });
    }
    return lines;
}

function attrs(linkAttrs, href) {
    return typeof linkAttrs === 'function' ? linkAttrs(href) : ` data-href="${esc(href)}"`;
}

function link(linkAttrs, href, text) {
    return `<a class="gyn-btn" href="${esc(href)}"${attrs(linkAttrs, href)}>${esc(text)}</a>`;
}

function card(title, body) {
    return `<section class="gyn-card"><div class="gyn-kicker">${esc(title)}</div>${body}</section>`;
}

function kontrolCard(kontrol, linkAttrs) {
    if (!kontrol || !kontrol.date) return '';
    const text = dayText(kontrol);
    let body = `<div class="gyn-value">${esc(formatDayDate(kontrol.date))}</div>`;
    if (text) body += `<div class="gyn-text">${esc(text)}</div>`;
    if (kontrol.state !== 'booked') body += link(linkAttrs, BOOKING_URL, 'Booking');
    return card(kontrolTitle(kontrol), body);
}

function cycleCard(cycle, linkAttrs, today) {
    if (!cycle) return '';
    let body = '';
    if (!cycle.source) {
        body += `<div class="gyn-text">${esc(INVITATION)}</div>`;
    } else {
        if (Number(cycle.cycle_day) > 0) body += `<div class="gyn-value">Hari ke-${esc(cycle.cycle_day)}</div>`;
        if (filled(cycle.last_period)) body += `<div class="gyn-text">Haid terakhir ${esc(formatDate(cycle.last_period))}</div>`;
        if (cycle.next_period) body += `<div class="gyn-text">Perkiraan haid berikutnya ± ${esc(formatDate(cycle.next_period))}</div>`;
        if (Number(cycle.average_days) > 0) body += `<div class="gyn-text">Rata-rata siklus ${esc(cycle.average_days)} hari</div>`;
        if (cycle.source === 'clinic' && filled(cycle.source_date)) {
            body += `<div class="gyn-meta">Menurut catatan klinik ${esc(formatDate(cycle.source_date))}</div>`;
        }
    }
    if (APPROVED_STATIC_CONTENT) {
        body += '<div class="gyn-note">Catatan pola haid menunggu persetujuan dokter.</div>';
    }
    if (cycle.can_log === 'inline') {
        body += '<div class="gyn-log"><label class="gyn-label" for="gyn-period-date">Hari pertama haid terakhir</label>'
            + `<input type="date" id="gyn-period-date" class="gyn-input" max="${esc(today)}">`
            + '<button type="button" class="gyn-btn" data-gyn-save>Simpan</button>'
            + '<div class="gyn-text" data-gyn-message></div></div>';
    } else if (cycle.can_log === 'page') {
        body += link(linkAttrs, CALENDAR_URL, 'Catat haid');
    }
    return card('Siklus haid', body);
}

function entryHtml(entry, title) {
    const head = [formatDate(entry.date), entry.location_label, entry.mr_id].filter(filled).map(esc).join(' · ');
    let body = `<div class="gyn-meta">${head}</div>`;
    if (filled(entry.kesan)) body += `<div class="gyn-text">${esc(entry.kesan)}</div>`;
    const rows = (entry.lines || []).map((line) => {
        let row = `<div class="gyn-line"><span class="gyn-line-label">${esc(line.label)}</span>`
            + `<span class="gyn-line-value">${esc(line.value)}</span>`;
        if (line.previous) {
            row += `<span class="gyn-prev">Sebelumnya: ${esc(line.previous.value)} (${esc(formatDate(line.previous.date))}, ${esc(line.previous.mr_id)})</span>`;
        }
        return `${row}</div>`;
    });
    body += rows.join('');
    return title ? card(title, body) : `<section class="gyn-card gyn-card-old">${body}</section>`;
}

function usgCards(usg, linkAttrs) {
    const history = usg && Array.isArray(usg.history) ? usg.history : [];
    const latest = usg && usg.latest;
    if (!latest && !history.length) return '';
    let html = latest ? entryHtml(latest, 'Hasil USG terakhir') : '';
    history.forEach((entry) => { html += entryHtml(entry, null); });
    return html + link(linkAttrs, ALBUM_URL, 'Lihat foto di Album USG');
}

/** Full cards for kesehatan-saya.html. Every value is escaped. */
export function renderPage(data, { linkAttrs, today } = {}) {
    if (!data || !data.available) return '';
    const inner = kontrolCard(data.kontrol, linkAttrs)
        + cycleCard(data.cycle, linkAttrs, today || todayLocal()) + usgCards(data.usg, linkAttrs);
    return inner ? `<div class="gyn-cards">${inner}</div>` : '';
}

/** Records the first day of the last period (inline cycle logging). `ok` and `success` carry the same value. */
export async function saveFirstPeriod(dateYmd, { token, fetchImpl, today } = {}) {
    const done = (ok, message) => ({ ok, success: ok, message });
    if (!parts(dateYmd)) return done(false, 'Tanggal belum diisi.');
    if (dateYmd > (today || todayLocal())) return done(false, 'Tanggal tidak boleh di masa depan.');
    if (!token) return done(false, 'Sesi berakhir. Silakan masuk lagi.');
    const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!doFetch) return done(false, 'Tidak dapat menyimpan saat ini.');
    try {
        const response = await doFetch(SAVE_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'Cache-Control': 'no-cache' },
            body: JSON.stringify({ period_start_date: dateYmd })
        });
        const result = await response.json();
        if (result && result.success) return done(true, 'Tersimpan.');
        return done(false, (result && result.message) || 'Gagal menyimpan.');
    } catch (error) {
        return done(false, 'Gagal menyimpan. Coba lagi.');
    }
}
