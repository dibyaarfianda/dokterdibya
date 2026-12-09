/**
 * Bayar di muka: a small panel toast when a patient's prepay order is paid (Tahap 2) or a patient
 * asks to withdraw saldo (Tahap 3).
 *
 * Backend: PremiumPaymentService → CheckupPrepayNotifier broadcasts 'checkup_prepay_paid', and
 * PatientRefundRequestService broadcasts 'checkup_prepay_refund_requested', and ClinicBillAutoPay
 * broadcasts 'clinic_bill_autopay_failed', to staff holding billing.view. The sidebar red dot for "Pembayaran di Muka" is refreshed by
 * shell/menu-new-badges.js on the same events. Panel only: no WhatsApp.
 */

const EVENT = 'checkup_prepay_paid';
const EVENT_REFUND_REQUESTED = 'checkup_prepay_refund_requested';
const EVENT_BILL_AUTOPAY_FAILED = 'clinic_bill_autopay_failed';
const METHOD_LABELS = {
    qris: 'QRIS',
    va_bni: 'VA BNI',
    va_bri: 'VA BRI',
    va_mandiri: 'VA Mandiri',
    va_bca: 'VA BCA',
    va_bsi: 'VA BSI',
    va_cimb: 'VA CIMB Niaga',
    va_permata: 'VA Permata',
    va_danamon: 'VA Danamon',
    va_maybank: 'VA Maybank',
    va_atm_bersama: 'ATM Bersama'
};

let socketBound = null;
let retryTimer = null;

function formatRupiah(amount) {
    const number = Math.round(Number(amount) || 0);
    return 'Rp ' + number.toLocaleString('id-ID', { maximumFractionDigits: 0 });
}

export function prepayToastText(event = {}) {
    const method = METHOD_LABELS[event.payment_method] || event.payment_method || 'Duitku';
    return 'Pembayaran di muka diterima: '
        + `${event.patientName || 'Pasien'} ${formatRupiah(event.amount_idr)} (${method})`
        + (event.gateway_mode === 'sandbox' ? ' (uji)' : '');
}

export function refundRequestToastText(event = {}) {
    return `Pengajuan pencairan saldo: ${event.patientName || 'Pasien'} ${formatRupiah(event.amount_idr)}`;
}

// A bill was paid online (VA or QRIS) but the bill could not be closed by itself; mrId can be null.
// kind 'already_paid': the bill was already lunas before the online payment arrived.
export function billAutopayFailedToastText(event = {}) {
    const visit = event.mrId ? ` untuk ${event.mrId}` : '';
    const fallback = event.kind === 'already_paid'
        ? 'Periksa saldo pasien.'
        : 'Tagihan belum dapat dilunasi otomatis.';
    const reason = String(event.reason || fallback).trim();
    const stop = /[.!?]$/.test(reason) ? '' : '.';
    if (event.kind === 'already_paid') {
        return `Pembayaran online${visit} diterima setelah tagihan lunas: ${reason}${stop}`;
    }
    return `Pembayaran online diterima${visit}, tagihan belum lunas otomatis: ${reason}${stop} Tandai lunas di kasir.`;
}

// options.warning: amber toast that stays until staff click it (no auto-dismiss).
function showToast(event, text = prepayToastText(event), options = {}) {
    const warning = Boolean(options.warning);
    const toast = document.createElement('div');
    toast.className = warning ? 'staff-prepay-toast staff-prepay-toast-warning' : 'staff-prepay-toast';
    toast.setAttribute('role', warning ? 'alert' : 'status');
    if (warning) toast.title = 'Klik untuk menutup';
    toast.style.cssText = [
        'position:fixed', 'right:16px', 'bottom:88px', 'z-index:2000', 'max-width:340px',
        warning ? 'background:#fef3c7' : 'background:#14532d',
        warning ? 'color:#78350f' : 'color:#fff',
        ...(warning ? ['border:1px solid #f59e0b'] : []),
        'padding:10px 14px', 'border-radius:10px',
        'box-shadow:0 6px 20px rgba(0,0,0,.18)', 'font-size:13px', 'line-height:1.4', 'cursor:pointer'
    ].join(';');
    // textContent only: the patient name comes from the server.
    toast.textContent = text;
    toast.addEventListener('click', () => toast.remove());
    document.body.appendChild(toast);
    if (!warning) setTimeout(() => toast.remove(), 10000);
}

function bindSocket() {
    const socket = window.socket;
    if (!socket || socketBound === socket || typeof socket.on !== 'function') return;
    socketBound = socket;
    socket.on(EVENT, event => {
        try { showToast(event || {}); } catch (error) { console.warn('[prepay-toast] failed', error); }
    });
    socket.on(EVENT_REFUND_REQUESTED, event => {
        try { showToast(event || {}, refundRequestToastText(event || {})); } catch (error) { console.warn('[prepay-toast] failed', error); }
    });
    socket.on(EVENT_BILL_AUTOPAY_FAILED, event => {
        try { showToast(event || {}, billAutopayFailedToastText(event || {}), { warning: true }); } catch (error) { console.warn('[prepay-toast] failed', error); }
    });
}

export function initPrepayPaidToast() {
    bindSocket();
    // The socket may connect (or reconnect as a new object) after the shell boots.
    if (!retryTimer) retryTimer = setInterval(bindSocket, 30000);
}
