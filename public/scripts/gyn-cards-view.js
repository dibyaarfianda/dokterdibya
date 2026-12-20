/**
 * Gyn cards (non-pregnant patients): Kontrol berikutnya, Siklus haid, Hasil USG ginekologi, and (stage 2)
 * Skrining leher rahim, KB, Vaksin HPV. A staff note is never part of the data and never drawn.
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

// 'YYYY-MM-DD' -> 'Januari 2027' (dates ahead and month-only entries).
export function formatMonth(ymd) {
    const p = parts(ymd);
    return p ? `${MONTHS[p.m - 1]} ${p.y}` : '';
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

// Kontrol after a pregnancy ended or an operation; "lanjutan" never names how the pregnancy ended.
const EVENT_KONTROL_TITLES = {
    pasca_salin: ['Kontrol pasca salin', 'Sudah waktunya kontrol pasca salin'],
    pasca_operasi: ['Kontrol pasca operasi', 'Sudah waktunya kontrol pasca operasi'],
    lanjutan: ['Kontrol lanjutan', 'Sudah waktunya kontrol']
};
const PILL_ALARM_URL = '/jadwal-vitamin.html?tambah=pil-kb';

function eventTitles(kontrol) {
    const reason = kontrol && typeof kontrol.reason === 'string' ? kontrol.reason : '';
    return Object.prototype.hasOwnProperty.call(EVENT_KONTROL_TITLES, reason) ? EVENT_KONTROL_TITLES[reason] : null;
}

function kontrolTitle(kontrol) {
    const titles = eventTitles(kontrol);
    if (titles) return kontrol.state === 'overdue' ? titles[1] : titles[0];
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

/** Beranda entries: Kontrol, USG and the stage 2 cards are compact lines, the cycle is a card (`card: true`). */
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
    healthHomeLines(data).forEach((line) => lines.push({ ...line, action: seeAction }));
    return lines;
}

// ---- Stage 2: Skrining leher rahim, KB, Vaksin HPV ----

function isDue(d) {
    return Boolean(d && d.date && (d.state === 'upcoming' || d.state === 'overdue'));
}

function aheadText(d) {
    return `± ${formatMonth(d.date)}`;
}

function familyName(family) {
    if (family === 'iud') return 'IUD';
    if (family === 'implan') return 'Implan';
    return null;
}

// The earlier of the IUD check and the end of the device life.
function kbDue(kb) {
    const list = [];
    if (isDue(kb.check)) list.push({ kind: 'check', due: kb.check });
    if (isDue(kb.life)) list.push({ kind: 'life', due: kb.life });
    list.sort((a, b) => (a.due.date < b.due.date ? -1 : a.due.date > b.due.date ? 1 : 0));
    return list[0] || null;
}

// One Beranda line per card that has a date ahead or is overdue (none while the schedule is unapproved).
function healthHomeLines(data) {
    const lines = [];
    const screening = data.screening;
    if (screening && isDue(screening.next)) {
        const text = screening.next.state === 'overdue' ? 'Sudah waktunya skrining' : aheadText(screening.next);
        lines.push({ id: 'skrining', title: `Skrining leher rahim · ${text}`, desc: '' });
    }
    const kb = data.kb;
    const first = kb && kb.device ? kbDue(kb) : null;
    if (first) {
        let text;
        if (first.kind === 'check') text = first.due.state === 'overdue' ? 'Sudah waktunya kontrol USG IUD' : `kontrol USG ${aheadText(first.due)}`;
        else text = first.due.state === 'overdue' ? 'Masa pakai sudah habis' : `masa pakai sampai ${aheadText(first.due)}`;
        lines.push({ id: 'kb', title: `KB · ${text}`, desc: '' });
    }
    const hpv = data.hpv;
    if (hpv && !hpv.complete && isDue(hpv.next) && hpv.next.dose_no) {
        const text = hpv.next.state === 'overdue'
            ? `Dosis ${hpv.next.dose_no} sudah waktunya`
            : `dosis ${hpv.next.dose_no} ${aheadText(hpv.next)}`;
        lines.push({ id: 'hpv', title: `Vaksin HPV · ${text}`, desc: '' });
    }
    return lines;
}

function eventDateText(view) {
    return view.date_precision === 'month' ? formatMonth(view.date) : formatDate(view.date);
}

function sourceText(view) {
    if (view.source === 'staff') return ['Klinik Privat', view.mr_id].filter(filled).join(', ');
    return ['Menurut pasien', view.place].filter(filled).join(', ');
}

// "Ubah" / "Hapus" only on the patient's own entries; staff rows get no buttons.
function ownButtons(view) {
    if (!view || view.source !== 'patient' || !filled(view.id)) return '';
    return '<div class="gyn-row">'
        + `<button type="button" class="gyn-btn gyn-btn-plain" data-health-edit="${esc(view.id)}">Ubah</button>`
        + `<button type="button" class="gyn-btn gyn-btn-plain" data-health-delete="${esc(view.id)}">Hapus</button></div>`;
}

function healthCard(group, title, body, overdue, linkAttrs) {
    let html = body;
    if (overdue) html += link(linkAttrs, BOOKING_URL, 'Booking');
    html += `<div><button type="button" class="gyn-btn" data-health-add="${esc(group)}">Tambah riwayat</button></div>`
        + '<div data-health-form-slot></div>';
    return `<section class="gyn-card" data-health-card="${esc(group)}"><div class="gyn-kicker">${esc(title)}</div>${html}</section>`;
}

function screeningHtml(screening, linkAttrs) {
    if (!screening) return '';
    const latest = screening.latest;
    if (!latest) {
        if (!screening.empty) return '';
        return healthCard('skrining_serviks', 'Skrining leher rahim',
            '<div class="gyn-text">Belum ada catatan skrining leher rahim</div>', false, linkAttrs);
    }
    const head = [latest.method_label, eventDateText(latest), latest.result_label].filter(filled).join(' · ');
    let body = `<div class="gyn-value">${esc(head)}</div><div class="gyn-meta">${esc(sourceText(latest))}</div>`;
    if (filled(screening.advice)) body += `<div class="gyn-text">${esc(screening.advice)}</div>`;
    const next = isDue(screening.next) ? screening.next : null;
    if (next) {
        body += next.state === 'overdue'
            ? '<div class="gyn-text gyn-due">Sudah waktunya skrining</div>'
            : `<div class="gyn-text">Skrining berikutnya ${esc(aheadText(next))}</div>`;
    }
    body += ownButtons(latest);
    return healthCard('skrining_serviks', 'Skrining leher rahim', body, Boolean(next && next.state === 'overdue'), linkAttrs);
}

function kbHtml(kb, linkAttrs) {
    if (!kb) return '';
    let body = '';
    let overdue = false;
    if (kb.device) {
        const device = kb.device;
        const name = device.device_label || familyName(kb.family) || 'Alat KB';
        body += `<div class="gyn-value">${esc(`${name} · dipasang ${eventDateText(device)}`)}</div>`
            + `<div class="gyn-meta">${esc(sourceText(device))}</div>`;
        if (isDue(kb.check)) {
            if (kb.check.state === 'overdue') { overdue = true; body += '<div class="gyn-text gyn-due">Sudah waktunya kontrol USG IUD</div>'; }
            else body += `<div class="gyn-text">Kontrol USG berikutnya ${esc(aheadText(kb.check))}</div>`;
        }
        if (isDue(kb.life)) {
            if (kb.life.state === 'overdue') { overdue = true; body += '<div class="gyn-text gyn-due">Masa pakai sudah habis</div>'; }
            else body += `<div class="gyn-text">Masa pakai sampai ${esc(aheadText(kb.life))}</div>`;
        }
        body += ownButtons(device);
    } else if (kb.removed) {
        const name = familyName(kb.family) || 'Alat KB';
        body += `<div class="gyn-value">${esc(`${name} dilepas ${eventDateText(kb.removed)}`)}</div>`
            + `<div class="gyn-meta">${esc(sourceText(kb.removed))}</div>`;
        body += ownButtons(kb.removed);
    } else if (kb.pill_alarm) {
        body += '<div class="gyn-value">Pil KB</div>'
            + '<div class="gyn-text">Minum pada jam yang sama setiap hari</div>'
            + link(linkAttrs, PILL_ALARM_URL, 'Atur alarm minum pil');
    } else if (kb.missing_date) {
        const name = familyName(kb.family);
        if (name) body += `<div class="gyn-value">${esc(name)}</div>`;
        body += '<div class="gyn-text">Tanggal pemasangan belum tercatat</div>';
    } else {
        return '';
    }
    return healthCard('kb', 'KB', body, overdue, linkAttrs);
}

function hpvHtml(hpv, linkAttrs) {
    if (!hpv) return '';
    const doses = Array.isArray(hpv.doses) ? hpv.doses : [];
    if (!doses.length && !hpv.empty) return '';
    let body = '';
    if (!doses.length) body += '<div class="gyn-text">Belum ada catatan vaksin HPV</div>';
    doses.forEach((dose) => {
        const where = dose.source === 'staff' ? 'Klinik Privat' : 'Menurut pasien';
        body += `<div class="gyn-text">${esc(`Dosis ${dose.dose_no} · ${eventDateText(dose)} (${where})`)}</div>`;
        if (dose.source === 'patient' && filled(dose.place)) body += `<div class="gyn-meta">${esc(dose.place)}</div>`;
        body += ownButtons(dose);
    });
    let overdue = false;
    if (hpv.complete) {
        body += '<div class="gyn-text">Vaksinasi HPV lengkap</div>';
    } else if (isDue(hpv.next) && hpv.next.dose_no) {
        if (hpv.next.state === 'overdue') {
            overdue = true;
            body += `<div class="gyn-text gyn-due">${esc(`Dosis ${hpv.next.dose_no} sudah waktunya`)}</div>`;
        } else {
            body += `<div class="gyn-text">${esc(`Dosis ${hpv.next.dose_no} diperkirakan ${aheadText(hpv.next)}`)}</div>`;
        }
    }
    return healthCard('hpv_dosis', 'Vaksin HPV', body, overdue, linkAttrs);
}

/** Stage 2 cards; nothing for a key the server did not send (older server) or sent as null. */
export function renderHealthCards(data, { linkAttrs } = {}) {
    if (!data) return '';
    return screeningHtml(data.screening, linkAttrs) + kbHtml(data.kb, linkAttrs) + hpvHtml(data.hpv, linkAttrs);
}

const ADD_NAMES = { screening: ['skrining_serviks', 'skrining leher rahim'], kb: ['kb', 'KB'], hpv: ['hpv_dosis', 'vaksin HPV'] };

/**
 * One row of "Tambah riwayat <name>" buttons for each stage 2 card the server sent as null, so a patient
 * can always record (kesehatan-saya.html only; Beranda follows its own rules). A missing key (older server) adds nothing.
 */
export function addHistoryRow(data) {
    if (!data || !data.available) return '';
    const buttons = Object.keys(ADD_NAMES).filter((key) => data[key] === null).map((key) => {
        const [group, name] = ADD_NAMES[key];
        return `<button type="button" class="gyn-btn" data-health-add="${esc(group)}">${esc(`Tambah riwayat ${name}`)}</button>`;
    });
    if (!buttons.length) return '';
    // No KB card: the pill alarm is still one tap away.
    if (data.kb === null) buttons.push(`<a class="gyn-btn" href="${esc(PILL_ALARM_URL)}">Alarm minum pil KB</a>`);
    return `<section class="gyn-health-add" data-health-card="tambah"><div class="gyn-row">${buttons.join('')}</div>`
        + '<div data-health-form-slot></div></section>';
}

/** Every recorded entry of the stage 2 cards by id (for "Ubah"), with its card group. */
export function healthEntries(data) {
    const map = {};
    const add = (view, group) => { if (view && filled(view.id)) map[String(view.id)] = { group, event: view }; };
    if (data && data.screening) add(data.screening.latest, 'skrining_serviks');
    if (data && data.kb) { add(data.kb.device, 'kb'); add(data.kb.removed, 'kb'); }
    if (data && data.hpv && Array.isArray(data.hpv.doses)) data.hpv.doses.forEach((d) => add(d, 'hpv_dosis'));
    return map;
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
    if (eventTitles(kontrol) && kontrol.state === 'upcoming') body += '<div class="gyn-meta">Disarankan paling lambat tanggal ini</div>';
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
        + cycleCard(data.cycle, linkAttrs, today || todayLocal()) + usgCards(data.usg, linkAttrs)
        + renderHealthCards(data, { linkAttrs }) + addHistoryRow(data);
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
