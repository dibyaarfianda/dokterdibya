// Beranda section "Kesehatan saya" (19 Dec 2026): Kontrol berikutnya, Hasil USG terakhir and the stage 2
// lines (skrining, KB, vaksin HPV: only with a date ahead or overdue) as compact lines, Siklus haid as its own card with a "Kalender Kesuburan" button (under 20: a date field and Simpan
// on the card instead), for a patient without an ongoing pregnancy. The server answers
// available:false for everyone else, so nothing is shown then. Loaded by home-visits.js with a dynamic
// import, so the home shell file does not grow. Any failure shows nothing.
import { homeLines, saveFirstPeriod } from '../gyn-cards-view.js?v=20261229kronologi1';

const SECTION_ID = 'home-gyn-cards-section';
const TITLE_STYLE = 'font-size:14px;font-weight:700;margin:0 0 8px;';
const NAME_STYLE = 'font-size:14px;font-weight:700;margin-bottom:3px;';
const DESC_STYLE = 'font-size:12px;color:var(--muted);overflow-wrap:anywhere;';
const VALUE_STYLE = 'font-size:24px;font-weight:700;line-height:1.15;margin:2px 0 4px;';
const CARD_STYLE = 'flex-direction:column;align-items:stretch;gap:3px;';
const LOG_STYLE = 'display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:8px;';
const INPUT_STYLE = 'font-size:16px;padding:6px 8px;border:1px solid rgba(0,0,0,0.18);border-radius:10px;background:#fff;color:inherit;max-width:100%;';

function esc(value) {
    return String(value === null || value === undefined ? '' : value)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function panel(line) {
    const action = line.action || {};
    return `<div class="status-panel show" id="home-gyn-${esc(line.id)}-panel">`
        + '<div class="status-body">'
        + `<div style="${NAME_STYLE}">${esc(line.title)}</div>`
        + (line.desc ? `<div style="${DESC_STYLE}">${esc(line.desc)}</div>` : '') + '</div>'
        + `<a class="home-visit-btn soundable" href="${esc(action.href)}">${esc(action.label)}</a></div>`;
}

function todayLocal() {
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

function cycleCard(line, today) {
    let html = `<div class="status-panel show" id="home-gyn-${esc(line.id)}-panel" style="${CARD_STYLE}">`
        + `<div style="${NAME_STYLE}">${esc(line.title)}</div>`;
    if (line.value) html += `<div style="${VALUE_STYLE}">${esc(line.value)}</div>`;
    (Array.isArray(line.details) ? line.details : []).forEach((text) => {
        html += `<div style="${DESC_STYLE}">${esc(text)}</div>`;
    });
    if (line.log) {
        html += `<label style="${DESC_STYLE}margin-top:8px;" for="home-gyn-period-date">Hari pertama haid terakhir</label>`
            + `<div style="${LOG_STYLE}"><input type="date" id="home-gyn-period-date" style="${INPUT_STYLE}" max="${esc(today)}">`
            + '<button type="button" class="home-visit-btn soundable" data-gyn-save>Simpan</button></div>'
            + `<div style="${DESC_STYLE}" data-gyn-message></div>`;
    }
    const action = line.action;
    if (action && action.href) {
        html += `<a class="home-visit-btn soundable" style="align-self:flex-start;margin-top:8px;" href="${esc(action.href)}">${esc(action.label)}</a>`;
    }
    return `${html}</div>`;
}

function entry(line, today) {
    return line && line.card ? cycleCard(line, today) : panel(line);
}

// Under-20 logging on the card: saves through /api/fertility-calendar, then redraws the section.
function bindLogging(section, reload, { token, save } = {}) {
    if (!token || typeof section.addEventListener !== 'function') return;
    section.addEventListener('click', async (event) => {
        const button = event.target && event.target.closest ? event.target.closest('[data-gyn-save]') : null;
        if (!button) return;
        const input = section.querySelector('#home-gyn-period-date');
        const out = section.querySelector('[data-gyn-message]');
        const say = (text) => { if (out) out.textContent = text; };
        const date = input ? input.value : '';
        if (!date) { say('Pilih tanggal dulu.'); return; }
        button.disabled = true;
        let result;
        try {
            result = await (save || saveFirstPeriod)(date, { token });
        } catch (_) {
            result = { ok: false, message: 'Gagal menyimpan. Coba lagi.' };
        }
        button.disabled = false;
        say(result.message);
        if (result.ok) reload();
    });
}

/** Adds the section after the emergency-card line (else the visit panel). Resolves true when shown. */
export async function loadHomeGynCards(doc, fetchJson, view = homeLines, options = {}) {
    try {
        if (!doc.getElementById('home-visit-section')) return false;
        const data = await fetchJson('/api/patient/gyn-cards');
        const existing = doc.getElementById(SECTION_ID);
        const lines = data && data.success && data.available ? view(data) : [];
        if (!Array.isArray(lines) || !lines.length) {
            if (existing) existing.remove();
            return false;
        }
        if (existing) existing.remove();
        const section = doc.createElement('section');
        section.id = SECTION_ID;
        section.className = 'section';
        const today = options.today || todayLocal();
        section.innerHTML = `<div style="${TITLE_STYLE}">Kesehatan saya</div>${lines.map((line) => entry(line, today)).join('')}`;
        bindLogging(section, () => loadHomeGynCards(doc, fetchJson, view, options), options);
        // Re-anchored on every call: the emergency-card line is inserted asynchronously.
        const anchor = doc.getElementById('home-emergency-card-section') || doc.getElementById('home-visit-section');
        anchor.insertAdjacentElement('afterend', section);
        return true;
    } catch (_) {
        return false;
    }
}
