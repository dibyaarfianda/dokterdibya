// Beranda section "Kesehatan saya" (19 Dec 2026): up to three compact lines (Kontrol berikutnya,
// Siklus haid, Hasil USG terakhir) for a patient without an ongoing pregnancy. The server answers
// available:false for everyone else, so nothing is shown then. Loaded by home-visits.js with a dynamic
// import, so the home shell file does not grow. Any failure shows nothing.
import { homeLines } from '../gyn-cards-view.js?v=20261219sehat1';

const SECTION_ID = 'home-gyn-cards-section';
const TITLE_STYLE = 'font-size:14px;font-weight:700;margin:0 0 8px;';
const NAME_STYLE = 'font-size:14px;font-weight:700;margin-bottom:3px;';
const DESC_STYLE = 'font-size:12px;color:var(--muted);overflow-wrap:anywhere;';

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
        + `<div style="${DESC_STYLE}">${esc(line.desc)}</div></div>`
        + `<a class="home-visit-btn soundable" href="${esc(action.href)}">${esc(action.label)}</a></div>`;
}

/** Adds the section after the emergency-card line (else the visit panel). Resolves true when shown. */
export async function loadHomeGynCards(doc, fetchJson, view = homeLines) {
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
        section.innerHTML = `<div style="${TITLE_STYLE}">Kesehatan saya</div>${lines.map(panel).join('')}`;
        // Re-anchored on every call: the emergency-card line is inserted asynchronously.
        const anchor = doc.getElementById('home-emergency-card-section') || doc.getElementById('home-visit-section');
        anchor.insertAdjacentElement('afterend', section);
        return true;
    } catch (_) {
        return false;
    }
}
