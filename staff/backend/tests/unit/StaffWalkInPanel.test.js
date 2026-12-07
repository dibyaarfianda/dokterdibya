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
        const start = script.indexOf('window.saveWalkInBooking');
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
        expect(script).toMatch(/addBtn\.classList\.toggle\('d-none', !hasAccountPermission\('online_queue\.write'\)\)/);
        expect(html).toMatch(/id="walk-in-add-btn"[^>]*onclick="window\.openWalkInBookingModal/);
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

    test('markup: card, modal, fields; no vh units in the modal', () => {
        for (const id of ['walk-in-card-row', 'walk-in-tbody', 'walk-in-empty', 'walk-in-add-btn', 'modal-walk-in-booking',
            'walk-in-patient-search', 'walk-in-patient-results', 'walk-in-date', 'walk-in-category', 'walk-in-complaint', 'walk-in-save-btn']) {
            expect(html).toContain(`id="${id}"`);
        }
        const modalStart = html.indexOf('id="modal-walk-in-booking"');
        const modalEnd = html.indexOf('<!-- Toast Notification Container -->', modalStart);
        expect(modalEnd).toBeGreaterThan(modalStart);
        expect(html.slice(modalStart, modalEnd)).not.toMatch(/\d\s*vh/);
    });

    test('staff version is bumped to v529 everywhere', () => {
        expect(html).not.toContain('v528');
        expect(html).toContain("window.STAFF_CACHE_VERSION = 'v529'");
        expect(read('staff', 'public', 'sw.js')).toContain("const STAFF_PWA_VERSION = 'v529'");
    });

    test('Kelola Appointment is null-safe for a walk-in row', () => {
        expect(kelola).toContain('Walk-in');
        expect(kelola).toContain('is_walk_in');
        expect(kelola).not.toMatch(/Slot \$\{apt\.slot_number\}/);
        expect(kelola).not.toContain('<strong>${apt.time}</strong>');
    });
});
