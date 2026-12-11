'use strict';

// Text checks of the portal bill modal, the pop up hand-off, Riwayat Kunjungan and the pay page
// (spec 2026-12-10-clinic-bill-portal-after-invoice, sections 4, 4a, 5 and 6).

const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../../..');
const read = (...segments) => fs.readFileSync(path.join(repoRoot, ...segments), 'utf8').replace(/\r\n/g, '\n');
const modalPath = ['public', 'scripts', 'clinic-bill-modal.js'];

describe('clinic bill modal (public/scripts/clinic-bill-modal.js)', () => {
    const source = () => read(...modalPath);

    test('is a plain script that exposes open() and openFromQuery()', () => {
        const script = source();
        expect(script).not.toMatch(/^\s*(import|export)\s/m);
        expect(script).toContain('window.ClinicBillModal');
        expect(script).toMatch(/open:\s*open\b/);
        expect(script).toMatch(/openFromQuery:\s*openFromQuery\b/);
        expect(script).toContain("get('tagihan')");
        expect(script).toContain("get('tambahan')");
    });

    test.each([
        'Tagihan Klinik Privat dr. Dibya',
        'Tagihan Tambahan Klinik Privat dr. Dibya',
        'Total tagihan',
        'Dipotong dari saldo',
        'Yang perlu dibayar',
        'Lihat Invoice (PDF)',
        'Pilih cara bayar',
        'Virtual Account (transfer bank)',
        'QRIS (scan dari aplikasi bank atau e-wallet)',
        'Bayar tunai di kasir',
        'Silakan bayar di kasir.',
        'Sebutkan nama Anda ke kasir. Jumlah yang dibayar: ',
        'Bayar online saja',
        'Anda sudah membuat pembayaran ',
        ' untuk tagihan ini. Kalau membayar tunai, jangan bayar ',
        ' itu, supaya tidak terbayar dua kali.',
        'Tagihan sedang disiapkan. Silakan tunggu dipanggil kasir.',
        'Tagihan sudah lunas. Terima kasih.',
        'Lanjutkan pembayaran ',
        'Tagihan berubah. Muat ulang halaman.',
        // va_reason copy, same words as the pay page
        'Tagihan sedang diperbarui. Silakan tanyakan ke kasir.',
        'Saldo Anda cukup untuk tagihan ini.',
        'Bayar dengan saldo',
        'Tagihan lunas dibayar dengan saldo.',
        'Tagihan langsung lunas.',
        'Sisa tagihan di bawah Rp10.000. Silakan bayar di kasir.',
        'Pembayaran tagihan dari portal belum tersedia. Silakan bayar di kasir.',
        'Selesaikan dulu pembayaran tagihan sebelumnya.'
    ])('shows the copy verbatim: %s', copy => {
        expect(source()).toContain(copy);
    });

    test('offers Bayar only for a confirmed bill with an amount due', () => {
        const script = source();
        expect(script).toMatch(/status === 'confirmed' && Number\(bill\.amount_due_idr\) > 0/);
        expect(script).toContain('>Bayar<');
    });

    test('reads the bill, the visit bill and records cash through the patient routes, never cached', () => {
        const script = source();
        expect(script).toContain("'/api/patient/checkup-prepay'");
        expect(script).toContain("'/api/patient/visits/'");
        expect(script).toContain("'/bill/' + encodeURIComponent(");
        expect(script).toContain("'/additional/'");
        expect(script).toContain("'/cash'");
        expect(script).toContain("method: 'POST'");
        expect(script).toContain("'_t=' + Date.now()");
        expect(script).toContain("'Cache-Control': 'no-cache'");
        expect(script).toContain('PatientSession');
    });

    test('a cash answer without cash_chosen_at reloads the bill', () => {
        const script = source();
        expect(script).toMatch(/if \(!data\.cash_chosen_at\)/);
    });

    test('lists only enabled VA banks and hands VA / QRIS to the pay page with the chosen method', () => {
        const script = source();
        expect(script).toContain("method.type === 'va'");
        expect(script).toContain("method.type === 'qris'");
        expect(script).toContain("'/bayar-estimasi.html?tagihan='");
        expect(script).toContain("'&tambahan='");
        expect(script).toContain("'&method='");
    });

    test('opens the invoice as JSON + window.open, never as a blob', () => {
        const script = source();
        expect(script).toContain("'/invoice'");
        expect(script).toContain('downloadUrl');
        expect(script).toContain("window.open(");
        expect(script).toContain("'_blank'");
        expect(script).not.toContain('.blob()');
    });

    test('uses no vh units (WebView) and no technical words in patient copy', () => {
        const script = source();
        expect(script).not.toMatch(/\d\s*vh\b/);
        const quoted = script.match(/'[^'\n]*'/g) || [];
        const visible = quoted.filter(text => /\s/.test(text) && /[A-Z]/.test(text.charAt(1)));
        visible.forEach(text => expect(text).not.toMatch(/\b(order|gateway|callback)\b/i));
    });
});

describe('notification pop up opens the bill modal', () => {
    const source = () => read('public', 'scripts', 'patient-shell', 'features', 'notification-controller.js');

    test('a bill link shows the title only with "Lihat tagihan" and loads the modal on demand', () => {
        const script = source();
        expect(script).toContain("'/riwayat-kunjungan.html?tagihan='");
        expect(script).toContain('Lihat tagihan');
        expect(script).toContain('/scripts/clinic-bill-modal.js');
        expect(script).toContain('ClinicBillModal.open(');
        expect(script).toContain('dismissPopup(');
    });

    test('markRead follows a bill link to Riwayat Kunjungan', () => {
        const script = source();
        const markRead = script.slice(script.indexOf('async function markRead'), script.indexOf('async function markAllRead'));
        // Bill links (/riwayat-kunjungan.html?tagihan=...) go through the shared rule (PatientNotificationLink.test.js).
        expect(markRead).toContain('const href = notificationDestination(item);');
        expect(markRead).toContain('window.location.assign(href)');
    });

    test('the patient menu shell is not edited for this (byte budget)', () => {
        expect(read('public', 'scripts', 'patient-menu-shell.js')).not.toContain('clinic-bill-modal');
    });
});

describe('Riwayat Kunjungan uses the bill modal and the patient invoice route', () => {
    const page = () => read('public', 'riwayat-kunjungan.html');

    test('loads the modal script and opens it from ?tagihan=', () => {
        const html = page();
        expect(html).toContain('<script src="/scripts/clinic-bill-modal.js?v=');
        expect(html).toContain('ClinicBillModal.open(');
        expect(html).toContain("get('tagihan')");
    });

    test('Lihat Invoice calls the new invoice route instead of the broken document link', () => {
        const html = page();
        expect(html).not.toContain('dokumen-medis.html?type=invoice');
        expect(html).toContain('ClinicBillModal.openInvoice(');
    });

    test('shows status and payment words from the server', () => {
        const html = page();
        expect(html).toContain('payment_label');
        expect(html).toContain('status_label');
    });
});

describe('pay page: method hand-off, VA copy buttons and Unduh QRIS', () => {
    const source = () => read('public', 'scripts', 'checkup-prepay.js');

    test('reads ?method= and starts the bill checkout once when no payment is open', () => {
        const script = source();
        expect(script).toContain("query.get('method')");
        expect(script).toContain('autoCheckoutStarted');
        expect(script).toContain('history.replaceState');
    });

    test('a bill VA order renders the number, "Salin nomor", "Salin" for the amount and the steps', () => {
        const script = source();
        expect(script).toContain('id="pm-va-number"');
        expect(script).toContain('data-action="copy">Salin nomor</button>');
        expect(script).toContain('data-action="copy-amount">Salin</button>');
        expect(script).toContain('instructionsFor(order)');
        expect(script).toContain('Salin manual nomor di layar');
    });

    test('an open bill order is shown whatever va_allowed is; checkout stays gated by va_allowed', () => {
        const script = source();
        expect(script).toContain('if (state.bill && state.bill.open_order) {');
        expect(script).not.toContain('state.bill.va_allowed && state.bill.open_order');
        expect(script).toContain('if (state.busy || !state.billMethod || !state.bill || !state.bill.va_allowed) return;');
    });

    test('a missing VA number says so instead of a dash', () => {
        const script = source();
        expect(script).toContain('Nomor VA belum tersedia. Muat ulang halaman.');
        expect(script).not.toContain("order.va_number || '-'");
    });

    test('Unduh QRIS draws a white JPG with amount, expiry and clinic name', () => {
        const script = source();
        expect(script).toContain('Unduh QRIS');
        expect(script).toContain('Unduh, lalu buka aplikasi bank atau e-wallet Anda dan pilih QRIS dari galeri.');
        expect(script).toContain("'image/jpeg', 0.92");
        expect(script).toContain('Berlaku sampai ');
        expect(script).toContain('Klinik Privat dr. Dibya');
        expect(script).toContain("'#ffffff'");
        expect(script).toContain("'qris-' + ");
        expect(script).toContain("'.jpg'");
        expect(script).toContain("timeZone: 'Asia/Jakarta'");
    });
});

describe('bill pop up while the portal is already open', () => {
    const controller = require('fs').readFileSync(
        require('path').join(__dirname, '../../../../public/scripts/patient-shell/features/notification-controller.js'), 'utf8');

    test('re-checks pending pop ups when the app returns to the front and every 30 s', () => {
        expect(controller).toContain("document.addEventListener('visibilitychange', checkPopupWhileOpen)");
        expect(controller).toContain("window.addEventListener('focus', checkPopupWhileOpen)");
        expect(controller).toContain('window.setInterval(checkPopupWhileOpen, POPUP_WATCH_MS)');
        expect(controller).toContain('const POPUP_WATCH_MS = 30000;');
    });

    test('an automatic check never repeats a pop up or covers another dialog', () => {
        expect(controller).toContain('if (options.auto && (shownPopups.has(String(item.id)) || anotherDialogOpen())) return;');
        expect(controller).toContain("#modal-overlay.active, #clinic-bill-modal[aria-hidden=\"false\"], #attendance-confirm-overlay");
    });
});

describe('Bayar dengan saldo (spec 2026-12-10 payment choice)', () => {
    const source = () => read(...modalPath);
    test('offered only when saldo covers a confirmed bill, and posts to the saldo route', () => {
        const script = source();
        expect(script).toMatch(/bill\.status === 'confirmed' && bill\.va_reason === 'covered_by_saldo'/);
        expect(script).toContain("data-cbm=\"saldo\"");
        expect(script).toContain("billBase(state.mrId, state.additionalId) + '/saldo', { method: 'POST' }");
        expect(script).toMatch(/action === 'saldo-pay'\) \{\s*paySaldo\(\);/);
    });

    test('a 409 (saldo changed, day closed, already paid) reloads the bill with the server message', () => {
        const script = source();
        const body = script.slice(script.indexOf('async function paySaldo()'), script.indexOf('async function openInvoice('));
        expect(body).toMatch(/error\.status === 409 \|\| error\.status === 404/);
        expect(body).toContain('await reload(error.message || COPY.changed);');
    });
});
