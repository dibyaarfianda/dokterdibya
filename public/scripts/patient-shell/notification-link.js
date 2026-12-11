// Where a tapped patient notification goes (11 Dec 2026). Used by the home notification modal,
// the modal on every other portal page (patient-tool-shell.js) and /notifikasi.html.
// Rule: the notification's own `link` when it stays on this site; otherwise a page chosen by type.

const TYPE_PAGES = {
    question_reply: '/tanya-dokter.html#history',
    thread_closed: '/tanya-dokter.html#history',
    booking_confirmed: '/booking-klinik.html',
    booking_cancelled: '/booking-klinik.html',
    appointment: '/booking-klinik.html',
    new_usg: '/album-usg.html',
    new_lab: '/hasil-lab.html',
    new_document: '/dokumen-medis.html',
    announcement: '/info-terbaru.html'
};

// Links that name no real destination: the bare home page, and the old announcement anchor
// "#pengumuman" (no such section exists, 12 Dec 2026). Decide by type instead.
const VAGUE_PATHS = new Set(['/patient-menu.html', '/patient-menu.html#pengumuman']);

function parseData(data) {
    if (data && typeof data === 'object') return data;
    try { return JSON.parse(String(data || '{}')) || {}; } catch (_) { return {}; }
}

/** Same-site path (path + query + hash) of `link`, or null for other sites, javascript: and junk. */
export function sameSitePath(link, origin) {
    const text = String(link || '').trim();
    if (!text) return null;
    let url;
    try { url = new URL(text, origin); } catch (_) { return null; }
    if (url.origin !== origin || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;
    return url.pathname + url.search + url.hash;
}

/**
 * Href to open for a notification, or null to stay (no destination, or the page already open).
 * options = { origin, currentPath }
 */
export function notificationDestination(item, options = {}) {
    if (!item) return null;
    const origin = options.origin || (typeof window !== 'undefined' ? window.location.origin : '');
    const currentPath = options.currentPath || (typeof window !== 'undefined' ? window.location.pathname : '');
    const data = parseData(item.data);
    const useful = path => (path && !VAGUE_PATHS.has(path) ? path : null);
    let href = useful(sameSitePath(item.link, origin)) || useful(sameSitePath(data.link, origin));
    if (!href) {
        href = TYPE_PAGES[item.type] || null;
        if (!href && item.type === 'document') {
            const title = String(item.title || '').toLowerCase();
            href = title.includes('usg') ? '/album-usg.html' : title.includes('lab') ? '/hasil-lab.html' : '/dokumen-medis.html';
        }
    }
    if (!href) return null;
    // A bare link to the page that is already open would only reload it.
    if (href === currentPath) return null;
    return href;
}

if (typeof window !== 'undefined') {
    window.PatientNotificationLink = { notificationDestination, sameSitePath };
}
