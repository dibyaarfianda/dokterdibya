// Patient portal: WhatsApp consent question in three places (booking summary, profile
// notification settings, Beranda prompt). One module, one API:
//   GET|PUT /api/patient/whatsapp-consent  ->  { success, consent: null|true|false, phone_masked }
// Everything fails quiet: a consent problem must never block booking, profile or Beranda.
// Markup is built with DOM APIs and textContent only. Options take { token, fetchImpl, doc };
// the defaults are resolved inside the functions, never at module load.

const ENDPOINT = '/api/patient/whatsapp-consent';

export const QUESTION = 'Kirim pengingat dan pengumuman klinik ke WhatsApp saya (<nomor tersamar>)? Pesan hanya pemberitahuan singkat, tanpa data medis.';
const NO_PHONE_MESSAGE = 'Lengkapi nomor WhatsApp di profil terlebih dahulu.';
const SAVED_MESSAGE = 'Pengaturan WhatsApp disimpan';
const FAILED_MESSAGE = 'Gagal menyimpan. Coba lagi.';

export function questionFor(masked) {
    return QUESTION.replace('<nomor tersamar>', String(masked || ''));
}

function resolveToken(opts) {
    if (opts && opts.token !== undefined) return opts.token || '';
    if (typeof window === 'undefined' || !window.PatientSession) return '';
    if (window.PatientSession.isDemoMode && window.PatientSession.isDemoMode()) return '';
    return window.PatientSession.getToken() || '';
}

function resolveFetch(opts) {
    if (opts && opts.fetchImpl) return opts.fetchImpl;
    return typeof fetch === 'function' ? fetch : null;
}

function resolveDoc(opts) {
    if (opts && opts.doc) return opts.doc;
    return typeof document !== 'undefined' ? document : null;
}

function usableToken(token) {
    return !!token && String(token).indexOf('mock-') !== 0;
}

async function call(method, body, opts) {
    const token = resolveToken(opts);
    const fetchImpl = resolveFetch(opts);
    if (!fetchImpl || !usableToken(token)) return null;
    const headers = { Authorization: 'Bearer ' + token, 'Cache-Control': 'no-cache' };
    const init = { method, headers, cache: 'no-store' };
    if (body) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
    }
    try {
        const response = await fetchImpl(ENDPOINT + '?_t=' + Date.now(), init);
        if (!response) return null;
        let json = null;
        try { json = await response.json(); } catch (error) { json = null; }
        return { ok: !!response.ok && !!json && json.success !== false, json };
    } catch (error) {
        return null;
    }
}

export async function loadConsent(opts = {}) {
    const result = await call('GET', null, opts);
    if (!result || !result.ok || !result.json) return null;
    return { consent: result.json.consent === undefined ? null : result.json.consent, phone_masked: result.json.phone_masked || null };
}

async function saveDetailed(consent, source, opts) {
    const result = await call('PUT', { consent: !!consent, source }, opts);
    if (!result) return { ok: false, code: null };
    return { ok: result.ok, code: result.json && result.json.code ? result.json.code : null };
}

export async function saveConsent(consent, source, opts = {}) {
    return (await saveDetailed(consent, source, opts)).ok;
}

function make(doc, tag, text, attrs) {
    const node = doc.createElement(tag);
    if (text) node.textContent = text;
    if (attrs) Object.keys(attrs).forEach((key) => node.setAttribute(key, attrs[key]));
    return node;
}

// ---- Booking summary: an unticked checkbox, only while consent is unanswered and a number exists.
export function mountBookingConsent(hostEl, opts = {}) {
    let checkbox = null;
    const ready = (async () => {
        const doc = resolveDoc(opts);
        if (!hostEl || !doc) return;
        const state = await loadConsent(opts);
        if (!state || state.consent !== null || !state.phone_masked) return;
        const label = make(doc, 'label', null, { style: 'display:flex;align-items:flex-start;gap:10px;line-height:1.6;font-size:13px;cursor:pointer;margin-top:12px;' });
        checkbox = make(doc, 'input', null, { type: 'checkbox', id: 'wa-consent-booking', style: 'margin-top:4px;min-width:18px;min-height:18px;' });
        checkbox.checked = false;
        label.appendChild(checkbox);
        label.appendChild(make(doc, 'span', questionFor(state.phone_masked)));
        hostEl.replaceChildren(label);
    })().catch(() => {});

    return {
        ready,
        // Call after the booking succeeded. Unticked = nothing saved; a failure is swallowed.
        async submit() {
            try {
                await ready;
                if (checkbox && checkbox.checked === true) await saveConsent(true, 'booking', opts);
            } catch (error) { /* never blocks the booking */ }
        }
    };
}

// ---- Profile: a switch row at the top of the notification settings; saves at once.
export async function mountProfileConsent(hostEl, opts = {}) {
    try {
        const doc = resolveDoc(opts);
        if (!hostEl || !doc) return;
        const state = await loadConsent(opts);
        if (!state) return;
        const toast = typeof opts.toast === 'function' ? opts.toast : () => {};
        const row = make(doc, 'div', null, { class: 'notif-option' });
        row.appendChild(make(doc, 'span', 'Pengingat & pengumuman lewat WhatsApp'));
        const box = make(doc, 'input', null, { type: 'checkbox', id: 'notif-whatsapp' });
        box.checked = state.consent === true;
        let busy = false;
        box.addEventListener('change', async () => {
            if (busy) return;
            busy = true;
            const wanted = box.checked === true;
            box.disabled = true;
            const result = await saveDetailed(wanted, 'profile', opts);
            box.disabled = false;
            busy = false;
            if (result.ok) {
                toast(SAVED_MESSAGE, 'success');
                return;
            }
            box.checked = !wanted;
            toast(result.code === 'NO_PHONE' ? NO_PHONE_MESSAGE : FAILED_MESSAGE, 'error');
        });
        row.appendChild(box);
        hostEl.replaceChildren(row);
    } catch (error) { /* fail quiet */ }
}

// ---- Beranda: a small card, at most once per page load.
const BLOCKING_IDS = ['attendance-confirm-overlay', 'pre-anamnesa-popup'];
const ACTIVE_IDS = ['modal-overlay', 'sheet-overlay'];

function popupOpen(doc) {
    for (const id of BLOCKING_IDS) if (doc.getElementById(id)) return true;
    for (const id of ACTIVE_IDS) {
        const node = doc.getElementById(id);
        if (node && node.classList && node.classList.contains('active')) return true;
    }
    return !!(doc.querySelector && doc.querySelector('.ppr-overlay'));
}

function pause(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function mountHomeConsentPrompt(opts = {}) {
    try {
        const doc = resolveDoc(opts);
        const host = doc && doc.getElementById('home-wa-consent');
        if (!host) return;
        const state = await loadConsent(opts);
        if (!state || state.consent !== null || !state.phone_masked) return;

        const wait = opts.wait || (() => pause(1500));
        const attempts = opts.attempts || 8;
        let clear = !popupOpen(doc);
        for (let i = 0; !clear && i < attempts; i += 1) {
            await wait();
            clear = !popupOpen(doc);
        }
        if (!clear) return;

        const card = make(doc, 'div', null, { class: 'home-wa-consent-card', role: 'group' });
        card.appendChild(make(doc, 'p', questionFor(state.phone_masked)));
        const actions = make(doc, 'div', null, { class: 'home-wa-consent-actions' });
        const close = () => {
            host.replaceChildren();
            host.hidden = true;
        };
        const answer = async (value) => {
            actions.setAttribute('aria-busy', 'true');
            try { await saveConsent(value, 'prompt', opts); } catch (error) { /* asked again later */ }
            close();
        };
        const yes = make(doc, 'button', 'Ya', { type: 'button', class: 'home-wa-consent-yes' });
        const no = make(doc, 'button', 'Tidak', { type: 'button', class: 'home-wa-consent-no' });
        yes.addEventListener('click', () => answer(true));
        no.addEventListener('click', () => answer(false));
        actions.appendChild(yes);
        actions.appendChild(no);
        card.appendChild(actions);
        host.replaceChildren(card);
        host.hidden = false;
    } catch (error) { /* fail quiet */ }
}
