// Beranda card "Kunjungan terakhir" (11 Dec 2026): one tap to the visit history, and "Bayar tagihan"
// straight to the bill modal when a Klinik Privat bill is still unpaid. Data: GET /api/patient/visits.

const VISITS_PAGE = '/riwayat-kunjungan.html';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function visitTime(visit) {
    const time = new Date(visit && visit.visit_date).getTime();
    return Number.isFinite(time) ? time : 0;
}

/** The visit to show: the newest one with an unpaid bill, else the newest visit, else null. */
export function pickHomeVisit(visits) {
    const list = (Array.isArray(visits) ? visits : []).filter(v => v && v.mr_id);
    if (!list.length) return null;
    const sorted = list.slice().sort((a, b) => visitTime(b) - visitTime(a));
    return sorted.find(v => v.unpaid_bill) || sorted[0];
}

export function formatVisitDate(value) {
    const d = new Date(value);
    if (!Number.isFinite(d.getTime())) return '-';
    return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function rupiah(amount) {
    return 'Rp' + Math.round(Number(amount) || 0).toLocaleString('id-ID');
}

/** Text and links for the card. */
export function homeVisitView(visit) {
    const where = visit.location_short || visit.location_name || 'Klinik Privat';
    const desc = `${formatVisitDate(visit.visit_date)} · ${where}`;
    const unpaid = visit.unpaid_bill;
    if (unpaid) {
        const due = !unpaid.additional_billing_id && visit.bill ? Number(visit.bill.amount_due_idr) || 0 : 0;
        const query = `?tagihan=${encodeURIComponent(unpaid.mr_id || visit.mr_id)}`
            + (unpaid.additional_billing_id ? `&tambahan=${encodeURIComponent(unpaid.additional_billing_id)}` : '');
        return {
            title: 'Tagihan belum dibayar',
            desc: due > 0 ? `${desc} · ${rupiah(due)}` : desc,
            action: { label: 'Bayar', href: VISITS_PAGE + query },
            warning: true
        };
    }
    return {
        title: 'Kunjungan terakhir',
        desc,
        action: { label: 'Lihat', href: `${VISITS_PAGE}?mr=${encodeURIComponent(visit.mr_id)}` },
        warning: false
    };
}

/** Fills #home-visit-panel; hides it when there is no visit or the request fails. Resolves true when shown. */
export async function loadHomeVisits(token, { fetchImpl = (...args) => fetch(...args), doc = document } = {}) {
    const panel = doc.getElementById('home-visit-panel');
    if (!panel) return false;
    const hide = () => { panel.classList.remove('show', 'warning'); return false; };
    if (!token) return hide();
    const headers = { 'Authorization': 'Bearer ' + token, 'Cache-Control': 'no-cache' };
    // The "Kartu darurat" line lives in its own module; it never delays or breaks the visit card.
    import('./home-emergency-card.js?v=20261229kronologi1')
        .then((mod) => mod.loadHomeEmergencyCard(doc, (url) => fetchImpl(url + '?_t=' + Date.now(), { headers }).then((r) => r.json())))
        .catch(() => {});
    // "Kesehatan saya" (patients without an ongoing pregnancy) is also its own module and fails silent.
    import('./home-gyn-cards.js?v=20261229kronologi1')
        .then((mod) => mod.loadHomeGynCards(doc, (url) => fetchImpl(url + '?_t=' + Date.now(), { headers }).then((r) => r.json()), undefined, { token }))
        .catch(() => {});
    try {
        const response = await fetchImpl('/api/patient/visits?_t=' + Date.now(), { headers });
        if (!response.ok) return hide();
        const data = await response.json();
        const visit = data && data.success ? pickHomeVisit(data.data) : null;
        if (!visit) return hide();
        const view = homeVisitView(visit);
        doc.getElementById('home-visit-title').textContent = view.title;
        doc.getElementById('home-visit-desc').textContent = view.desc;
        const action = doc.getElementById('home-visit-action');
        action.textContent = view.action.label;
        action.setAttribute('href', view.action.href);
        panel.classList.toggle('warning', view.warning);
        panel.classList.add('show');
        return true;
    } catch (_) {
        return hide();
    }
}
