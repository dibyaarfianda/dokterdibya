// Kartu Darurat, the page a midwife or doctor on duty opens by scanning the patient's code.
// The code travels in the address fragment (never sent to a server by the browser), is posted once
// in the request body, and is removed from the address right away. Nothing is stored on the device.
import { renderCard, formatMoment } from './emergency-card-view.js?v=20261229kronologi1';

const root = document.getElementById('emergency-card');
const INVALID = 'Kode tidak berlaku. Minta pasien membuat kode baru.';

function message(title, text, retry) {
    root.innerHTML = '<article class="doc"><div class="message-title"></div><div class="plain"></div></article>';
    root.querySelector('.message-title').textContent = title;
    root.querySelector('.plain').textContent = text;
    if (retry) {
        const actions = document.createElement('div');
        actions.className = 'actions';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn';
        button.textContent = 'Coba lagi';
        button.addEventListener('click', retry);
        actions.appendChild(button);
        root.querySelector('.doc').appendChild(actions);
    }
}

function show(card, expiresAt) {
    const until = formatMoment(expiresAt);
    root.innerHTML = '<div class="notice"><b>Dibuka dengan kode dari pasien.</b> Hanya untuk dibaca.'
        + '<span class="notice-until"></span></div>'
        + `<article class="doc">${renderCard(card, { publicView: true })}</article>`;
    if (until) root.querySelector('.notice-until').textContent = ` Berlaku sampai ${until}.`;
}

async function open(token) {
    message('Membuka kartu...', 'Mohon tunggu sebentar.');
    let response;
    try {
        response = await fetch('/api/emergency-card/open', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            cache: 'no-store',
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
            body: JSON.stringify({ token })
        });
    } catch (error) {
        message('Kartu belum dapat dibuka', 'Periksa sambungan internet, lalu coba lagi.', () => open(token));
        return;
    }
    let data = null;
    try { data = await response.json(); } catch (error) { data = null; }
    if (response.ok && data && data.success && data.card) {
        show(data.card, data.expires_at);
        return;
    }
    if (response.status === 404 || response.status === 400) {
        message('Kode tidak berlaku', INVALID);
        return;
    }
    if (response.status === 429) {
        message('Terlalu banyak percobaan', 'Tunggu satu menit, lalu coba lagi.', () => open(token));
        return;
    }
    message('Kartu belum dapat dibuka', 'Terjadi gangguan. Coba lagi sebentar lagi.', () => open(token));
}

const token = decodeURIComponent((window.location.hash || '').replace(/^#/, '')).trim();
try {
    window.history.replaceState(null, '', window.location.pathname);
} catch (error) { /* the card still opens; only the address keeps the code */ }

if (/^[A-Za-z0-9_-]{43}$/.test(token)) {
    open(token);
} else {
    message('Kode tidak berlaku', INVALID);
}
