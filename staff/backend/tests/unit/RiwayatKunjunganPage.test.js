const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '../../../../');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

describe('Riwayat Kunjungan on the native shell (source contract)', () => {
    const src = read('public/riwayat-kunjungan.html');

    test('native shell, no legacy retrofit', () => {
        expect(src).toMatch(/id="home-topbar"/);
        expect(src).toMatch(/id="home-bottom-nav"/);
        expect(src).not.toMatch(/legacy-tool-retrofit|patient-tool-retrofit\.js|class="nav-bar"/);
        expect(src).toMatch(/<h1 class="hero-title">Kunjungan saya\.<\/h1>/);
        expect(src).toMatch(/href="\/booking-klinik\.html"[\s\S]{0,200}Booking/);
    });

    test('same shell markers as saldo-saya.html, Jadwal tab active', () => {
        expect(src).toMatch(/<html lang="id" data-trial-nav="off">/);
        expect(src).toContain('window.__patientTrialHeaderInstalled = true;');
        expect(src).toContain('data-tool-shell-active="jadwal"');
        expect(src).toContain('<script src="/scripts/visit-booking-rules.js?v=20261210riwayat4"></script>');
    });

    test('upcoming uses the date rule and no_show renders', () => {
        expect(src).toMatch(/VisitBookingRules\.isUpcomingBooking\(/);
        expect(src).toMatch(/VisitBookingRules\.bookingStatusInfo\(/);
        expect(src).toMatch(/VisitBookingRules\.todayWib\(/);
        expect(src).toContain("b.status === 'no_show'");
    });

    test('card is not tappable, one Lihat Invoice per visit, Bayar only when unpaid', () => {
        expect(src).not.toMatch(/Ketuk untuk melihat tagihan|data-open-bill|openBillSheet/);
        expect(src).toMatch(/Lihat Invoice/);
        expect(src).toMatch(/Bayar tagihan/);
        expect(src.match(/Lihat Invoice/g)).toHaveLength(1);
        expect(src).toContain('visit.unpaid_bill');
    });

    test('deep links still work', () => {
        expect(src).toMatch(/get\('tagihan'\)/);
        expect(src).toMatch(/get\('tambahan'\)/);
        expect(src).toMatch(/get\('mr'\)[\s\S]{0,400}scrollIntoView/);
    });

    test('zoom lock kept', () => {
        expect(src).toMatch(/maximum-scale=1\.0, user-scalable=no/);
    });
});
