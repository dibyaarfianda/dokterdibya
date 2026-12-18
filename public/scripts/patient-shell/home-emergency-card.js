// Beranda line "Kartu darurat" (18 Dec 2026): shown only when the server says the card is available
// for this patient (gate EMERGENCY_CARD_LIVE and the pilot list). Loaded by home-visits.js with a
// dynamic import, so the home shell file does not grow. The flag lets the Dokumen sheet show its item.

export const EMERGENCY_CARD_FLAG = 'emergency_card_available';
const SECTION_ID = 'home-emergency-card-section';

function setFlag(storage, on) {
    try {
        if (on) storage.setItem(EMERGENCY_CARD_FLAG, '1');
        else storage.removeItem(EMERGENCY_CARD_FLAG);
    } catch (_) { /* private mode: the sheet item just stays hidden */ }
}

/** Adds the line under the visit panel when the card is available. Resolves true when it is shown. */
export async function loadHomeEmergencyCard(doc, fetchJson, storage = globalThis.sessionStorage) {
    const anchor = doc.getElementById('home-visit-section');
    if (!anchor) return false;
    let data;
    try {
        data = await fetchJson('/api/patient/emergency-card');
    } catch (_) {
        return false;
    }
    const available = !!(data && data.success && data.available);
    setFlag(storage, available);
    const existing = doc.getElementById(SECTION_ID);
    if (!available) {
        if (existing) existing.remove();
        return false;
    }
    if (existing) return true;
    const section = doc.createElement('section');
    section.id = SECTION_ID;
    section.className = 'section';
    section.innerHTML = '<div class="status-panel show" id="home-emergency-card-panel">'
        + '<div class="status-icon"><i class="fa-solid fa-id-card"></i></div>'
        + '<div class="status-body"><h3>Kartu darurat</h3><p>Ringkasan medis untuk bidan/dokter jaga</p></div>'
        + '<a class="home-visit-btn soundable" href="/kartu-darurat.html">Buka</a></div>';
    anchor.insertAdjacentElement('afterend', section);
    return true;
}
