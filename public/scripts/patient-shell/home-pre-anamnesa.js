// Beranda booking panel line for the pre-visit anamnesa (spec 5.1 item 3). Fills
// #home-pre-anamnesa inside #quick-status for the same booking the panel shows
// (pickHomeBooking on /my-bookings). Renders nothing when the server says the feature is off,
// the booking is inactive or staff already opened the visit, and on any error.
import { pickHomeBooking } from './home-booking.js?v=20261214ketuban1';

const PAGE = '/siapkan-kunjungan.html?booking=';
const LINE_STYLE = 'display:inline-block;margin-top:4px;font-size:13px;font-weight:600;color:inherit;text-decoration:underline;';

export function preAnamnesaLine(data) {
    if (!data || data.available !== true || data.active !== true || data.locked) return null;
    const id = data.booking && data.booking.id;
    if (!/^\d+$/.test(String(id == null ? '' : id))) return null;
    const href = PAGE + id;
    const done = Number(data.progress && data.progress.done) || 0;
    const total = Number(data.progress && data.progress.total) || 0;
    // A sent form changed afterwards into an incomplete one (complete === false) asks to continue.
    if (data.status === 'submitted' && data.complete !== false) return { text: 'Anamnesa sudah diisi · Ubah', href };
    if (data.status === 'submitted') return { text: `Lanjutkan (${done} dari ${total})`, href };
    if (done > 0 && total > 0) return { text: `Lanjutkan (${done} dari ${total})`, href };
    return { text: 'Siapkan kunjungan', href };
}

function sessionToken() {
    if (typeof window === 'undefined' || !window.PatientSession) return '';
    if (window.PatientSession.isDemoMode && window.PatientSession.isDemoMode()) return '';
    return window.PatientSession.getToken() || '';
}

async function getJson(fetchImpl, url, token) {
    const response = await fetchImpl(url + (url.includes('?') ? '&' : '?') + '_t=' + Date.now(), {
        headers: { Authorization: 'Bearer ' + token, 'Cache-Control': 'no-cache' },
        cache: 'no-store'
    });
    if (!response || !response.ok) return null;
    return response.json();
}

export async function mountHomePreAnamnesa(bookingId, options = {}) {
    const doc = options.doc || (typeof document !== 'undefined' ? document : null);
    const host = doc && doc.getElementById('home-pre-anamnesa');
    if (!host) return null;
    host.replaceChildren();
    host.hidden = true;
    const fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    const token = options.token !== undefined ? options.token : sessionToken();
    if (!fetchImpl || !token || String(token).indexOf('mock-') === 0) return null;
    try {
        let id = bookingId;
        if (id == null) {
            const list = await getJson(fetchImpl, '/api/sunday-appointments/my-bookings?status=confirmed,pending,pending_confirmation', token);
            const booking = list && list.success ? pickHomeBooking(list.bookings || []) : null;
            id = booking ? booking.id : null;
        }
        if (!/^\d+$/.test(String(id == null ? '' : id))) return null;
        const body = await getJson(fetchImpl, '/api/patient/pre-anamnesa/' + id, token);
        const line = preAnamnesaLine(body && body.success ? body.data : null);
        if (!line) return null;
        const link = doc.createElement('a');
        link.setAttribute('href', line.href);
        link.setAttribute('style', LINE_STYLE);
        link.textContent = line.text;
        host.replaceChildren(link);
        host.hidden = false;
        return line;
    } catch (error) {
        return null;
    }
}
