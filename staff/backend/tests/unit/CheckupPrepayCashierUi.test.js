'use strict';

// Tahap 2: the cashier sees the saldo deduction before marking a bill paid, sends the amount
// it saw, reloads when the server says the saldo changed; the invoice prints the split.
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '../../../..');
const read = (...segments) => fs.readFileSync(path.join(repoRoot, ...segments), 'utf8').replace(/\r\n/g, '\n');
const component = read('staff', 'public', 'scripts', 'sunday-clinic', 'components', 'shared', 'billing.js');
const pdf = read('staff', 'backend', 'utils', 'pdf-generator.js');
const service = read('staff', 'backend', 'services', 'sunday-clinic', 'billing.js');

describe('cashier billing panel', () => {
    test('shows the saldo preview on a confirmed bill and the split on a paid bill', () => {
        expect(component).toContain('Saldo di muka ');
        expect(component).toContain('Sisa dibayar ');
        expect(component).toContain('Tandai Lunas (sisa ');
        expect(component).toContain("'Dibayar dari saldo'");
        expect(component).toContain("'Dibayar tunai/transfer'");
        expect(component).toMatch(/prepay\.mode === 'preview'/);
        expect(component).toMatch(/prepay\.mode === 'used'/);
    });

    test('mark-paid sends the amount the cashier saw and reloads on 409', () => {
        const start = component.indexOf("getElementById('btn-mark-paid')");
        const handler = component.slice(start, component.indexOf('// 6.', start) > -1 ? component.indexOf('// 6.', start) : start + 4000);
        expect(handler).toContain('/mark-paid');
        expect(handler).toMatch(/expected_prepay_idr: /);
        expect(handler).toMatch(/response\.status === 409/);
        expect(handler).toContain("window.handleSectionChange('billing'");
        expect(handler).toContain('dari saldo, sisa ');
    });

    test('prepay amounts are formatted and never injected as raw server text', () => {
        const start = component.indexOf('const prepayInfo');
        expect(start).toBeGreaterThan(-1);
        const block = component.slice(start, component.indexOf(';\n', component.indexOf('prepayHtml', start)) + 2);
        expect(block).toMatch(/formatRupiahLocal\(/);
        expect(block).not.toMatch(/\$\{prepay\.[a-z_]+\}/);
    });
});

describe('invoice PDF', () => {
    test('prints the saldo split for paid bills and the planned deduction for confirmed bills', () => {
        expect(pdf).toContain('Dibayar dari saldo di muka');
        expect(pdf).toContain('Dibayar tunai/transfer');
        expect(pdf).toContain('Perkiraan potongan saldo');
        expect(pdf).toContain('(dipotong saat pelunasan)');
    });

    test('the print route hands the coverage to the PDF', () => {
        const start = service.indexOf('async function postBillingByMrIdPrintInvoice');
        const body = service.slice(start, service.indexOf('async function getBillingByMrIdAdditional', start));
        expect(body).toMatch(/prepay: await withOnlinePayment\(await forBilling\(connection, billing\)/);
        // The VA/QRIS order that made the bill lunas is printed as an online payment.
        expect(body).toContain('await loadOnlinePaymentForInvoice(normalizedMrId, billing, connection)');
    });
});

describe('additional bill payment modal "Saldo pasien"', () => {
    const start = component.indexOf('function ensureAdditionalBillingPaymentModal');
    const end = component.indexOf('async function runAdditionalBillingAction', start);
    const modal = component.slice(start, end);

    test('offers Saldo pasien, shows the usable saldo and disables it when short', () => {
        expect(start).toBeGreaterThan(-1);
        expect(modal).toContain('<option value="saldo">Saldo pasien</option>');
        expect(modal).toContain('Saldo tersedia ');
        expect(modal).toMatch(/saldoUsable < total|saldoUsable < Math\.ceil/);
        expect(modal).toMatch(/option\.disabled = /);
    });

    test('sends expected_saldo_idr only for saldo and reloads on 409', () => {
        expect(modal).toMatch(/expected_saldo_idr/);
        expect(modal).toMatch(/method === 'saldo'/);
        expect(modal).toMatch(/response\.status === 409/);
        expect(modal).toContain('refreshBillingSection()');
        expect(component).toMatch(/saldo_usable_idr/);
        expect(component).toMatch(/saldoUsableIdr/);
    });
});

describe('bill card: patient payment choice and open QRIS (spec 4a, 6)', () => {
    const start = component.indexOf('function wibTime(');
    const end = component.indexOf('// --- end bill portal status ---', start);
    const helpers = component.slice(start, end);
    const { billPortalStatus } = new Function(helpers + '\nreturn { billPortalStatus };')();
    const shown = '2026-12-10T03:00:00Z';
    const future = new Date(Date.now() + 30 * 60 * 1000).toISOString();

    test('the component holds the exact staff copy', () => {
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);
        for (const copy of [
            'Belum terlihat di HP pasien. Cetak invoice untuk mengirim tagihan ke pasien.',
            'Invoice dicetak. Tagihan sudah dikirim ke HP pasien.',
            'Pasien belum memilih cara bayar. Minta pasien membuka portal dan memilih cara bayar.',
            'Pasien memilih bayar tunai (',
            'Pasien sedang membayar online (',
            'belum masuk. Tanyakan dulu sebelum menerima tunai.',
            'Lunas otomatis, dibayar online ('
        ]) expect(component).toContain(copy);
    });

    test('confirmed, not shown', () => {
        expect(billPortalStatus({ status: 'confirmed' }).text)
            .toBe('Belum terlihat di HP pasien. Cetak invoice untuk mengirim tagihan ke pasien.');
    });

    test('shown, no choice, no open payment', () => {
        expect(billPortalStatus({ status: 'confirmed', portal_shown_at: shown }).text)
            .toBe('Pasien belum memilih cara bayar. Minta pasien membuka portal dan memilih cara bayar.');
    });

    test('cash chosen shows the WIB time with a dot', () => {
        expect(billPortalStatus({ status: 'confirmed', portal_shown_at: shown, patient_cash_chosen_at: '2026-12-10T03:42:00Z' }).text)
            .toBe('Pasien memilih bayar tunai (10.42)');
    });

    test('an open online payment wins over an older cash choice; a newer cash choice wins; QR only for QRIS', () => {
        const va = { status: 'pending', method_type: 'va', method_label: 'VA BNI', amount_idr: 155000, expires_at: future, created_at: '2026-12-10T03:05:00Z' };
        expect(billPortalStatus({ status: 'confirmed', portal_shown_at: shown, patient_cash_chosen_at: '2026-12-10T03:10:00Z', va_payment: va }).text)
            .toBe('Pasien memilih bayar tunai (10.10)');
        const vaStatus = billPortalStatus({ status: 'confirmed', portal_shown_at: shown, patient_cash_chosen_at: shown, va_payment: va });
        expect(vaStatus.text).toBe('Pasien sedang membayar online (VA BNI), belum masuk. Tanyakan dulu sebelum menerima tunai.');
        expect(vaStatus.qr).toBeNull();
        const qris = { status: 'pending', method_type: 'qris', method_label: 'QRIS', amount_idr: 155000, expires_at: '2026-12-10T04:47:00Z', qr_string: 'QRDATA' };
        const qrStatus = billPortalStatus({ status: 'confirmed', portal_shown_at: shown, va_payment: qris }, new Date('2026-12-10T04:00:00Z'));
        expect(qrStatus.text).toBe('Pasien sedang membayar online (QRIS), belum masuk. Tanyakan dulu sebelum menerima tunai.');
        expect(qrStatus.qr).toEqual({ qrString: 'QRDATA', amountIdr: 155000, expiresTime: '11.47' });
    });

    test('expired or other-state orders fall back to the choice lines', () => {
        const expired = { status: 'expired', method_type: 'qris', method_label: 'QRIS', qr_string: null };
        expect(billPortalStatus({ status: 'confirmed', portal_shown_at: shown, va_payment: expired }).text)
            .toBe('Pasien belum memilih cara bayar. Minta pasien membuka portal dan memilih cara bayar.');
    });

    test('paid by the online payment', () => {
        const paid = { status: 'paid', method_type: 'qris', method_label: 'QRIS', paid_at: '2026-12-10T03:47:00Z', bill_paid_by_va: true };
        expect(billPortalStatus({ status: 'paid', va_payment: paid }).text).toBe('Lunas otomatis, dibayar online (QRIS) 10.47');
        expect(billPortalStatus({ status: 'paid', va_payment: { ...paid, bill_paid_by_va: false } }).text).toBe('');
        expect(billPortalStatus({ status: 'paid' }).text).toBe('');
        expect(billPortalStatus({ status: 'cancelled', portal_shown_at: shown }).text).toBe('');
        expect(billPortalStatus({ status: 'draft' }).text).toBe('');
    });

    test('the main card and additional rows render the status and hydrate QR images with the staff vendor library', () => {
        expect(component).toContain('${portalStatusHtml}');
        expect(component).toMatch(/renderBillPortalStatus\(billing\)/);
        expect(component).toContain("import('../../../vendor/qrcode.esm.js')");
        expect(component).toContain("hydrateBillQrisImages(document.querySelector('.sc-billing-section'))");
        expect(component).not.toMatch(/hydrateBillQrisImages\(\s*\)/);
        expect(component).not.toContain('async function hydrateBillQrisImages(root = document)');
    });

    const PAID_INTO_SALDO = 'Pembayaran online sudah diterima dan masuk saldo pasien. Pakai "Pasien mengganti pembayaran", lalu Tandai Lunas.';

    test('confirmed bill whose own newest order is paid (auto-lunas failed): saldo line, never "belum memilih"', () => {
        const paid = { status: 'paid', method_type: 'va', method_label: 'VA BNI', paid_at: '2026-12-10T03:47:00Z', bill_paid_by_va: false };
        // Main bill shape and additional bill shape (additional rows have no other line).
        for (const bill of [
            { status: 'confirmed', portal_shown_at: shown, va_payment: paid },
            { id: 12, reference_number: 'ADD-1', status: 'confirmed', portal_shown_at: shown, patient_cash_chosen_at: shown, va_payment: paid }
        ]) {
            const result = billPortalStatus(bill);
            expect(result.text).toBe(PAID_INTO_SALDO);
            expect(result.tone).toBe('warning');
            expect(result.qr).toBeNull();
        }
    });

    test('additional rows render the status line; the main card drops it when the vaHtml saldo warning shows', () => {
        const panelStart = component.indexOf('function renderAdditionalBillingPanel(');
        const panel = component.slice(panelStart, component.indexOf('export default', panelStart));
        expect(panel).toContain("const portalStatusHtml = renderBillPortalStatus(billing, '')");
        expect(panel).toContain('${portalStatusRow}');
        expect(component).toMatch(/const portalStatusHtml = status === 'confirmed' && vaOrder && vaOrder\.status === 'paid'\s*\? ''\s*: renderBillPortalStatus\(billing\);/);
        expect(component).toContain('— masuk saldo. Pakai "Pasien mengganti pembayaran", lalu Tandai Lunas.');
    });

    test('the main card VA times use the same HH.MM WIB format as the status line', () => {
        const start = component.indexOf('const vaTime = (value) => {');
        const block = component.slice(start, component.indexOf('};', start));
        expect(block).toContain('return wibTime(date);');
        expect(block).not.toContain('Intl.DateTimeFormat');
    });

    test('the print handlers toast only when portal_sent is true', () => {
        const toastUses = component.split("'Invoice dicetak. Tagihan sudah dikirim ke HP pasien.'").length - 1;
        expect(toastUses).toBeGreaterThanOrEqual(1);
        expect(component).toMatch(/data\.portal_sent === true/);
        expect(component).toMatch(/result\.portal_sent === true/);
    });
});

describe('paid bill line: online payment shown as QRIS/VA, not saldo', () => {
    const start = component.indexOf('function wibTime(');
    const end = component.indexOf('// --- end bill portal status ---', start);
    const { paidSplitParts } = new Function(component.slice(start, end) + '\nreturn { paidSplitParts };')();
    const qris = { status: 'paid', bill_paid_by_va: true, amount_idr: 30000, method_label: 'QRIS' };

    test('a bill paid fully by QRIS reads "Dibayar online (QRIS)"', () => {
        expect(paidSplitParts(30000, 0, qris)).toEqual([{ label: 'Dibayar online (QRIS)', amount: 30000 }]);
    });

    test('saldo the patient already had stays saldo; the VA part is named', () => {
        const va = { status: 'paid', bill_paid_by_va: true, amount_idr: 150000, method_label: 'VA Maybank (bisa dari bank lain)' };
        expect(paidSplitParts(200000, 0, va)).toEqual([
            { label: 'Dibayar online (VA Maybank)', amount: 150000 },
            { label: 'Dibayar dari saldo', amount: 50000 }
        ]);
    });

    test('cashier paths are unchanged', () => {
        expect(paidSplitParts(50000, 155000, null)).toEqual([
            { label: 'Dibayar dari saldo', amount: 50000 },
            { label: 'Dibayar tunai/transfer', amount: 155000 }
        ]);
        // VA money that arrived after a cash payment is not the bill's payment.
        expect(paidSplitParts(50000, 155000, { ...qris, bill_paid_by_va: false })[0].label).toBe('Dibayar dari saldo');
    });
});

describe('bill card button follows the patient choice (spec 2026-12-10 payment choice)', () => {
    const start = component.indexOf('function wibTime(');
    const end = component.indexOf('// --- end bill portal status ---', start);
    const { billPaymentAction, switchPaymentConfirmText } = new Function(component.slice(start, end) + '\nreturn { billPaymentAction, switchPaymentConfirmText };')();
    const now = new Date('2026-12-10T03:30:00Z');
    const openVa = { status: 'pending', method_type: 'va', method_label: 'VA BNI', amount_idr: 155000, created_at: '2026-12-10T03:10:00Z', expires_at: '2026-12-10T06:10:00Z' };
    const openQris = { ...openVa, method_type: 'qris', method_label: 'QRIS' };

    test('no choice: disabled "Pilih pembayaran", link shown', () => {
        expect(billPaymentAction({ status: 'confirmed', portal_shown_at: now }, {}, now))
            .toEqual({ state: 'choose', label: 'Pilih pembayaran', enabled: false, note: '', canSwitch: true });
    });

    test('cash: "Tandai Lunas" with note Tunai, no link', () => {
        expect(billPaymentAction({ status: 'confirmed', patient_cash_chosen_at: '2026-12-10T03:00:00Z' }, {}, now))
            .toEqual({ state: 'cash', label: 'Tandai Lunas', enabled: true, note: 'Tunai', canSwitch: false });
    });

    test('cash with partial saldo, and saldo covering the bill', () => {
        const cash = { status: 'confirmed', patient_cash_chosen_at: '2026-12-10T03:00:00Z' };
        expect(billPaymentAction(cash, { deduct: 50000, remaining: 155000 }, now).note).toBe('Saldo Rp50.000 + Tunai Rp155.000');
        expect(billPaymentAction(cash, { deduct: 205000, remaining: 0 }, now).note).toBe('Saldo');
    });

    test('open VA / QRIS: disabled "Menunggu pembayaran pasien" with the method; bank name without "VA" and note', () => {
        const va = billPaymentAction({ status: 'confirmed', va_payment: openVa }, {}, now);
        expect(va).toMatchObject({ state: 'waiting', label: 'Menunggu pembayaran pasien', enabled: false, note: 'Virtual Account BNI', canSwitch: true });
        expect(billPaymentAction({ status: 'confirmed', va_payment: openQris }, {}, now).note).toBe('QRIS');
        const ovo = { ...openVa, method_type: 'ewallet', method_label: 'OVO' };
        expect(billPaymentAction({ status: 'confirmed', va_payment: ovo }, {}, now).note).toBe('OVO');
        const maybank = { ...openVa, method_label: 'VA Maybank (bisa dari bank lain)' };
        expect(billPaymentAction({ status: 'confirmed', va_payment: maybank }, { deduct: 50000, remaining: 155000 }, now).note)
            .toBe('Saldo Rp50.000 + Virtual Account Maybank');
    });

    test('cash newer than the open VA wins (staff switch); older cash does not', () => {
        expect(billPaymentAction({ status: 'confirmed', patient_cash_chosen_at: '2026-12-10T03:20:00Z', va_payment: openVa }, {}, now).state).toBe('cash');
        expect(billPaymentAction({ status: 'confirmed', patient_cash_chosen_at: '2026-12-10T03:00:00Z', va_payment: openVa }, {}, now).state).toBe('waiting');
    });

    test('an expired VA falls back to the choice; paid and other states return null', () => {
        const expired = { ...openVa, expires_at: '2026-12-10T03:20:00Z' };
        expect(billPaymentAction({ status: 'confirmed', va_payment: expired }, {}, now).state).toBe('choose');
        expect(billPaymentAction({ status: 'paid' }, {}, now)).toBeNull();
        expect(billPaymentAction({ status: 'draft' }, {}, now)).toBeNull();
    });

    test('the switch confirm text warns about the open online payment', () => {
        expect(switchPaymentConfirmText({ state: 'choose' })).toBe('Ubah ke bayar di kasir?');
        const waiting = billPaymentAction({ status: 'confirmed', va_payment: openVa }, {}, now);
        expect(switchPaymentConfirmText(waiting)).toBe('Ubah ke bayar di kasir?\n\nVA BNI masih bisa dibayar sampai 13.10. Kalau pasien tetap membayarnya, uang masuk ke saldo pasien.');
    });

    test('the card wires the button, note and link', () => {
        expect(component).toContain('Pasien mengganti pembayaran');
        expect(component).toContain('id="btn-mark-paid-waiting"');
        expect(component).toContain("data-additional-billing-action=\"switch-pay\"");
        expect(component).toContain('/payment-choice');
        expect(component).toMatch(/if \(action === 'switch-pay'\)/);
    });
});
