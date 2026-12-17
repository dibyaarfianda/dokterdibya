/**
 * Warning "Estimasi biaya di portal pasien tidak lengkap".
 *
 * The published estimate is checked against the live medicine and tariff lists on every patient
 * request. When a medicine or tariff in it is deactivated, or a medicine's unit changes, patients
 * get no total and nobody is told (it stayed broken 5-17 Dec 2026). This module shows the problems:
 *   - a red card on top of #dashboard-page, and
 *   - the same list under the publication line of the Estimasi Biaya page.
 * Only for staff with cost_estimates.view. Hidden while the published version is complete.
 *
 * Data: GET /api/estimasi-biaya/published-status. Refresh: on boot, every 10 minutes, and when the
 * Estimasi Biaya page loads or publishes (window.refreshCostEstimateAlert).
 * The markup is injected here (index-adminlte.html has a byte budget).
 */
import { staffApiRequest } from '../staff-api.js';

const CARD_ID = 'dashboard-cost-estimate-alert';
const PAGE_SLOT_ID = 'estimate-published-problems';
const REFRESH_MS = 10 * 60 * 1000;

let timer = null;

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Body HTML shared by the card and the page; every server value is escaped. Empty when complete. */
export function renderCostEstimateProblems(status) {
    if (!status || status.complete !== false) return '';
    const problems = Array.isArray(status.problems) ? status.problems : [];
    return `
        <div style="font-size: 13px; line-height: 1.5;">Pasien tidak mendapat total estimasi sampai ini dibetulkan.</div>
        ${problems.length ? `<ul class="mb-2 mt-2 pl-3" style="font-size: 12px; line-height: 1.5;">${
            problems.map(problem => `<li>${escapeHtml(problem)}</li>`).join('')}</ul>` : ''}
        <div style="font-size: 12px; line-height: 1.5;">Cara membetulkan: buka Estimasi Biaya, sesuaikan draft dengan daftar obat dan tarif yang sekarang, simpan, lalu tekan "Terbitkan ke Portal".</div>`;
}

function canView() {
    return typeof window.hasAccountPermission !== 'function' || window.hasAccountPermission('cost_estimates.view');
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
            <h3 class="card-title" style="font-size: 14px;"><i class="fas fa-exclamation-triangle text-danger mr-2"></i>Estimasi biaya di portal pasien tidak lengkap</h3>
        </div>
        <div class="card-body">
            <div id="${CARD_ID}-body"></div>
            <button type="button" class="btn btn-sm btn-outline-danger mt-2" id="${CARD_ID}-open" style="font-size: 12px;">Buka Estimasi Biaya</button>
        </div>`;
    page.insertBefore(card, page.firstChild);
    card.querySelector(`#${CARD_ID}-open`).addEventListener('click', () => window.showEstimasiBiayaPage?.());
    return card;
}

function fillPageSlot(html) {
    const anchor = document.getElementById('estimate-publication-status');
    let slot = document.getElementById(PAGE_SLOT_ID);
    if (!anchor) return;
    if (!slot) {
        slot = document.createElement('div');
        slot.id = PAGE_SLOT_ID;
        slot.className = 'alert alert-danger d-none';
        slot.setAttribute('role', 'status');
        anchor.insertAdjacentElement('afterend', slot);
    }
    slot.innerHTML = html
        ? `<strong style="font-size: 13px;">Versi yang terbit di portal pasien tidak lengkap.</strong>${html}` : '';
    slot.classList.toggle('d-none', !html);
}

export async function refreshCostEstimateAlert() {
    if (!canView()) return;
    let status = null;
    try {
        const data = await staffApiRequest('/api/estimasi-biaya/published-status?_t=' + Date.now());
        status = data?.status || null;
    } catch (error) {
        // No permission or no connection: keep what is on screen.
        return;
    }
    const html = renderCostEstimateProblems(status);
    const card = ensureCard();
    if (card) {
        document.getElementById(`${CARD_ID}-body`).innerHTML = html;
        card.classList.toggle('d-none', !html);
    }
    fillPageSlot(html);
}

export function initCostEstimateAlert() {
    window.refreshCostEstimateAlert = refreshCostEstimateAlert;
    refreshCostEstimateAlert();
    if (!timer) {
        timer = setInterval(() => { if (!document.hidden) refreshCostEstimateAlert(); }, REFRESH_MS);
    }
}
