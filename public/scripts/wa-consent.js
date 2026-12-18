// Patient portal: WhatsApp consent question in three places (booking summary, profile
// notification settings, Beranda prompt). One module, one API:
//   GET|PUT /api/patient/whatsapp-consent  ->  { success, consent: null|true|false, phone_masked }
// Everything fails quiet: a consent problem must never block booking, profile or Beranda.
// Markup is built with DOM APIs and textContent only. Options take { token, fetchImpl, doc };
// the defaults are resolved inside the functions, never at module load.

const ENDPOINT = '/api/patient/whatsapp-consent';

export const QUESTION = 'Kirim pengingat dan pengumuman klinik ke WhatsApp saya (<nomor tersamar>)? Pesan hanya pemberitahuan singkat, tanpa data medis. Balasan Anda ke nomor itu dapat dibaca staf klinik.';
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

// Demo sessions carry a real JWT, so the flag (not the token) decides. Applies to every call.
function demoSession(opts) {
    if (opts && typeof opts.isDemo === 'function') return !!opts.isDemo();
    if (typeof window === 'undefined' || !window.PatientSession) return false;
    return !!(window.PatientSession.isDemoMode && window.PatientSession.isDemoMode());
}

function usableToken(token) {
    return !!token && String(token).indexOf('mock-') !== 0;
}

async function call(method, body, opts) {
    if (demoSession(opts)) return null;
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

// ---- Beranda: a small inline card, at most once per page load. It is hidden while any pop up
// is open and shown again when none is. Markers that really exist in the portal:
//   #attendance-confirm-overlay  patient-menu-shell.js (attendance confirmation)
//   .ppr-overlay                 pregnancy-report-prompt.js (pregnancy report)
//   #modal-overlay.active        shell modals: notification pop up, birth-data modal, cancel, menu
//   #sheet-overlay.active        shell bottom sheets
// The pre-anamnesa lock navigates away (loc.replace) and renders no overlay, so it has no marker.
function overlayOpen(doc) {
    if (doc.getElementById('attendance-confirm-overlay')) return true;
    if (doc.querySelector && doc.querySelector('.ppr-overlay')) return true;
    for (const id of ['modal-overlay', 'sheet-overlay']) {
        const node = doc.getElementById(id);
        if (node && node.classList && node.classList.contains('active')) return true;
    }
    return false;
}

// Overlays open either by being inserted/removed (attendance, pregnancy report: childList) or by
// a class toggle (#modal-overlay / #sheet-overlay .active: attributes, class only).
function watchDom(doc, onChange, opts) {
    if (typeof opts.observe === 'function') return opts.observe(doc, onChange);
    if (typeof MutationObserver !== 'function' || !doc.body) return () => {};
    const observer = new MutationObserver(onChange);
    observer.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
}

export async function mountHomeConsentPrompt(opts = {}) {
    try {
        const doc = resolveDoc(opts);
        const host = doc && doc.getElementById('home-wa-consent');
        if (!host) return;
        const state = await loadConsent(opts);
        if (!state || state.consent !== null || !state.phone_masked) return;

        let stop = () => {};
        let removed = false;
        const inside = (node) => node === host || (typeof host.contains === 'function' && host.contains(node));
        // The card's own changes never re-run the check (no feedback loop); only write on change.
        const sync = (records) => {
            if (removed) return;
            if (Array.isArray(records) && records.length && records.every((r) => inside(r.target))) return;
            const next = overlayOpen(doc);
            if (host.hidden !== next) host.hidden = next;
        };
        const close = () => {
            removed = true;
            stop();
            host.replaceChildren();
            host.hidden = true;
        };

        const card = make(doc, 'div', null, { class: 'home-wa-consent-card', role: 'group' });
        card.appendChild(make(doc, 'p', questionFor(state.phone_masked)));
        const actions = make(doc, 'div', null, { class: 'home-wa-consent-actions' });
        const yes = make(doc, 'button', 'Ya', { type: 'button', class: 'home-wa-consent-yes' });
        const no = make(doc, 'button', 'Tidak', { type: 'button', class: 'home-wa-consent-no' });
        let answered = false;
        const answer = async (value) => {
            if (answered) return;
            answered = true;
            yes.disabled = true;
            no.disabled = true;
            try { await saveConsent(value, 'prompt', opts); } catch (error) { /* asked again later */ }
            close();
        };
        yes.addEventListener('click', () => answer(true));
        no.addEventListener('click', () => answer(false));
        actions.appendChild(yes);
        actions.appendChild(no);
        card.appendChild(actions);
        host.replaceChildren(card);
        sync();
        stop = watchDom(doc, sync, opts);
    } catch (error) { /* fail quiet */ }
}
