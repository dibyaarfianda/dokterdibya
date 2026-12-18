/**
 * Warning "Tanya Dokter tidak terkirim ke WhatsApp dokter".
 *
 * Questions and patient follow-ups go to the doctor's WhatsApp through the official Meta number.
 * The old Fonnte forward stopped for weeks and nobody saw it; this card shows, on top of
 * #dashboard-page, every waiting question that did not reach the doctor's WhatsApp, and a
 * configuration problem while the switch is on. Hidden when everything arrived or the switch is off.
 * Only for the doctor and the finance manager (the route answers 403 to anyone else).
 *
 * Data: GET /api/patient-questions/staff/forward-status. Refresh: on boot and every 5 minutes.
 * The markup is injected here (index-adminlte.html has a byte budget).
 */
import { staffApiRequest } from '../staff-api.js';

const CARD_ID = 'dashboard-tanya-forward-alert';
const REFRESH_MS = 5 * 60 * 1000;
const MAX_LISTED = 10;

let timer = null;
let userRetries = 0;

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function when(value) {
    return window.DibyaDateTime?.dateTime ? window.DibyaDateTime.dateTime(value) : String(value ?? '');
}

/** Card body; every server value is escaped. Empty when there is nothing to report. */
export function renderTanyaForwardProblems(status) {
    if (!status || status.enabled !== true) return '';
    const problems = Array.isArray(status.problems) ? status.problems : [];
    if (!status.config_problem && problems.length === 0) return '';
    const listed = problems.slice(0, MAX_LISTED);
    return `
        ${status.config_problem ? `<div style="font-size: 13px; line-height: 1.5;"><strong>${escapeHtml(status.config_problem)}</strong></div>` : ''}
        ${problems.length ? `<div style="font-size: 13px; line-height: 1.5;">${problems.length} pertanyaan belum sampai ke WhatsApp dokter. Jawab lewat halaman Tanya Dokter.</div>
        <ul class="mb-2 mt-2 pl-3" style="font-size: 12px; line-height: 1.5;">${listed.map(p =>
        `<li>${escapeHtml(p.patient_name)} (${escapeHtml(p.question_id)}), ${escapeHtml(when(p.at))}: ${escapeHtml(p.reason)}</li>`).join('')}${
            problems.length > listed.length ? `<li>dan ${problems.length - listed.length} lainnya</li>` : ''}</ul>` : ''}`;
}

function canView() {
    const user = window.currentStaffUser || window.auth?.currentUser || null;
    if (!user) return false;
    return Boolean(window.staffRoleConstants?.isProtectedAccountUser?.(user));
}

function ensureCard() {
    const page = document.getElementById('dashboard-page');
    if (!page) return null;
    let card = document.getElementById(CARD_ID);
    if (card) return card;
    card = document.createElement('div');
    card.id = CARD_ID;
    card.className = 'card card-danger card-outline d-none';
    card.innerHTML = `
        <div class="card-header">
            <h3 class="card-title" style="font-size: 14px;"><i class="fas fa-exclamation-triangle text-danger mr-2"></i>Tanya Dokter tidak terkirim ke WhatsApp dokter</h3>
        </div>
        <div class="card-body">
            <div id="${CARD_ID}-body"></div>
            <button type="button" class="btn btn-sm btn-outline-danger mt-2" id="${CARD_ID}-open" style="font-size: 12px;">Buka Tanya Dokter</button>
        </div>`;
    page.insertBefore(card, page.firstChild);
    card.querySelector(`#${CARD_ID}-open`).addEventListener('click', () => window.showTanyaDokterPage?.());
    return card;
}

export async function refreshTanyaForwardAlert() {
    if (!canView()) return;
    let status = null;
    try {
        const data = await staffApiRequest('/api/patient-questions/staff/forward-status?_t=' + Date.now());
        status = data?.status || null;
    } catch (error) {
        // No access or no connection: keep what is on screen.
        return;
    }
    const html = renderTanyaForwardProblems(status);
    const card = ensureCard();
    if (!card) return;
    document.getElementById(`${CARD_ID}-body`).innerHTML = html;
    card.classList.toggle('d-none', !html);
}

export function initTanyaForwardAlert() {
    // The staff user may load after this module; wait for it (at most 10 s).
    const user = window.currentStaffUser || window.auth?.currentUser || null;
    if (!user && userRetries < 10) {
        userRetries += 1;
        setTimeout(initTanyaForwardAlert, 1000);
        return;
    }
    refreshTanyaForwardAlert();
    if (!timer) {
        timer = setInterval(() => { if (!document.hidden) refreshTanyaForwardAlert(); }, REFRESH_MS);
    }
}
