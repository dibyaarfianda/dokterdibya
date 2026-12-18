/**
 * Dashboard card "Tanggungan Saya": what the signed-in staff member still owes for stock
 * shortages (recorded by the approver in Audit Obat). Read only; hidden when nothing is open.
 *
 * The markup is injected here (index-adminlte.html has a byte budget).
 * Data: GET /api/staff-liabilities/mine (own rows only). Refresh: on boot and every 10 minutes.
 */
import { staffApiRequest } from '../staff-api.js';

const CARD_ID = 'dashboard-staff-liabilities';
const REFRESH_MS = 10 * 60 * 1000;
const METHOD_LABELS = { tunai: 'tunai', transfer: 'transfer', potong_gaji: 'potong gaji' };

let timer = null;

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function rupiah(value) {
    return 'Rp ' + Math.round(Number(value) || 0).toLocaleString('id-ID');
}

function day(value) {
    const text = String(value || '');
    const plain = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    const d = plain ? new Date(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3])) : new Date(text);
    if (!text || Number.isNaN(d.getTime())) return '-';
    const pad = (x) => String(x).padStart(2, '0');
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

/** Card body for the open rows; every server value is escaped. */
export function renderStaffLiabilityItems(items) {
    const open = (items || []).filter((item) => item.state === 'open');
    const total = open.reduce((sum, item) => sum + Number(item.remaining_idr || 0), 0);
    const rows = open.map((item, index) => {
        const paid = (item.payments || []).map((pay) =>
            `${escapeHtml(day(pay.paid_on))} ${escapeHtml(rupiah(pay.amount_idr))} (${escapeHtml(METHOD_LABELS[pay.method] || pay.method)})`
        ).join(' · ');
        return `
            <div class="${index > 0 ? 'border-top pt-2 mt-2' : ''}" data-liability-id="${escapeHtml(item.id)}">
                <div class="d-flex justify-content-between flex-wrap" style="gap: 8px; font-size: 13px;">
                    <strong>${escapeHtml(item.obat_name)}</strong>
                    <span>Sisa ${escapeHtml(rupiah(item.remaining_idr))}</span>
                </div>
                <div class="text-muted" style="font-size: 11px;">Selisih ${escapeHtml(item.quantity)} ${escapeHtml(item.unit)} · dicatat ${escapeHtml(day(item.created_at))} · tanggungan ${escapeHtml(rupiah(item.amount_idr))}</div>
                ${paid ? `<div class="text-muted" style="font-size: 11px;">Sudah dibayar: ${paid}</div>` : ''}
            </div>`;
    }).join('');
    return { count: open.length, total, html: rows };
}

function ensureCard() {
    const page = document.getElementById('dashboard-page');
    if (!page) return null;
    let card = document.getElementById(CARD_ID);
    if (card) return card;
    card = document.createElement('div');
    card.id = CARD_ID;
    card.className = 'card card-warning card-outline d-none';
    card.innerHTML = `
        <div class="card-header">
            <h3 class="card-title" style="font-size: 14px;"><i class="fas fa-file-invoice-dollar text-warning mr-2"></i>Tanggungan Saya <span id="${CARD_ID}-total" class="ml-2" style="font-size: 13px;"></span></h3>
        </div>
        <div class="card-body" id="${CARD_ID}-list"></div>`;
    page.insertBefore(card, page.firstChild);
    return card;
}

export async function refreshStaffLiabilityCard() {
    const card = ensureCard();
    if (!card) return;
    let items = [];
    try {
        const data = await staffApiRequest('/api/staff-liabilities/mine');
        items = Array.isArray(data?.data) ? data.data : [];
    } catch (error) {
        console.warn('[staff-liability-card] load failed', error);
        return;
    }
    const view = renderStaffLiabilityItems(items);
    card.classList.toggle('d-none', view.count === 0);
    document.getElementById(`${CARD_ID}-total`).textContent = view.count ? rupiah(view.total) : '';
    document.getElementById(`${CARD_ID}-list`).innerHTML = view.html;
}

export function initStaffLiabilityCard() {
    refreshStaffLiabilityCard();
    if (!timer) timer = window.setInterval(refreshStaffLiabilityCard, REFRESH_MS);
}
