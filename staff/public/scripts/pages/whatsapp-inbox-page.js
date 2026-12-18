/**
 * Pesan WhatsApp: what patients send to the clinic WhatsApp number. READ ONLY: this page has
 * no reply box and calls no route that sends anything.
 *
 * Data: GET /api/whatsapp-inbox?before=<id>&limit=50 (permission whatsapp_inbox.view).
 * Every server value is put on the page with textContent, never as HTML.
 * Loaded through the feature loader only (feature 'whatsappInbox').
 */
import { staffApiRequest } from '../staff-api.js';

const CONTENT_ID = 'whatsapp-inbox-page';
const PAGE_SIZE = 50;

const TYPE_LABELS = {
    image: '[Mengirim foto]',
    audio: '[Mengirim pesan suara]',
    video: '[Mengirim video]',
    document: '[Mengirim dokumen]',
    sticker: '[Mengirim stiker]',
    location: '[Mengirim lokasi]',
    contacts: '[Mengirim kontak]'
};

let oldestId = null;
let loading = false;

/** The line shown for one message: its text, or a fixed label when there is no text to show. */
export function messageLine(message) {
    const text = message && typeof message.text === 'string' ? message.text : '';
    if (text) return text;
    const type = message ? message.type : null;
    // Stored before texts were kept (19 Dec 2026), or cleared after 183 days.
    if (!type || type === 'text') return '[Isi tidak disimpan]';
    return TYPE_LABELS[type] || '[Pesan jenis lain]';
}

/** 6281234567890 -> 0812-3456-7890 (display only). */
export function displayPhone(phone) {
    const digits = String(phone ?? '').replace(/\D/g, '');
    if (!digits) return '';
    const local = digits.startsWith('62') ? `0${digits.slice(2)}` : digits;
    return local.replace(/^(\d{4})(\d{4})(\d+)$/, '$1-$2-$3');
}

export function senderLine(message) {
    const patients = Array.isArray(message?.patients) ? message.patients : [];
    if (patients.length === 0) return 'Nomor tidak dikenal';
    return patients.map(p => (p.id ? `${p.name || 'Pasien'} (${p.id})` : (p.name || 'Pasien'))).join(', ');
}

function el(tag, style, text) {
    const node = document.createElement(tag);
    if (style) node.style.cssText = style;
    if (text !== undefined) node.textContent = text;
    return node;
}

function when(value) {
    return window.DibyaDateTime?.dateTime ? window.DibyaDateTime.dateTime(value) : String(value ?? '');
}

function messageRow(message) {
    const row = el('div', 'padding: 10px 0; border-bottom: 1px solid #e9ecef;');
    const head = el('div', 'display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: baseline;');
    head.appendChild(el('span', 'font-size: 13px; font-weight: 600; color: #212529;', senderLine(message)));
    head.appendChild(el('span', 'font-size: 11px; color: #6c757d;', displayPhone(message.phone)));
    head.appendChild(el('span', 'font-size: 11px; color: #6c757d; margin-left: auto;', when(message.received_at)));
    row.appendChild(head);
    const line = messageLine(message);
    const placeholder = line.startsWith('[') && !message.text;
    row.appendChild(el('div',
        `font-size: 13px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; margin-top: 2px; color: ${placeholder ? '#6c757d' : '#212529'};`,
        line));
    if (message.is_stop) {
        row.appendChild(el('div', 'font-size: 11px; color: #8a5300; margin-top: 2px;', 'Berhenti berlangganan'));
    }
    return row;
}

function parts() {
    const root = document.getElementById(CONTENT_ID);
    if (!root) return null;
    if (!root.dataset.ready) {
        root.dataset.ready = '1';
        root.textContent = '';
        const card = el('div');
        card.className = 'card';
        const header = el('div');
        header.className = 'card-header';
        header.appendChild(el('div', 'font-size: 14px; font-weight: 600;', 'Pesan WhatsApp'));
        header.appendChild(el('div', 'font-size: 12px; color: #6c757d;',
            'Hanya baca. Nomor ini tidak membalas chat. Pasien dijawab lewat portal.'));
        const body = el('div');
        body.className = 'card-body';
        const status = el('div', 'font-size: 13px; color: #6c757d;');
        status.id = `${CONTENT_ID}-status`;
        const list = el('div');
        list.id = `${CONTENT_ID}-list`;
        const more = el('button', 'font-size: 12px;', 'Muat lebih banyak');
        more.type = 'button';
        more.id = `${CONTENT_ID}-more`;
        more.className = 'btn btn-sm btn-outline-secondary mt-3 d-none';
        more.addEventListener('click', () => load(false));
        const retry = el('button', 'font-size: 12px;', 'Coba lagi');
        retry.type = 'button';
        retry.id = `${CONTENT_ID}-retry`;
        retry.className = 'btn btn-sm btn-outline-secondary mt-2 d-none';
        retry.addEventListener('click', () => load(oldestId === null));
        body.append(status, list, more, retry);
        card.append(header, body);
        root.appendChild(card);
    }
    return {
        status: document.getElementById(`${CONTENT_ID}-status`),
        list: document.getElementById(`${CONTENT_ID}-list`),
        more: document.getElementById(`${CONTENT_ID}-more`),
        retry: document.getElementById(`${CONTENT_ID}-retry`)
    };
}

async function load(fromStart) {
    const ui = parts();
    if (!ui || loading) return;
    loading = true;
    ui.retry.classList.add('d-none');
    ui.status.textContent = 'Memuat...';
    try {
        const query = fromStart || oldestId === null ? '' : `&before=${encodeURIComponent(oldestId)}`;
        const data = await staffApiRequest(`/api/whatsapp-inbox?limit=${PAGE_SIZE}${query}&_t=${Date.now()}`);
        const messages = Array.isArray(data?.messages) ? data.messages : [];
        if (fromStart) {
            ui.list.textContent = '';
            oldestId = null;
        }
        for (const message of messages) ui.list.appendChild(messageRow(message));
        if (messages.length) oldestId = messages[messages.length - 1].id;
        ui.status.textContent = ui.list.childElementCount ? '' : 'Belum ada pesan.';
        ui.more.classList.toggle('d-none', !data?.has_more);
    } catch (error) {
        ui.status.textContent = 'Pesan tidak dapat dimuat.';
        ui.retry.classList.remove('d-none');
    } finally {
        loading = false;
    }
}

export function initWhatsAppInboxPage() {
    load(true);
}

window.initWhatsAppInboxPage = initWhatsAppInboxPage;
