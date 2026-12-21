(function () {
    'use strict';

    // "Bayar di muka": pay the estimated cost of one Klinik Privat visit with QRIS or a bank
    // virtual account. The money becomes saldo for that category and is deducted from the visit
    // bill. The amount is priced by the server; a payment counts as paid only when the server
    // says so (Duitku's signed callback), never because of anything this page sends.

    var session = window.PatientSession;
    if (!session || !session.getToken()) {
        window.location.replace('/patient-login.html?next=' + encodeURIComponent(window.location.pathname + window.location.search));
        return;
    }

    var shell = window.PatientToolShell;
    shell.init({ activeNav: 'jadwal', unlockOnReady: true });

    var root = document.getElementById('prepay-app');
    var heroStatus = document.getElementById('prepay-hero-status');
    var QR_LIBRARY_URL = '/scripts/vendor/qrcode-1.5.4.min.js?v=20261205riwayat3';
    var CATEGORY_PATTERN = /^[a-z0-9_]{2,40}$/;
    var ORDER_PATTERN = /^DPK-[0-9a-f-]{36}$/i;
    var POLL_FAST_MS = 3000;
    var POLL_MEDIUM_MS = 10000;
    var POLL_SLOW_MS = 30000;
    var POLL_FAST_WINDOW_MS = 2 * 60 * 1000;
    var POLL_MEDIUM_WINDOW_MS = 10 * 60 * 1000;
    var BILL_MR_PATTERN = /^[A-Za-z0-9-]{3,20}$/;
    var BILL_WATCH_MS = 2 * 60 * 1000;
    var BILL_WATCH_INTERVAL_MS = 5000;

    var query = new URLSearchParams(window.location.search);
    var requestedCategory = CATEGORY_PATTERN.test(query.get('kategori') || '') ? query.get('kategori') : '';
    // ?grup=<booking category> (from "Lihat selengkapnya" on the home page): list only that group's packages.
    var GROUP_HEADINGS = { obstetri: 'Kehamilan', gyn_repro: 'Program Hamil', gyn_special: 'Ginekologi' };
    var requestedGroup = Object.prototype.hasOwnProperty.call(GROUP_HEADINGS, query.get('grup') || '') ? query.get('grup') : '';
    var requestedOrder = [query.get('order'), query.get('merchantOrderId')].filter(function (value) {
        return value && ORDER_PATTERN.test(value);
    })[0] || '';

    var topupRequested = query.get('isi') === '1';
    var billRequested = BILL_MR_PATTERN.test(query.get('tagihan') || '') ? query.get('tagihan') : '';
    // ?tambahan=<id> (digits) with ?tagihan= switches the bill mode to one additional bill.
    var additionalRequested = billRequested && /^[0-9]{1,12}$/.test(query.get('tambahan') || '') ? query.get('tambahan') : '';
    // ?method=<key> with ?tagihan=: the method the patient already picked in the bill modal. Checkout starts
    // once on its own (the patient never picks twice); the key is dropped from the address right away.
    var methodRequested = billRequested && /^[a-z0-9_]{2,30}$/.test(query.get('method') || '') ? query.get('method') : '';
    var autoCheckoutStarted = false;
    if (billRequested) {
        // The static hero describes package prepayment; a bill is not a down payment.
        var heroTitle = document.querySelector('.hero-title');
        var heroCopy = document.querySelector('.hero-copy');
        if (heroTitle) heroTitle.textContent = additionalRequested ? 'Bayar tagihan tambahan.' : 'Bayar tagihan.';
        if (heroCopy) {
            heroCopy.textContent = additionalRequested
                ? 'Bayar sisa tagihan tambahan Klinik Privat Anda dengan virtual account bank atau QRIS. Saldo Anda dipotong lebih dulu.'
                : 'Bayar sisa tagihan Klinik Privat Anda dengan virtual account bank atau QRIS. Saldo Anda dipotong lebih dulu.';
        }
    }

    // API path of the bill being paid: the main bill or the requested additional bill.
    function billPath(mrId) {
        return '/bill/' + encodeURIComponent(mrId) + (additionalRequested ? '/additional/' + additionalRequested : '');
    }

    var state = {
        topup: { available: false, room_idr: 0, min_idr: 50000, step_idr: 1000, max_balance_idr: 5000000 },
        topupMethods: [],
        topupFeesLoaded: false,
        topupError: '',
        topupAmount: '',
        topupMethod: '',
        availability: { available: false, mode: null, reason: null },
        estimates: [],
        balances: [],
        methods: [],
        orders: [],
        selectedCategory: requestedCategory,
        packageUnavailable: false,
        selectedMethod: 'qris',
        order: null,
        view: 'overview',
        busy: false,
        error: '',
        pollTimer: null,
        pollStartedAt: 0,
        checking: false,
        countdownTimer: null,
        qrLibrary: null,
        bill: null,
        billLoadError: '',
        billMethods: [],
        billMethod: '',
        billError: '',
        billWatchTimer: null
    };

    var moneyFormat = new Intl.NumberFormat('id-ID');

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char];
        });
    }

    function rupiah(amount) {
        return 'Rp' + moneyFormat.format(Number(amount) || 0);
    }

    function formatDateTime(value) {
        return window.DibyaDateTime ? window.DibyaDateTime.dateTime(value) : '-';
    }

    function estimateFor(code) {
        return state.estimates.find(function (item) { return item.code === code; }) || null;
    }

    function categoryLabel(code) {
        var estimate = estimateFor(code);
        return estimate ? estimate.label : code;
    }

    function toast(message) {
        var container = document.getElementById('toast-container');
        if (!container) return;
        var node = document.createElement('div');
        node.className = 'toast';
        node.textContent = message;
        container.appendChild(node);
        window.setTimeout(function () { node.remove(); }, 2600);
    }

    // ---------------------------------------------------------------- API

    function ApiError(message, status, code) {
        var error = new Error(message);
        error.status = status;
        error.code = code;
        return error;
    }

    async function api(path, options) {
        options = options || {};
        var separator = path.indexOf('?') === -1 ? '?' : '&';
        var headers = { Authorization: 'Bearer ' + session.getToken(), 'Cache-Control': 'no-cache' };
        var init = { method: options.method || 'GET', headers: headers, cache: 'no-store' };
        if (options.body) {
            headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(options.body);
        }
        var response = await fetch('/api/patient/checkup-prepay' + path + separator + '_t=' + Date.now(), init);
        if (response.status === 401) {
            session.clearAuth();
            window.location.replace('/patient-login.html?next=' + encodeURIComponent(window.location.pathname + window.location.search));
            throw ApiError('Sesi berakhir', 401);
        }
        var data = await response.json().catch(function () { return {}; });
        if (!response.ok || data.success === false) {
            throw ApiError(data.message || 'Terjadi kesalahan. Silakan coba lagi.', response.status, data.code);
        }
        return data;
    }

    // ---------------------------------------------------------------- QR code

    function ensureQrLibrary() {
        if (window.QRCode) return Promise.resolve(window.QRCode);
        if (state.qrLibrary) return state.qrLibrary;
        state.qrLibrary = new Promise(function (resolve, reject) {
            var script = document.createElement('script');
            var timer = window.setTimeout(function () { reject(new Error('timeout')); }, 10000);
            script.src = QR_LIBRARY_URL;
            script.async = true;
            script.onload = function () {
                window.clearTimeout(timer);
                if (window.QRCode) resolve(window.QRCode);
                else reject(new Error('missing'));
            };
            script.onerror = function () { window.clearTimeout(timer); reject(new Error('load')); };
            document.head.appendChild(script);
        }).catch(function (error) {
            state.qrLibrary = null;
            throw error;
        });
        return state.qrLibrary;
    }

    function drawQr(order) {
        var holder = document.getElementById('pm-qr-holder');
        if (!holder || !order.qr_string) return;
        ensureQrLibrary().then(function (QRCode) {
            var canvas = document.createElement('canvas');
            canvas.id = 'pm-qr-canvas';
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', 'Kode QRIS untuk membayar ' + rupiah(order.amount_idr));
            return new Promise(function (resolve, reject) {
                QRCode.toCanvas(canvas, order.qr_string, { width: 240, margin: 2, errorCorrectionLevel: 'M' }, function (error) {
                    if (error) reject(error); else resolve(canvas);
                });
            });
        }).then(function (canvas) {
            var current = document.getElementById('pm-qr-holder');
            if (!current || !state.order || state.order.order_ref !== order.order_ref) return;
            current.innerHTML = '';
            current.appendChild(canvas);
        }).catch(function () {
            var current = document.getElementById('pm-qr-holder');
            if (current) {
                current.innerHTML = '<p class="pm-note">Kode QR belum dapat ditampilkan. Periksa koneksi, atau pilih virtual account.</p>';
            }
        });
    }

    // ---------------------------------------------------------------- Views

    function sandboxSuffix(mode) {
        return mode === 'sandbox' ? ' (saldo uji sandbox)' : '';
    }

    function setHeroStatus() {
        if (!heroStatus) return;
        var total = state.balances.reduce(function (sum, row) { return sum + (Number(row.balance_idr) || 0); }, 0);
        heroStatus.textContent = total > 0 ? 'Saldo ' + rupiah(total) : 'Belum ada saldo';
    }

    function renderMessage(title, body, extra) {
        return '<section class="section reveal"><div class="tool-panel pm-panel">' +
            '<h3 class="pm-heading">' + escapeHtml(title) + '</h3>' +
            '<p class="pm-note">' + escapeHtml(body) + '</p>' + (extra || '') +
            '</div></section>';
    }

    function renderBalances() {
        if (!state.balances.length) return '';
        var rows = state.balances.map(function (row) {
            return '<div class="pm-total first"><span>' + escapeHtml(row.category_label || row.category) + escapeHtml(sandboxSuffix(row.gateway_mode)) +
                '</span><strong>' + escapeHtml(rupiah(row.balance_idr)) + '</strong></div>';
        }).join('');
        return '<section class="section reveal"><div class="tool-panel pm-panel">' +
            '<h3 class="pm-heading">Saldo bayar di muka</h3>' + rows +
            '<p class="pm-note">Saldo dipotong dari tagihan kunjungan Klinik Privat Anda. Bila batal, saldo tetap tersimpan dan dapat dicairkan ke rekening Anda lewat menu Saldo Saya.</p>' +
            '</div></section>';
    }

    function openOrders() {
        var now = Date.now();
        return state.orders.filter(function (order) {
            return order.status === 'pending' && new Date(order.expires_at).getTime() > now;
        });
    }

    function renderPendingNotice() {
        return openOrders().map(function (order) {
            return '<section class="section reveal"><div class="tool-panel pm-panel pm-pending">' +
                '<h3 class="pm-heading">Pembayaran belum selesai</h3>' +
                '<p class="pm-note">' + escapeHtml(order.category_label) + ' · ' + escapeHtml(order.method_label) +
                ' · ' + escapeHtml(rupiah(order.amount_idr)) + '. Berlaku sampai ' + escapeHtml(formatDateTime(order.expires_at)) + '.</p>' +
                '<button type="button" class="pm-btn secondary" data-action="resume" data-ref="' + escapeHtml(order.order_ref) + '">Lanjutkan pembayaran</button>' +
                '</div></section>';
        }).join('');
    }

    function unavailableText() {
        if (state.availability.reason === 'gateway_not_configured') return 'Pembayaran belum tersedia. Silakan coba lagi nanti.';
        return 'Pembayaran di muka segera tersedia. Untuk sementara, pembayaran dilakukan di kasir setelah periksa seperti biasa.';
    }

    function renderCategories() {
        if (!state.estimates.length) {
            return renderMessage('Estimasi belum tersedia', 'Silakan coba lagi nanti.');
        }
        var available = state.availability.available;
        var grouped = requestedGroup && !requestedCategory
            ? state.estimates.filter(function (item) { return item.category === requestedGroup; })
            : [];
        var shown = grouped.length ? grouped : state.estimates;
        var selected = estimateFor(state.selectedCategory);
        if (selected && shown.indexOf(selected) === -1) selected = null;
        // Never swap a requested package for another one; an unavailable request is handled in renderOverview.
        if ((!selected || !selected.ready) && !requestedCategory) {
            selected = shown.find(function (item) { return item.ready; }) || null;
            state.selectedCategory = selected ? selected.code : '';
        }

        var cards = shown.map(function (item) {
            var isSelected = selected && item.code === selected.code;
            var detail = item.ready
                ? item.items.map(function (line) { return line.quantity > 1 ? line.name + ' ×' + line.quantity : line.name; }).join(', ')
                : 'Estimasi segera tersedia';
            return '<button type="button" class="pm-plan' + (isSelected ? ' selected' : '') + '" data-action="category" data-code="' + escapeHtml(item.code) + '" aria-pressed="' + !!isSelected + '"' + (item.ready ? '' : ' disabled') + '>' +
                '<span class="pm-plan-main"><strong>' + escapeHtml(item.label) + '</strong>' +
                '<small>' + escapeHtml(detail) + '</small></span>' +
                '<span class="pm-plan-price">' + (item.ready ? escapeHtml(rupiah(item.amount_idr)) : '-') + '</span></button>';
        }).join('');

        var payPart;
        if (!available) {
            payPart = '<p class="pm-note" role="status">' + escapeHtml(unavailableText()) + '</p>';
        } else if (!selected) {
            payPart = '<p class="pm-note">Belum ada estimasi yang dapat dibayar.</p>';
        } else {
            var methodCards = state.methods.map(function (method) {
                var isSelected = method.key === state.selectedMethod;
                var icon = method.type === 'qris' ? 'fa-qrcode' : (method.type === 'ewallet' ? 'fa-wallet' : 'fa-building-columns');
                return '<button type="button" class="pm-method' + (isSelected ? ' selected' : '') + '" data-action="method" data-key="' + escapeHtml(method.key) + '" aria-pressed="' + isSelected + '">' +
                    '<i class="fa-solid ' + icon + '"></i><span>' + escapeHtml(method.label) + '</span></button>';
            }).join('');
            var sandboxNote = state.availability.mode === 'sandbox'
                ? '<p class="pm-note">Mode uji (sandbox): pembayaran ini tidak memakai uang sungguhan.</p>'
                : '';
            var error = state.error ? '<p class="pm-error" role="alert">' + escapeHtml(state.error) + '</p>' : '';
            payPart = '<h3 class="pm-label">Bayar dengan</h3>' +
                '<div class="pm-methods">' + methodCards + '</div>' +
                '<div class="pm-total"><span>Total</span><strong>' + escapeHtml(rupiah(selected.amount_idr)) + '</strong></div>' +
                sandboxNote + error +
                '<button type="button" class="pm-btn primary" data-action="checkout"' + (state.busy ? ' disabled' : '') + '>' +
                (state.busy ? 'Membuat pembayaran...' : 'Bayar ' + escapeHtml(rupiah(selected.amount_idr))) + '</button>';
        }

        return '<section class="section reveal">' +
            '<div class="section-head"><div><div class="section-kicker">Klinik Privat</div><h2 class="section-title">Estimasi biaya kunjungan' + (grouped.length ? ' · ' + GROUP_HEADINGS[requestedGroup] : '') + '</h2></div></div>' +
            '<div class="tool-panel pm-panel">' +
            '<div class="pm-plans">' + cards + '</div>' +
            '<p class="pm-note">Nominal adalah estimasi satu kali kunjungan; tagihan akhir mengikuti tindakan yang diberikan. Uang muka menjadi saldo dan dipotong dari tagihan kunjungan Anda. Bila batal, saldo tetap tersimpan dan dapat dicairkan ke rekening Anda lewat menu Saldo Saya.</p>' +
            payPart +
            '</div></section>';
    }

    // The linked package (?kategori=) is missing or inactive, or checkout said so: no pay button,
    // only a way back home. Built with DOM APIs so no server string reaches innerHTML.
    function isPackageUnavailable() {
        if (state.packageUnavailable) return true;
        if (!requestedCategory) return false;
        var requested = estimateFor(requestedCategory);
        return !requested || !requested.ready;
    }

    function renderPackageUnavailable() {
        var section = document.createElement('section');
        section.className = 'section reveal';
        var panel = document.createElement('div');
        panel.className = 'tool-panel pm-panel';
        var heading = document.createElement('h3');
        heading.className = 'pm-heading';
        heading.textContent = 'Paket tidak tersedia';
        var note = document.createElement('p');
        note.className = 'pm-note';
        note.textContent = 'Paket yang Anda pilih tidak tersedia saat ini. Silakan pilih paket lain di halaman utama.';
        var link = document.createElement('a');
        link.className = 'pm-btn secondary';
        link.setAttribute('href', '/');
        link.textContent = 'Kembali ke beranda';
        panel.appendChild(heading);
        panel.appendChild(note);
        panel.appendChild(link);
        section.appendChild(panel);
        root.textContent = '';
        root.appendChild(section);
    }

    function renderOverview() {
        if (billRequested) {
            renderBill();
            return;
        }
        if (isPackageUnavailable()) {
            renderPackageUnavailable();
            return;
        }
        if (topupRequested) {
            renderTopup();
            return;
        }
        root.innerHTML = renderBalances() + renderPendingNotice() + renderCategories();
    }

    // ---------------------------------------------------------------- Klinik Privat bill (?tagihan=)

    var BILL_REASON_COPY = {
        paid: 'Tagihan ini sudah lunas. Terima kasih.',
        pending_changes: 'Tagihan sedang diperbarui. Silakan tanyakan ke kasir.',
        covered_by_saldo: 'Saldo Anda cukup untuk tagihan ini. Silakan konfirmasi ke kasir.',
        below_minimum: 'Sisa tagihan di bawah Rp10.000. Silakan bayar di kasir.',
        not_available: 'Pembayaran tagihan dari portal belum tersedia. Silakan bayar di kasir.',
        not_confirmed: 'Tagihan tambahan belum dikonfirmasi.',
        day_closed: 'Silakan bayar di kasir.',
        other_bill_va_open: 'Selesaikan dulu pembayaran tagihan sebelumnya.'
    };

    function billPortalButton() {
        return '<button type="button" class="pm-btn secondary" data-action="home">Ke portal</button>';
    }

    function renderBill() {
        var bill = state.bill;
        var head = '<div class="section-head"><div><div class="section-kicker">Klinik Privat</div><h2 class="section-title">' +
            (additionalRequested ? 'Tagihan tambahan Klinik Privat' : 'Tagihan Klinik Privat') + '</h2></div></div>';
        var body;
        if (state.billLoadError) {
            body = '<p class="pm-error" role="alert">' + escapeHtml(state.billLoadError) + '</p>' + billPortalButton();
        } else if (!bill) {
            body = '<p class="pm-note" role="status">' + escapeHtml(BILL_REASON_COPY.not_available) + '</p>' + billPortalButton();
        } else {
            var rows = (bill.items || []).map(function (item) {
                var qty = Number(item.quantity) || 0;
                return '<div class="pm-total first"><span>' + escapeHtml(item.name) + (qty > 1 ? escapeHtml(' ×' + qty) : '') +
                    '</span><strong>' + escapeHtml(rupiah(item.total_idr)) + '</strong></div>';
            }).join('');
            var summary = rows +
                '<div class="pm-total"><span>Total</span><strong>' + escapeHtml(rupiah(bill.total_idr)) + '</strong></div>';
            if (Number(bill.saldo_used_idr) > 0) {
                summary += '<div class="pm-total"><span>Dipotong dari saldo</span><strong>' + escapeHtml(rupiah(bill.saldo_used_idr)) + '</strong></div>';
            }
            if (bill.status === 'cancelled') {
                summary += '<div class="pm-total"><span>Status</span><strong>Dibatalkan</strong></div>';
            } else if (bill.va_reason !== 'paid') {
                summary += '<div class="pm-total"><span>' + (additionalRequested ? 'Sisa tagihan tambahan' : 'Sisa yang dibayar') + '</span><strong>' + escapeHtml(rupiah(bill.amount_due_idr)) + '</strong></div>';
            }
            var action;
            if (bill.va_allowed) {
                var cards = state.billMethods.map(function (method) {
                    var selected = method.key === state.billMethod;
                    var icon = method.type === 'qris' ? 'fa-qrcode' : (method.type === 'ewallet' ? 'fa-wallet' : 'fa-building-columns');
                    return '<button type="button" class="pm-method' + (selected ? ' selected' : '') + '" data-action="bill-method" data-key="' + escapeHtml(method.key) + '" aria-pressed="' + selected + '">' +
                        '<i class="fa-solid ' + icon + '"></i><span>' + escapeHtml(method.label) + '</span></button>';
                }).join('');
                var sandboxNote = state.availability.mode === 'sandbox'
                    ? '<p class="pm-note">Mode uji (sandbox): pembayaran ini tidak memakai uang sungguhan.</p>'
                    : '';
                var error = state.billError ? '<p class="pm-error" role="alert">' + escapeHtml(state.billError) + '</p>' : '';
                action = '<h3 class="pm-label">Bayar dengan</h3><div class="pm-methods">' + cards + '</div>' +
                    '<p class="pm-note">VA berlaku 3 jam. Bayar sebelum meninggalkan klinik.</p>' + sandboxNote + error +
                    '<button type="button" class="pm-btn primary" data-action="bill-checkout"' + (state.busy || !state.billMethod ? ' disabled' : '') + '>' +
                    (state.busy ? 'Membuat pembayaran...' : 'Bayar ' + escapeHtml(rupiah(bill.amount_due_idr))) + '</button>';
            } else {
                var copy = bill.status === 'cancelled'
                    ? 'Tagihan tambahan ini dibatalkan.'
                    : (BILL_REASON_COPY[bill.va_reason] || BILL_REASON_COPY.not_available);
                action = '<p class="pm-note" role="status">' + escapeHtml(copy) + '</p>' + billPortalButton();
            }
            body = summary + action;
        }
        root.innerHTML = '<section class="section reveal">' + head + '<div class="tool-panel pm-panel">' + body + '</div></section>';
    }

    async function loadBill() {
        state.billLoadError = '';
        state.billError = '';
        try {
            var data = await api(billPath(billRequested));
            state.bill = data.available && data.bill ? data.bill : null;
            state.billMethods = data.methods || [];
            if (!state.billMethods.some(function (method) { return method.key === state.billMethod; })) {
                state.billMethod = state.billMethods.length ? state.billMethods[0].key : '';
            }
        } catch (error) {
            state.bill = null;
            state.billLoadError = error.message || 'Tagihan belum dapat dimuat.';
        }
    }

    async function billCheckout() {
        if (state.busy || !state.billMethod || !state.bill || !state.bill.va_allowed) return;
        state.busy = true;
        state.billError = '';
        renderBill();
        try {
            var data = await api(billPath(billRequested) + '/checkout', { method: 'POST', body: { payment_method: state.billMethod } });
            state.busy = false;
            showPayment(data.order);
        } catch (error) {
            state.busy = false;
            var message = error.message || 'Gagal membuat pembayaran. Silakan coba lagi.';
            if (error.status === 409) await loadBill();
            state.billError = message;
            renderBill();
        }
    }

    // The bill modal handed over a method: start that checkout once, unless a payment is already open
    // (then the open payment shows, above) or the method is not offered for this bill.
    function startRequestedCheckout() {
        if (!methodRequested || autoCheckoutStarted) return false;
        autoCheckoutStarted = true;
        try {
            query.delete('method');
            var rest = query.toString();
            window.history.replaceState(window.history.state, '', window.location.pathname + (rest ? '?' + rest : '') + window.location.hash);
        } catch (error) { /* a reload may then start again; the server returns the same open payment */ }
        if (!state.bill || !state.bill.va_allowed || state.bill.open_order) return false;
        if (!state.billMethods.some(function (method) { return method.key === methodRequested; })) return false;
        state.billMethod = methodRequested;
        billCheckout();
        return true;
    }

    function stopBillWatch() {
        if (state.billWatchTimer) window.clearTimeout(state.billWatchTimer);
        state.billWatchTimer = null;
    }

    // Order paid_at is stored to the second (rounded) and the bill paid_at by the database clock:
    // allow one second so an automatic lunas in the same second still counts as paid by this VA.
    var BILL_PAID_ROUNDING_MS = 1000;

    function timeOf(value) {
        if (!value) return NaN;
        var time = new Date(value).getTime();
        return Number.isFinite(time) ? time : NaN;
    }

    // True only when both timestamps are known and the bill was lunas before this VA was paid.
    function billPaidBeforeOrder(bill, order) {
        if (!bill || bill.status !== 'paid' || !order) return false;
        var orderPaidAt = order.paid_at ||
            (bill.paid_order && bill.paid_order.order_ref === order.order_ref ? bill.paid_order.paid_at : null);
        var billTime = timeOf(bill.paid_at);
        var orderTime = timeOf(orderPaidAt);
        if (!Number.isFinite(billTime) || !Number.isFinite(orderTime)) return false;
        return billTime < orderTime - BILL_PAID_ROUNDING_MS;
    }

    function renderBillPaid(bill) {
        var order = state.order;
        var done = bill && bill.status === 'paid';
        if (done && billPaidBeforeOrder(bill, order)) {
            root.innerHTML = '<section class="section reveal"><div class="tool-panel pm-panel pm-done">' +
                '<span class="pm-status-icon on large"><i class="fa-solid fa-circle-check"></i></span>' +
                '<h3 class="pm-heading">Tagihan lunas</h3>' +
                '<p class="pm-note">' + escapeHtml('Tagihan ini sudah lunas sebelum pembayaran Anda diterima. Pembayaran ' +
                    rupiah(order.amount_idr) + ' masuk ke saldo Anda dan dapat dicairkan dari menu Saldo Saya.') + '</p>' +
                billPortalButton() +
                '</div></section>';
            return;
        }
        var extra = '';
        if (!done && bill && Number(bill.amount_due_idr) > 0) {
            extra = '<p class="pm-note">Pembayaran ' + escapeHtml(rupiah(order.credit_idr != null ? order.credit_idr : order.amount_idr)) +
                ' sudah masuk ke saldo Anda. Sisa tagihan ' + escapeHtml(rupiah(bill.amount_due_idr)) + ' dapat dibayar di kasir.</p>';
        }
        root.innerHTML = '<section class="section reveal"><div class="tool-panel pm-panel pm-done">' +
            '<span class="pm-status-icon on large"><i class="fa-solid fa-circle-check"></i></span>' +
            '<h3 class="pm-heading">' + (done ? 'Pembayaran berhasil' : 'Pembayaran diterima') + '</h3>' +
            '<p class="pm-note">' + escapeHtml(done ? 'Tagihan lunas. Terima kasih.' : 'Kasir sedang menyelesaikan tagihan Anda.') + '</p>' +
            extra + billPortalButton() +
            '</div></section>';
    }

    // The saldo lands first; the cashier then closes the bill. Re-read it every 5 s for up to 2 minutes.
    function startBillWatch(mrId) {
        stopBillWatch();
        var startedAt = Date.now();
        var ref = state.order && state.order.order_ref;
        var tick = async function () {
            state.billWatchTimer = null;
            if (state.view !== 'paid' || !state.order || state.order.order_ref !== ref) return;
            var bill = null;
            try {
                var data = await api(billPath(mrId));
                bill = data.available ? data.bill : null;
            } catch (error) { /* keep the waiting copy */ }
            if (state.view !== 'paid' || !state.order || state.order.order_ref !== ref) return;
            if (bill) {
                state.bill = bill;
                renderBillPaid(bill);
                if (bill.status === 'paid') return;
            }
            if (Date.now() - startedAt < BILL_WATCH_MS) state.billWatchTimer = window.setTimeout(tick, BILL_WATCH_INTERVAL_MS);
        };
        tick();
    }

    function showBillPaid() {
        var mrId = state.order && BILL_MR_PATTERN.test(state.order.mr_id || '') ? state.order.mr_id : billRequested;
        renderBillPaid(null);
        if (mrId) startBillWatch(mrId);
    }

    // ---------------------------------------------------------------- Saldo top-up (free amount)

    function topupAmountValue() {
        var digits = String(state.topupAmount || '').replace(/[^0-9]/g, '');
        return digits ? parseInt(digits, 10) : 0;
    }

    function topupMethodFor(key) {
        return state.topupMethods.find(function (method) { return method.key === key; }) || null;
    }

    function topupSummaryHtml() {
        var amount = topupAmountValue();
        var method = topupMethodFor(state.topupMethod);
        if (!amount || !method) {
            return '<p class="pm-note">Isi nominal dan pilih metode pembayaran untuk melihat rinciannya.</p>';
        }
        var fee = Number(method.fee_idr) || 0;
        return '<div class="pm-total first"><span>' + escapeHtml('Isi saldo ') + '</span><strong>' + escapeHtml(rupiah(amount)) + '</strong></div>' +
            '<div class="pm-total"><span>' + escapeHtml('Biaya ' + method.label) + '</span><strong>' + escapeHtml(rupiah(fee)) + '</strong></div>' +
            '<div class="pm-total"><span>Total</span><strong>' + escapeHtml(rupiah(amount + fee)) + '</strong></div>' +
            '<div class="pm-total"><span>Saldo yang masuk</span><strong>' + escapeHtml(rupiah(amount)) + '</strong></div>' +
            '<p class="pm-note">Biaya pembayaran tidak dikembalikan bila saldo dicairkan.</p>';
    }

    function topupButtonHtml() {
        var amount = topupAmountValue();
        var method = topupMethodFor(state.topupMethod);
        var label = state.busy ? 'Membuat pembayaran...'
            : (amount && method ? 'Bayar ' + rupiah(amount + (Number(method.fee_idr) || 0)) : 'Bayar');
        var disabled = state.busy || !amount || !method;
        return '<button type="button" class="pm-btn primary" data-action="topup-checkout"' + (disabled ? ' disabled' : '') + '>' + escapeHtml(label) + '</button>';
    }

    // Typing must not rebuild the input, or the keyboard loses focus: only the summary refreshes.
    function updateTopupSummary() {
        var summary = document.getElementById('topup-summary');
        if (summary) summary.innerHTML = topupSummaryHtml();
        var action = document.getElementById('topup-action');
        if (action) action.innerHTML = topupButtonHtml();
    }

    function renderTopup() {
        var topup = state.topup;
        if (!topup.available) {
            root.innerHTML = renderPendingNotice() +
                renderMessage('Isi saldo belum tersedia', 'Silakan coba lagi nanti.',
                    '<a class="pm-btn secondary" href="/saldo-saya.html">Kembali ke saldo</a>');
            return;
        }
        var body;
        if (!state.topupFeesLoaded) {
            body = '<p class="pm-note">Memuat metode pembayaran...</p>';
        } else if (!state.topupMethods.length) {
            body = '<p class="pm-error" role="alert">' + escapeHtml(state.topupError || 'Metode pembayaran belum tersedia.') + '</p>' +
                '<button type="button" class="pm-btn secondary" data-action="topup-reload">Coba lagi</button>';
        } else {
            var cards = state.topupMethods.map(function (method) {
                var selected = method.key === state.topupMethod;
                var icon = method.type === 'qris' ? 'fa-qrcode' : (method.type === 'ewallet' ? 'fa-wallet' : 'fa-building-columns');
                return '<button type="button" class="pm-method' + (selected ? ' selected' : '') + '" data-action="topup-method" data-key="' + escapeHtml(method.key) + '" aria-pressed="' + selected + '">' +
                    '<i class="fa-solid ' + icon + '"></i><span>' + escapeHtml(method.label) + '</span></button>';
            }).join('');
            var room = Number(topup.room_idr) || 0;
            var roomNote = room < topup.max_balance_idr
                ? '<p class="pm-note">Saldo yang masih dapat ditambahkan: ' + escapeHtml(rupiah(room)) + '.</p>'
                : '';
            var sandboxNote = state.availability.mode === 'sandbox'
                ? '<p class="pm-note">Mode uji (sandbox): pembayaran ini tidak memakai uang sungguhan.</p>'
                : '';
            var error = state.topupError ? '<p class="pm-error" role="alert">' + escapeHtml(state.topupError) + '</p>' : '';
            body = '<label class="pm-label" for="topup-amount">Nominal isi saldo (Rp)</label>' +
                '<input id="topup-amount" class="pm-input" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" ' +
                'min="' + escapeHtml(topup.min_idr) + '" step="' + escapeHtml(topup.step_idr) + '" value="' + escapeHtml(state.topupAmount) + '">' +
                '<p class="pm-note">Minimal ' + escapeHtml(rupiah(topup.min_idr)) + ', kelipatan ' + escapeHtml(rupiah(topup.step_idr)) + '.</p>' +
                roomNote +
                '<h3 class="pm-label">Bayar dengan</h3><div class="pm-methods">' + cards + '</div>' +
                '<div id="topup-summary">' + topupSummaryHtml() + '</div>' +
                sandboxNote + error +
                '<div id="topup-action">' + topupButtonHtml() + '</div>';
        }
        root.innerHTML = renderPendingNotice() + '<section class="section reveal">' +
            '<div class="section-head"><div><div class="section-kicker">Saldo</div><h2 class="section-title">Isi saldo</h2></div></div>' +
            '<div class="tool-panel pm-panel">' +
            '<p class="pm-note">Isi saldo dengan nominal pilihan Anda. Saldo dipotong dari tagihan kunjungan Klinik Privat Anda dan dapat dicairkan ke rekening Anda lewat menu Saldo Saya.</p>' +
            body + '</div></section>';
    }

    async function loadTopupFees() {
        state.topupFeesLoaded = false;
        state.topupError = '';
        state.topupMethods = [];
        try {
            var data = await api('/topup-fees');
            state.topupMethods = data.methods || [];
            if (!topupMethodFor(state.topupMethod)) {
                state.topupMethod = state.topupMethods.length ? state.topupMethods[0].key : '';
            }
        } catch (error) {
            state.topupError = error.message || 'Gagal memuat biaya pembayaran.';
        }
        state.topupFeesLoaded = true;
    }

    async function topupCheckout() {
        var amount = topupAmountValue();
        if (state.busy || !amount || !state.topupMethod) return;
        state.busy = true;
        state.topupError = '';
        renderTopup();
        try {
            var data = await api('/topup-checkout', { method: 'POST', body: { amount_idr: amount, payment_method: state.topupMethod } });
            state.busy = false;
            showPayment(data.order);
        } catch (error) {
            state.busy = false;
            state.topupError = error.message || 'Gagal membuat pembayaran. Silakan coba lagi.';
            renderTopup();
        }
    }

    function instructionsFor(order) {
        if (order.method_type === 'ewallet') {
            return '<ol class="pm-steps"><li>Ketuk tombol di atas. Halaman pembayaran terbuka.</li>' +
                '<li>Ikuti petunjuk di halaman itu, lalu setujui pembayaran di aplikasi OVO.</li>' +
                '<li>Pastikan nominal ' + escapeHtml(rupiah(order.amount_idr)) + '. Setelah selesai, kembali ke halaman ini.</li></ol>';
        }
        if (order.method_type === 'qris') {
            return '<ol class="pm-steps"><li>Buka aplikasi bank atau e-wallet yang mendukung QRIS.</li>' +
                '<li>Pilih bayar dengan scan QR, lalu scan kode di atas.</li>' +
                '<li>Pastikan nominal ' + escapeHtml(rupiah(order.amount_idr)) + ', lalu konfirmasi.</li></ol>';
        }
        var interbank = order.method_interbank;
        if (interbank) {
            // ATM Bersama: any bank pays by interbank transfer to the VA at the target bank.
            return '<ol class="pm-steps" data-tour="bill-va"><li>Buka aplikasi mobile banking atau ATM bank Anda.</li>' +
                '<li>Pilih transfer antarbank (ke bank lain), bank tujuan ' + escapeHtml(interbank.bank) + ' (kode ' + escapeHtml(interbank.code) + ').</li>' +
                '<li>Pilih layanan transfer <strong>Realtime Online</strong>. Jangan pilih BI-FAST: nomor virtual account tidak dapat menerima transfer BI-FAST.</li>' +
                '<li>Masukkan nomor di atas sebagai rekening tujuan. Di menu ATM Bersama, ketik ' + escapeHtml(interbank.code) + ' lalu nomor tersebut.</li>' +
                '<li>Pastikan nominal ' + escapeHtml(rupiah(order.amount_idr)) + ', lalu konfirmasi. Bank Anda dapat mengenakan biaya transfer antarbank.</li></ol>';
        }
        if (order.payment_method === 'va_maybank') {
            // Verified 2026-12-10: a Maybank VA accepts a BCA interbank transfer via Realtime Online (not BI-FAST).
            return '<ol class="pm-steps" data-tour="bill-va"><li>Nasabah Maybank: buka aplikasi Maybank, pilih transfer ke virtual account, lalu masukkan nomor di atas.</li>' +
                '<li>Dari bank lain: pilih transfer antarbank (ke bank lain), bank tujuan Maybank, lalu masukkan nomor di atas sebagai rekening tujuan.</li>' +
                '<li>Pilih layanan transfer <strong>Realtime Online</strong>. Jangan pilih BI-FAST: nomor virtual account tidak dapat menerima transfer BI-FAST.</li>' +
                '<li>Pastikan nominal ' + escapeHtml(rupiah(order.amount_idr)) + ', lalu konfirmasi. Bank Anda dapat mengenakan biaya transfer antarbank.</li></ol>';
        }
        return '<ol class="pm-steps" data-tour="bill-va"><li>Buka aplikasi mobile banking atau ATM ' + escapeHtml(order.method_label.replace('VA ', '')) + '.</li>' +
            '<li>Pilih transfer ke virtual account, lalu masukkan nomor di atas.</li>' +
            '<li>Pastikan nominal ' + escapeHtml(rupiah(order.amount_idr)) + ', lalu konfirmasi.</li></ol>';
    }

    function renderPayment() {
        var order = state.order;
        var target;
        var isQris = order.method_type === 'qris';
        if (order.method_type === 'ewallet') {
            target = /^https:\/\//i.test(order.payment_url || '')
                ? '<a class="pm-btn primary" id="pm-ewallet" data-tour="bill-ewallet" href="' + escapeHtml(order.payment_url) + '">Bayar dengan ' + escapeHtml(order.method_label) + '</a>'
                : '<p class="pm-note" role="status">Halaman pembayaran belum tersedia. Muat ulang halaman.</p>';
        } else if (isQris) {
            target = '<div class="pm-qr" id="pm-qr-holder" data-tour="bill-qris"><p class="pm-note">Menyiapkan kode QR...</p></div>' +
                (order.qr_string ? '<button type="button" class="pm-btn secondary" data-action="download-qris" data-tour="bill-qris">Unduh QRIS</button>' +
                    '<p class="pm-note">Unduh, lalu buka aplikasi bank atau e-wallet Anda dan pilih QRIS dari galeri.</p>' : '');
        } else {
            var vaTitle = order.method_interbank
                ? 'Nomor virtual account (transfer ke ' + order.method_interbank.bank + ', kode bank ' + order.method_interbank.code + ')'
                : 'Nomor virtual account ' + order.method_label.replace('VA ', '');
            target = '<div class="pm-va"><span class="pm-label">' + escapeHtml(vaTitle) + '</span>' +
                (order.va_number
                    ? '<strong id="pm-va-number">' + escapeHtml(order.va_number) + '</strong>' +
                        '<button type="button" class="pm-btn secondary small" data-tour="bill-va" data-action="copy">Salin nomor</button>'
                    : '<p class="pm-note" id="pm-va-number" role="status">Nomor VA belum tersedia. Muat ulang halaman.</p>') +
                '</div>';
        }
        root.innerHTML = '<section class="section reveal">' +
            '<div class="section-head"><div><div class="section-kicker">' + escapeHtml(order.method_label) + '</div><h2 class="section-title">Selesaikan pembayaran</h2></div></div>' +
            '<div class="tool-panel pm-panel">' +
            '<div class="pm-total first"><span>' + escapeHtml(order.kind === 'topup' ? 'Total pembayaran' : (order.kind === 'clinic_bill' ? (additionalRequested ? 'Sisa tagihan tambahan' : 'Sisa tagihan Klinik Privat') : 'Estimasi ' + order.category_label)) + '</span><strong>' + escapeHtml(rupiah(order.amount_idr)) + '</strong></div>' +
            (order.method_type !== 'va' ? '' : '<button type="button" class="pm-btn secondary small" data-action="copy-amount">Salin</button>') +
            (order.kind === 'topup' ? '<p class="pm-note">Saldo yang masuk ' + escapeHtml(rupiah(order.credit_idr)) + '. Biaya pembayaran tidak dikembalikan bila saldo dicairkan.</p>' : '') +
            target +
            '<div class="pm-countdown"><span>Selesaikan dalam</span><strong id="pm-countdown">--:--</strong></div>' +
            (wibTime(order.expires_at) ? '<p class="pm-note">' + escapeHtml('Berlaku sampai ' + wibTime(order.expires_at)) + '</p>' : '') +
            '<p class="pm-waiting"><i class="fa-solid fa-spinner fa-spin"></i> Menunggu pembayaran. Halaman ini diperbarui otomatis.</p>' +
            instructionsFor(order) +
            // One open VA per bill (the server returns the same order): no method change for a bill.
            (order.kind === 'clinic_bill' ? '' : '<button type="button" class="pm-btn secondary" data-action="back">Ganti metode pembayaran</button>') +
            '</div></section>';
        if (order.method_type === 'qris') drawQr(order);
        updateCountdown();
        attachBillTour(order);
    }

    // Guided tour (spec section 7, patient steps 5 and 6) on a Klinik Privat bill payment only:
    // shown once per screen, replayable from "Lihat panduan" at the bottom of the panel.
    var BILL_TOURS = {
        va: {
            id: 'bill-va',
            steps: [{ selector: '#prepay-app [data-tour="bill-va"]', text: 'Ketuk Salin nomor, lalu bayar dari m-banking. Dari bank lain pilih Realtime Online, bukan BI-FAST.' }]
        },
        qris: {
            id: 'bill-qris',
            steps: [{ selector: '#prepay-app [data-tour="bill-qris"]', text: 'Scan kode ini, atau ketuk Unduh QRIS lalu pilih QRIS dari galeri di aplikasi bank Anda.' }]
        },
        ewallet: {
            id: 'bill-ewallet',
            steps: [{ selector: '#prepay-app [data-tour="bill-ewallet"]', text: 'Ketuk tombol ini untuk membayar, lalu setujui di aplikasi OVO. Tagihan lunas otomatis.' }]
        }
    };

    function attachBillTour(order) {
        if (!window.GuidedTour || order.kind !== 'clinic_bill') return;
        var tour = BILL_TOURS[order.method_type] || BILL_TOURS.va;
        var panel = root.querySelector('.pm-panel');
        if (panel) window.GuidedTour.link(panel, tour.id, tour.steps);
        window.setTimeout(function () {
            if (state.view === 'payment' && state.order === order) window.GuidedTour.start(tour.id, tour.steps);
        }, 400);
    }

    function renderPaid() {
        var order = state.order;
        if (order.kind === 'clinic_bill') {
            showBillPaid();
            return;
        }
        stopBillWatch();
        root.innerHTML = '<section class="section reveal"><div class="tool-panel pm-panel pm-done">' +
            '<span class="pm-status-icon on large"><i class="fa-solid fa-circle-check"></i></span>' +
            '<h3 class="pm-heading">Pembayaran diterima</h3>' +
            '<p class="pm-note">Saldo ' + (order.kind === 'topup' ? 'Anda' : escapeHtml(order.saldo_label || order.category_label)) + escapeHtml(sandboxSuffix(order.gateway_mode)) + ' bertambah ' + escapeHtml(rupiah(order.credit_idr != null ? order.credit_idr : order.amount_idr)) +
            '. Saldo ini dipotong dari tagihan kunjungan Klinik Privat Anda.</p>' +
            '<button type="button" class="pm-btn primary" data-action="' + (order.kind === 'topup' ? 'saldo' : 'done') + '">Lihat saldo</button>' +
            '<button type="button" class="pm-btn secondary" data-action="home">Ke portal</button>' +
            '</div></section>';
    }

    function renderExpired() {
        root.innerHTML = '<section class="section reveal"><div class="tool-panel pm-panel pm-done">' +
            '<span class="pm-status-icon off large"><i class="fa-solid fa-clock"></i></span>' +
            '<h3 class="pm-heading">Pembayaran kedaluwarsa</h3>' +
            '<p class="pm-note">Batas waktu pembayaran sudah lewat. Jika Anda sudah membayar, saldo bertambah otomatis setelah pembayaran terkonfirmasi. Jika belum, buat pembayaran baru.</p>' +
            '<button type="button" class="pm-btn primary" data-action="done">Buat pembayaran baru</button>' +
            '</div></section>';
    }

    function renderDemo() {
        root.innerHTML = renderMessage('Mode dummy', 'Pembayaran tidak tersedia pada mode dummy.');
        if (heroStatus) heroStatus.textContent = 'Mode dummy';
    }

    function renderLoadError() {
        root.innerHTML = renderMessage('Estimasi belum dapat dimuat', 'Periksa koneksi Anda, lalu coba lagi.',
            '<button type="button" class="pm-btn secondary" data-action="reload">Coba lagi</button>');
        if (heroStatus) heroStatus.textContent = 'Tidak tersedia';
    }

    // ---------------------------------------------------------------- Timers

    function formatCountdown(ms) {
        var total = Math.max(0, Math.floor(ms / 1000));
        var hours = Math.floor(total / 3600);
        var minutes = Math.floor((total % 3600) / 60);
        var seconds = total % 60;
        var pad = function (n) { return String(n).padStart(2, '0'); };
        return hours > 0 ? hours + ':' + pad(minutes) + ':' + pad(seconds) : pad(minutes) + ':' + pad(seconds);
    }

    function updateCountdown() {
        var node = document.getElementById('pm-countdown');
        if (!node || !state.order) return;
        var left = new Date(state.order.expires_at).getTime() - Date.now();
        node.textContent = formatCountdown(left);
        if (left <= 0) handleLocalExpiry();
    }

    function stopTimers() {
        if (state.pollTimer) window.clearTimeout(state.pollTimer);
        if (state.countdownTimer) window.clearInterval(state.countdownTimer);
        state.pollTimer = null;
        state.countdownTimer = null;
        stopBillWatch();
    }

    function nextPollDelay() {
        var elapsed = Date.now() - state.pollStartedAt;
        if (elapsed < POLL_FAST_WINDOW_MS) return POLL_FAST_MS;
        if (elapsed < POLL_MEDIUM_WINDOW_MS) return POLL_MEDIUM_MS;
        return POLL_SLOW_MS;
    }

    function schedulePoll() {
        if (state.pollTimer) window.clearTimeout(state.pollTimer);
        state.pollTimer = window.setTimeout(pollOrder, nextPollDelay());
    }

    async function pollOrder() {
        state.pollTimer = null;
        if (state.view !== 'payment' || !state.order) return;
        if (document.hidden) return; // resumes from visibilitychange
        if (state.checking) return schedulePoll();
        state.checking = true;
        var ref = state.order.order_ref;
        try {
            var data = await api('/orders/' + encodeURIComponent(ref));
            if (state.view === 'payment' && state.order && state.order.order_ref === ref) applyOrderUpdate(data.order);
        } catch (error) {
            // Network blips are normal on mobile; keep polling.
        } finally {
            state.checking = false;
        }
        if (state.view === 'payment') schedulePoll();
    }

    function startWatching() {
        stopTimers();
        state.pollStartedAt = Date.now();
        state.countdownTimer = window.setInterval(updateCountdown, 1000);
        schedulePoll();
    }

    function applyOrderUpdate(order) {
        if (!order) return;
        state.order = order;
        if (order.status === 'paid') {
            stopTimers();
            state.view = 'paid';
            renderPaid();
            toast('Pembayaran diterima');
            refreshStatus();
        } else if (order.status === 'expired' || order.status === 'failed') {
            stopTimers();
            state.view = 'expired';
            renderExpired();
        }
    }

    async function handleLocalExpiry() {
        if (state.view !== 'payment' || !state.order || state.checking) return;
        state.checking = true;
        stopTimers();
        var ref = state.order.order_ref;
        try {
            var data = await api('/orders/' + encodeURIComponent(ref));
            if (data.order && data.order.status === 'paid') {
                applyOrderUpdate(data.order);
                return;
            }
        } catch (error) { /* fall through to the expired view */ } finally {
            state.checking = false;
        }
        if (state.view === 'payment') {
            state.view = 'expired';
            renderExpired();
            refreshStatus();
        }
    }

    // ---------------------------------------------------------------- Data

    function applyStatus(status) {
        state.availability = status.availability || { available: false, mode: null, reason: null };
        state.topup = Object.assign({ available: false, room_idr: 0, min_idr: 50000, step_idr: 1000, max_balance_idr: 5000000 }, status.topup || {});
        state.estimates = status.estimates || [];
        state.balances = status.balances || [];
        state.orders = status.orders || [];
        state.methods = status.payment_methods || [];
        if (!state.methods.some(function (method) { return method.key === state.selectedMethod; })) {
            state.selectedMethod = state.methods.length ? state.methods[0].key : '';
        }
        setHeroStatus();
    }

    async function refreshStatus() {
        try {
            applyStatus(await api('/status'));
        } catch (error) { /* refreshes again on the next visit */ }
    }

    async function load() {
        stopTimers();
        state.view = 'overview';
        root.innerHTML = renderMessage('Memuat estimasi...', 'Sebentar.');
        try {
            applyStatus(await api('/status'));
        } catch (error) {
            renderLoadError();
            return;
        }
        if (requestedOrder) {
            var ref = requestedOrder;
            requestedOrder = '';
            try {
                var data = await api('/orders/' + encodeURIComponent(ref));
                if (data.order) {
                    showPayment(data.order);
                    return;
                }
            } catch (error) { /* show the overview instead */ }
        }
        if (billRequested) {
            await loadBill();
            // An open payment for this bill goes straight to its payment screen (also while new checkouts are blocked, e.g. pending changes).
            if (state.bill && state.bill.open_order) {
                showPayment(state.bill.open_order);
                return;
            }
            if (startRequestedCheckout()) return;
        } else if (topupRequested && state.topup.available) {
            await loadTopupFees();
        }
        renderOverview();
    }

    function showPayment(order) {
        state.order = order;
        if (order.status === 'paid') {
            state.view = 'paid';
            renderPaid();
            return;
        }
        if (order.status !== 'pending') {
            state.view = 'expired';
            renderExpired();
            return;
        }
        state.view = 'payment';
        renderPayment();
        startWatching();
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    async function checkout() {
        if (state.busy || !state.selectedCategory || !state.selectedMethod) return;
        state.busy = true;
        state.error = '';
        renderOverview();
        try {
            var data = await api('/checkout', { method: 'POST', body: { category: state.selectedCategory, payment_method: state.selectedMethod } });
            state.busy = false;
            showPayment(data.order);
        } catch (error) {
            state.busy = false;
            if (error.code === 'PACKAGE_UNAVAILABLE') state.packageUnavailable = true;
            if (error.code === 'PREPAY_NOT_AVAILABLE') state.availability = { available: false, mode: state.availability.mode, reason: 'not_open_yet' };
            state.error = error.message || 'Gagal membuat pembayaran. Silakan coba lagi.';
            renderOverview();
        }
    }

    function copyVaNumber() {
        var number = state.order && state.order.va_number;
        if (!number) return;
        var done = function () { toast('Nomor virtual account disalin'); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(number).then(done, function () { toast('Salin manual nomor di layar'); });
        } else {
            toast('Salin manual nomor di layar');
        }
    }

    function copyAmount() {
        var amount = state.order ? Math.round(Number(state.order.amount_idr) || 0) : 0;
        if (!amount) return;
        var done = function () { toast('Jumlah disalin'); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(String(amount)).then(done, function () { toast('Salin manual jumlah di layar'); });
        } else {
            toast('Salin manual jumlah di layar');
        }
    }

    // "11.47": hour and minute in WIB, whatever the phone's time zone.
    function wibTime(value) {
        var date = new Date(value);
        if (!value || !Number.isFinite(date.getTime())) return '';
        var parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
        var part = function (type) {
            var found = parts.find(function (item) { return item.type === type; });
            return found ? found.value : '';
        };
        return part('hour') + '.' + part('minute');
    }

    function qrisFileName(order) {
        var name = String(order.mr_id || billRequested || 'pembayaran').replace(/[^A-Za-z0-9-]/g, '');
        return 'qris-' + (name || 'pembayaran') + '.jpg';
    }

    // "Unduh QRIS": a white JPG made in the browser (QR, amount, expiry, clinic name) for the bank app's
    // "scan from gallery". Some WebViews ignore downloads, so the QR also stays on screen.
    function downloadQris() {
        var order = state.order;
        if (!order || !order.qr_string) return;
        ensureQrLibrary().then(function (QRCode) {
            var qr = document.createElement('canvas');
            return new Promise(function (resolve, reject) {
                QRCode.toCanvas(qr, order.qr_string, { width: 480, margin: 2, errorCorrectionLevel: 'M' }, function (error) {
                    if (error) reject(error); else resolve(qr);
                });
            });
        }).then(function (qr) {
            var width = 600;
            var top = 40;
            var canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = top + qr.height + 200;
            var context = canvas.getContext('2d');
            context.fillStyle = '#ffffff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            context.drawImage(qr, Math.round((width - qr.width) / 2), top);
            context.fillStyle = '#111111';
            context.textAlign = 'center';
            var y = top + qr.height + 60;
            context.font = 'bold 44px sans-serif';
            context.fillText(rupiah(order.amount_idr), width / 2, y);
            var expiry = wibTime(order.expires_at);
            context.font = '28px sans-serif';
            if (expiry) context.fillText('Berlaku sampai ' + expiry, width / 2, y + 50);
            context.fillText('Klinik Privat dr. Dibya', width / 2, y + 95);
            return new Promise(function (resolve, reject) {
                canvas.toBlob(function (blob) {
                    if (blob) resolve(blob); else reject(new Error('blob'));
                }, 'image/jpeg', 0.92);
            });
        }).then(function (blob) {
            var url = URL.createObjectURL(blob);
            var link = document.createElement('a');
            link.href = url;
            link.download = qrisFileName(order);
            document.body.appendChild(link);
            link.click();
            link.remove();
            window.setTimeout(function () { URL.revokeObjectURL(url); }, 10000);
        }).catch(function () {
            toast('QRIS belum dapat diunduh. Simpan kode di layar dengan tangkapan layar.');
        });
    }

    // ---------------------------------------------------------------- Events

    root.addEventListener('click', function (event) {
        var target = event.target.closest('[data-action]');
        if (!target) return;
        var action = target.getAttribute('data-action');
        if (action === 'category') {
            state.selectedCategory = target.getAttribute('data-code');
            state.packageUnavailable = false;
            state.error = '';
            renderOverview();
        } else if (action === 'method') {
            state.selectedMethod = target.getAttribute('data-key');
            state.error = '';
            renderOverview();
        } else if (action === 'checkout') {
            checkout();
        } else if (action === 'bill-method') {
            state.billMethod = target.getAttribute('data-key');
            state.billError = '';
            renderBill();
        } else if (action === 'bill-checkout') {
            billCheckout();
        } else if (action === 'topup-method') {
            state.topupMethod = target.getAttribute('data-key');
            state.topupError = '';
            renderTopup();
        } else if (action === 'topup-checkout') {
            topupCheckout();
        } else if (action === 'topup-reload') {
            load();
        } else if (action === 'resume') {
            var ref = target.getAttribute('data-ref');
            var order = state.orders.find(function (item) { return item.order_ref === ref; });
            if (order) showPayment(order);
        } else if (action === 'copy') {
            copyVaNumber();
        } else if (action === 'copy-amount') {
            copyAmount();
        } else if (action === 'download-qris') {
            downloadQris();
        } else if (action === 'back') {
            stopTimers();
            state.view = 'overview';
            state.order = null;
            refreshStatus().then(function () {
                if (billRequested) return loadBill();
                if (topupRequested && state.topup.available && !state.topupMethods.length) return loadTopupFees();
            }).then(renderOverview);
        } else if (action === 'done' || action === 'reload') {
            load();
        } else if (action === 'saldo') {
            window.location.href = '/saldo-saya.html';
        } else if (action === 'home') {
            window.location.href = '/patient-menu.html';
        }
    });

    root.addEventListener('input', function (event) {
        if (!event.target || event.target.id !== 'topup-amount') return;
        state.topupAmount = String(event.target.value || '').replace(/[^0-9]/g, '');
        state.topupError = '';
        updateTopupSummary();
    });

    document.addEventListener('visibilitychange', function () {
        if (document.hidden || state.view !== 'payment') return;
        // Back from the banking app: check right away instead of waiting for the next tick.
        if (state.pollTimer) window.clearTimeout(state.pollTimer);
        state.pollTimer = null;
        pollOrder();
    });

    window.addEventListener('pagehide', stopTimers);

    // Back from the OVO payment page with the browser's back button: the page is restored with its timers stopped.
    window.addEventListener('pageshow', function (event) {
        if (!event.persisted || state.view !== 'payment' || !state.order) return;
        startWatching();
        pollOrder();
    });

    if (session.isDemoMode && session.isDemoMode()) {
        renderDemo();
    } else {
        load();
    }
})();
