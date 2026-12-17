/**
 * Dashboard card "Pengumuman Staff": the single newest active staff announcement (by created_at,
 * user decision 2026-12-11), full text, on top of #dashboard-page. Hidden when there is none.
 *
 * The markup is injected here (not in index-adminlte.html, which has a byte budget).
 * Data: GET /api/staff-announcements (any staff token, active only, urgent/important first).
 * Refresh: on boot, on the socket event 'staff-announcement:new', and every 5 minutes.
 */
import { staffApiRequest } from '../staff-api.js';

const CARD_ID = 'dashboard-staff-announcements';
const MAX_ITEMS = 1;
const CLAMP_PX = 150;
const REFRESH_MS = 5 * 60 * 1000;

let socketBound = null;
let timer = null;

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Shared display contract (date-time-format.js, loaded by the shell before page code).
export function formatAnnouncementDate(value) {
    const formatter = typeof window !== 'undefined' ? window.DibyaDateTime : null;
    const text = formatter && value ? formatter.dateTime(value) : '';
    return text ? text + ' WIB' : '';
}

function priorityBadge(priority) {
    if (priority === 'urgent') return '<span class="badge badge-danger ml-2" style="font-size: 10px;">Urgent</span>';
    if (priority === 'important') return '<span class="badge badge-warning ml-2" style="font-size: 10px;">Penting</span>';
    return '';
}

function createdTime(item) {
    const time = new Date(item?.created_at || '').getTime();
    return Number.isNaN(time) ? 0 : time;
}

/** Items HTML for the card body, newest first (the API orders by priority); every server value is escaped. */
export function renderStaffAnnouncementItems(items) {
    const newest = [...items].sort((a, b) => createdTime(b) - createdTime(a));
    return newest.slice(0, MAX_ITEMS).map((item, index) => {
        const meta = [formatAnnouncementDate(item.created_at), item.created_by_name ? 'dari ' + item.created_by_name : '']
            .filter(Boolean).join(' · ');
        return `
            <div class="staff-ann-item${index > 0 ? ' border-top pt-3 mt-3' : ''}" data-announcement-id="${escapeHtml(item.id)}">
                <div class="d-flex align-items-center flex-wrap">
                    <strong style="font-size: 14px; line-height: 1.35;">${escapeHtml(item.title)}</strong>${priorityBadge(item.priority)}
                </div>
                <div class="text-muted mt-1" style="font-size: 11px;">${escapeHtml(meta)}</div>
                <div class="staff-ann-message mt-2" style="white-space: pre-wrap; font-size: 13px; line-height: 1.5; max-height: ${CLAMP_PX}px; overflow: hidden;">${escapeHtml(item.message)}</div>
                <button type="button" class="btn btn-link btn-sm p-0 mt-1 staff-ann-toggle d-none" style="font-size: 12px;">Selengkapnya</button>
            </div>`;
    }).join('');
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
            <h3 class="card-title"><i class="fas fa-bullhorn text-warning mr-2"></i>Pengumuman Staff</h3>
            <div class="card-tools">
                <button type="button" class="btn btn-tool" data-card-widget="collapse" title="Ciutkan">
                    <i class="fas fa-minus"></i>
                </button>
            </div>
        </div>
        <div class="card-body" id="${CARD_ID}-list"></div>`;
    page.insertBefore(card, page.firstChild);
    card.addEventListener('click', event => {
        const toggle = event.target.closest('.staff-ann-toggle');
        if (!toggle) return;
        const message = toggle.previousElementSibling;
        const open = toggle.dataset.open === '1';
        message.style.maxHeight = open ? CLAMP_PX + 'px' : 'none';
        toggle.dataset.open = open ? '0' : '1';
        toggle.textContent = open ? 'Selengkapnya' : 'Tutup';
    });
    return card;
}

function showToggles(list) {
    list.querySelectorAll('.staff-ann-message').forEach(message => {
        const toggle = message.nextElementSibling;
        if (toggle && message.scrollHeight > CLAMP_PX + 4) toggle.classList.remove('d-none');
    });
}

export async function refreshStaffAnnouncementsCard() {
    const card = ensureCard();
    if (!card) return;
    let items = [];
    try {
        const data = await staffApiRequest('/api/staff-announcements');
        items = Array.isArray(data?.data) ? data.data : [];
    } catch (error) {
        console.warn('[staff-announcements-card] load failed', error);
        return;
    }
    const list = document.getElementById(`${CARD_ID}-list`);
    if (!items.length) {
        card.classList.add('d-none');
        list.innerHTML = '';
        return;
    }
    list.innerHTML = renderStaffAnnouncementItems(items);
    card.classList.remove('d-none');
    showToggles(list);
}

function bindSocket() {
    const socket = window.socket;
    if (!socket || socketBound === socket || typeof socket.on !== 'function') return;
    socketBound = socket;
    socket.on('staff-announcement:new', () => { refreshStaffAnnouncementsCard(); });
}

export function initStaffAnnouncementsCard() {
    refreshStaffAnnouncementsCard();
    bindSocket();
    if (!timer) {
        timer = setInterval(() => {
            bindSocket();
            if (!document.hidden) refreshStaffAnnouncementsCard();
        }, REFRESH_MS);
    }
}
