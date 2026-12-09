const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../../..');
const read = (...segments) => fs.readFileSync(path.join(repoRoot, ...segments), 'utf8').replace(/\r\n/g, '\n');

describe('staff panel walk-in booking (Klinik Privat page)', () => {
    const script = read('staff', 'public', 'scripts', 'klinik-private.js');
    const html = read('staff', 'public', 'index-adminlte.html');
    const kelola = read('staff', 'public', 'scripts', 'kelola-appointment.js');

    test('creates the booking through the walk-in endpoint with the file token helper', () => {
        expect(script).toContain('`${API_BASE}/walk-in`');
        const start = script.indexOf('window.saveWalkInBooking = ');
        expect(start).toBeGreaterThan(-1);
        const body = script.slice(start, start + 2500);
        expect(body).toContain('getToken()');
        expect(body).toContain("method: 'POST'");
        expect(body).toContain('patient_id');
        expect(body).toContain('appointment_date');
        expect(body).toContain('consultation_category');
        expect(body).toContain('chief_complaint');
        expect(script).not.toMatch(/localStorage\.getItem\(['"]vps_auth_token/);
    });

    test('success toast passes the message first (toast.js signature: message, type)', () => {
        expect(script).toContain("window.showToast('Booking walk-in tersimpan', 'success')");
        expect(script).not.toContain("window.showToast('success', 'Booking walk-in");
    });

    test('walk-in list is sorted by date then id', () => {
        expect(script).toMatch(/walkIn\.appointments = filterAndSortAppointments\(data\.appointments\)\.sort\(/);
        expect(script).toContain('Number(a.id) - Number(b.id)');
    });

    test('the four handlers are exported on window', () => {
        for (const name of ['openWalkInBookingModal', 'searchWalkInPatient', 'selectWalkInPatient', 'saveWalkInBooking']) {
            expect(script).toMatch(new RegExp(`window\\.${name}\\s*=`));
        }
    });

    test('the booking button is rendered only with online_queue.write', () => {
        expect(script).toMatch(/addBtn\??\.classList\.toggle\('d-none', !hasAccountPermission\('online_queue\.write'\)\)/);
        expect(script).toMatch(/id="walk-in-add-btn"[^>]*onclick="window\.openWalkInBookingModal/);
    });

    test('the booking button is un-hidden in ensureElements, not only after the list renders', () => {
        const start = script.indexOf('function ensureElements()');
        const end = script.indexOf('hasInitialized = true;', start);
        expect(start).toBeGreaterThan(-1);
        expect(script.slice(start, end)).toMatch(/addBtn\?\.classList\.toggle\('d-none', !hasAccountPermission\('online_queue\.write'\)\)/);
    });

    test('walk-in rows use the same Periksa handler and are registered for its lookup', () => {
        expect(script).toContain('source=walk_in&from=');
        expect(script).toMatch(/walkIn\.appointments/);
        expect(script).toContain('window.handleKlinikPeriksa');
        expect(script).toContain('isWalkIn');
        expect(script).toContain('dateFormatted');
        expect(script).toContain('Belum ada booking walk-in');
    });

    test('today for the date input is built from local date parts, never toISOString', () => {
        expect(script).not.toContain('toISOString');
        expect(script).toMatch(/getFullYear\(\)[\s\S]{0,200}getMonth\(\)[\s\S]{0,200}getDate\(\)/);
    });

    test('markup is injected by klinik-private.js (idempotent), not kept in index-adminlte.html', () => {
        expect(html).not.toContain('walk-in-card-row');
        expect(html).not.toContain('modal-walk-in-booking');
        expect(script).toContain("anchor.insertAdjacentHTML('afterend', WALK_IN_CARD_HTML)");
        expect(script).toContain("body.insertAdjacentHTML('beforeend', WALK_IN_MODAL_HTML)");
        expect(script).toMatch(/if \(!document\.getElementById\('walk-in-card-row'\)\)/);
        expect(script).toMatch(/if \(!document\.getElementById\('modal-walk-in-booking'\)\)/);
        const ensure = script.slice(script.indexOf('function ensureElements()'));
        expect(ensure.indexOf('injectWalkInMarkup()')).toBeGreaterThan(-1);
        expect(ensure.indexOf('injectWalkInMarkup()')).toBeLessThan(ensure.indexOf("getElementById(`${clinic.prefix}"));
        expect(html.length).toBeLessThan(315000);
    });

    test('markup: card, modal, fields; no vh units in the modal', () => {
        for (const id of ['walk-in-card-row', 'walk-in-tbody', 'walk-in-empty', 'walk-in-add-btn', 'modal-walk-in-booking',
            'walk-in-patient-search', 'walk-in-patient-results', 'walk-in-date', 'walk-in-category', 'walk-in-complaint', 'walk-in-save-btn']) {
            expect(script).toContain(`id="${id}"`);
        }
        const modalStart = script.indexOf('const WALK_IN_MODAL_HTML');
        const modalEnd = script.indexOf('function injectWalkInMarkup', modalStart);
        expect(modalEnd).toBeGreaterThan(modalStart);
        expect(script.slice(modalStart, modalEnd)).not.toMatch(/\d\s*vh/);
        expect(script).toContain('style="max-height: 640px !important;"');
    });

    test('staff version is at least v529 and the same everywhere', () => {
        const version = Number((html.match(/window\.STAFF_CACHE_VERSION = 'v(\d+)'/) || [])[1]);
        expect(version).toBeGreaterThanOrEqual(529);
        expect(html).not.toContain(`v${version - 1}`);
        expect(read('staff', 'public', 'sw.js')).toContain(`const STAFF_PWA_VERSION = 'v${version}'`);
    });

    test('Kelola Appointment is null-safe for a walk-in row', () => {
        expect(kelola).toContain('Walk-in');
        expect(kelola).toContain('is_walk_in');
        expect(kelola).not.toMatch(/Slot \$\{apt\.slot_number\}/);
        expect(kelola).not.toContain('<strong>${apt.time}</strong>');
    });
});
