(function () {
    'use strict';

    // Klinik Privat bill in the portal: the invoice as a modal, then "Pilih cara bayar"
    // (Virtual Account, QRIS or cash at the cashier). Plain script: window.ClinicBillModal.
    // VA and QRIS hand off to /bayar-estimasi.html with the chosen method; the server prices
    // everything, this file only shows the bill and records the cash choice.

    if (window.ClinicBillModal) return;

    var PREPAY_API = '/api/patient/checkup-prepay';
    var VISITS_API = '/api/patient/visits/';
    var PAY_PAGE = '/bayar-estimasi.html?tagihan=';
    var MR_PATTERN = /^[A-Za-z0-9-]{3,20}$/;
    var ID_PATTERN = /^[0-9]{1,12}$/;
    var METHOD_KEY_PATTERN = /^[a-z0-9_]{2,30}$/;

    // Same words as the pay page (checkup-prepay.js BILL_REASON_COPY).
    var REASON_COPY = {
        paid: 'Tagihan ini sudah lunas. Terima kasih.',
        pending_changes: 'Tagihan sedang diperbarui. Silakan tanyakan ke kasir.',
        covered_by_saldo: 'Saldo Anda cukup untuk tagihan ini.',
        below_minimum: 'Sisa tagihan di bawah Rp10.000. Silakan bayar di kasir.',
        not_available: 'Pembayaran tagihan dari portal belum tersedia. Silakan bayar di kasir.',
        not_confirmed: 'Tagihan tambahan belum dikonfirmasi.',
        day_closed: 'Silakan bayar di kasir.',
        other_bill_va_open: 'Selesaikan dulu pembayaran tagihan sebelumnya.'
    };

    var COPY = {
        title: 'Tagihan Klinik Privat dr. Dibya',
        titleAdditional: 'Tagihan Tambahan Klinik Privat dr. Dibya',
        preparing: 'Tagihan sedang disiapkan. Silakan tunggu dipanggil kasir.',
        paid: 'Tagihan sudah lunas. Terima kasih.',
        changed: 'Tagihan berubah. Muat ulang halaman.',
        choose: 'Pilih cara bayar',
        va: 'Virtual Account (transfer bank)',
        qris: 'QRIS (scan dari aplikasi bank atau e-wallet)',
        ovo: 'OVO (bayar dari aplikasi OVO)',
        cash: 'Bayar tunai di kasir',
        saldo: 'Bayar dengan saldo',
        saldoPaid: 'Tagihan lunas dibayar dengan saldo.',
        saldoError: 'Gagal membayar dengan saldo. Silakan coba lagi.',
        cashTitle: 'Silakan bayar di kasir.',
        cashBody: 'Sebutkan nama Anda ke kasir. Jumlah yang dibayar: ',
        onlineInstead: 'Bayar online saja',
        invoice: 'Lihat Invoice (PDF)',
        loadError: 'Tagihan belum dapat dimuat. Periksa koneksi, lalu coba lagi.',
        invoiceError: 'Invoice belum dapat dibuka. Silakan coba lagi.'
    };

    // Guided tour (spec section 7, patient steps 1-4): one tour per screen, shown once, replayable.
    var TOUR_URL = '/scripts/guided-tour.js?v=20261214ketuban1';
    var TOURS = {
        details: {
            id: 'bill-modal',
            steps: [
                { selector: '#clinic-bill-modal [data-tour="bill-items"]', text: 'Ini rincian tagihan Anda, sama dengan invoice dari kasir.' },
                { selector: '#clinic-bill-modal [data-tour="bill-due"]', text: 'Yang perlu dibayar: jumlah setelah dipotong saldo.' },
                { selector: '#clinic-bill-modal [data-tour="bill-pay"]', text: 'Ketuk Bayar untuk memilih cara bayar.' }
            ]
        },
        choice: {
            id: 'bill-choice',
            steps: [
                { selector: '#clinic-bill-modal [data-tour="bill-choices"]', text: 'Pilih satu: Virtual Account, QRIS, atau tunai di kasir.' }
            ]
        }
    };

    var state = {
        mrId: '',
        additionalId: '',
        visitDate: null,
        onClose: null,
        screen: 'loading',
        bill: null,
        methods: [],
        notice: '',
        busy: false,
        lastFocus: null,
        cashOpenOrder: null,
        token: 0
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

    function formatDate(value) {
        if (!value) return '';
        try { return window.DibyaDateTime ? window.DibyaDateTime.date(value) : ''; } catch (error) { return ''; }
    }

    function formatDateTime(value) {
        if (!value) return '';
        try { return window.DibyaDateTime ? window.DibyaDateTime.dateTime(value) : ''; } catch (error) { return ''; }
    }

    // ---------------------------------------------------------------- API

    function session() {
        return window.PatientSession || null;
    }

    function token() {
        var current = session();
        return current && current.getToken ? current.getToken() : '';
    }

    async function api(url, options) {
        options = options || {};
        var separator = url.indexOf('?') === -1 ? '?' : '&';
        var headers = { Authorization: 'Bearer ' + token(), 'Cache-Control': 'no-cache' };
        var init = { method: options.method || 'GET', headers: headers, cache: 'no-store' };
        if (options.body) {
            headers['Content-Type'] = 'application/json';
            init.body = JSON.stringify(options.body);
        }
        var response = await fetch(url + separator + '_t=' + Date.now(), init);
        if (response.status === 401) {
            var current = session();
            if (current && current.clearAuth) current.clearAuth();
            window.location.replace('/patient-login.html?next=' + encodeURIComponent(window.location.pathname + window.location.search));
            throw Object.assign(new Error('Sesi berakhir'), { status: 401 });
        }
        var data = await response.json().catch(function () { return {}; });
        if (!response.ok || data.success === false) {
            var error = new Error(data.message || 'Terjadi kesalahan. Silakan coba lagi.');
            error.status = response.status;
            error.code = data.code;
            throw error;
        }
        return data;
    }

    function billBase(mrId, additionalId) {
        return '/bill/' + encodeURIComponent(mrId) + (additionalId ? '/additional/' + additionalId : '');
    }

    function visitBase(mrId, additionalId) {
        return VISITS_API + encodeURIComponent(mrId) + (additionalId ? '/additional/' + additionalId : '');
    }

    function payPageUrl(methodKey) {
        return PAY_PAGE + encodeURIComponent(state.mrId) +
            (state.additionalId ? '&tambahan=' + encodeURIComponent(state.additionalId) : '') +
            (methodKey ? '&method=' + encodeURIComponent(methodKey) : '');
    }

    // ---------------------------------------------------------------- Data

    // Details (items with unit price, status and payment words) come from the visit history; the payment
    // state (open payment, cash choice, enabled methods) from the bill pay route.
    function mergeBill(detail, pay) {
        if (!detail || detail.status === 'draft') return { status: 'draft' };
        var bill = {
            status: detail.status,
            status_label: detail.status_label || '',
            reference_number: detail.reference_number || (pay && pay.reference_number) || '',
            items: detail.items || [],
            total_idr: detail.total_idr,
            saldo_used_idr: Number(detail.saldo_used_idr) || 0,
            amount_due_idr: detail.status === 'confirmed' ? Number(detail.amount_due_idr) || 0 : 0,
            payment_label: detail.payment_label || '',
            paid_at: detail.paid_at || null,
            va_allowed: false,
            va_reason: detail.va_reason || (detail.status === 'confirmed' ? 'not_available' : null),
            open_order: null,
            cash_chosen_at: null
        };
        if (pay && detail.status === 'confirmed') {
            bill.amount_due_idr = Number(pay.amount_due_idr) || 0;
            bill.saldo_used_idr = Number(pay.saldo_used_idr) || 0;
            bill.va_allowed = Boolean(pay.va_allowed);
            bill.va_reason = pay.va_reason || null;
            bill.open_order = pay.open_order || null;
            bill.cash_chosen_at = pay.cash_chosen_at || null;
        }
        return bill;
    }

    async function loadBill() {
        var mrId = state.mrId;
        var additionalId = state.additionalId;
        var visitRequest = api(VISITS_API + encodeURIComponent(mrId) + '/bill');
        // 404 = not visible yet; the pay route answers available:false when online payment is off.
        var payRequest = api(PREPAY_API + billBase(mrId, additionalId)).catch(function (error) {
            if (error.status === 404) return null;
            throw error;
        });
        var results = await Promise.all([visitRequest, payRequest]);
        var visit = results[0] || {};
        var payData = results[1];
        var detail = additionalId
            ? (Array.isArray(visit.additional) ? visit.additional : []).find(function (item) {
                return String(item.additional_billing_id) === String(additionalId);
            }) || null
            : visit.main || null;
        var pay = payData && payData.available ? payData.bill : null;
        state.methods = payData && Array.isArray(payData.methods) ? payData.methods : [];
        state.bill = mergeBill(detail, pay);
    }

    async function loadVisitDate() {
        if (state.visitDate) return;
        var opened = state.token;
        try {
            var data = await api('/api/patient/visits');
            var visit = (data.data || []).find(function (item) { return item.mr_id === state.mrId; });
            if (opened !== state.token || !visit) return;
            state.visitDate = visit.visit_date;
            var node = document.getElementById('cbm-visit-date');
            if (node) node.textContent = formatDate(state.visitDate) || '-';
        } catch (error) { /* the date stays "-" */ }
    }

    async function reload(notice) {
        var opened = state.token;
        state.screen = 'loading';
        state.notice = notice || '';
        render();
        try {
            await loadBill();
            if (opened !== state.token) return;
            state.screen = 'details';
        } catch (error) {
            if (opened !== state.token) return;
            state.screen = 'error';
        }
        render();
    }

    // ---------------------------------------------------------------- Markup

    function ensureStyle() {
        if (document.getElementById('cbm-style')) return;
        var style = document.createElement('style');
        style.id = 'cbm-style';
        style.textContent = [
            '#clinic-bill-modal{position:fixed;top:0;right:0;bottom:0;left:0;z-index:10050;display:none;align-items:flex-end;justify-content:center;padding-top:40px;background:rgba(17,17,17,.5);font-family:inherit}',
            '#clinic-bill-modal.open{display:flex}',
            '#clinic-bill-modal .cbm-sheet{width:100%;max-width:600px;max-height:100%;overflow-y:auto;-webkit-overflow-scrolling:touch;background:#ffffff !important;color:#111111 !important;border-radius:18px 18px 0 0;padding:16px 16px max(24px,env(safe-area-inset-bottom));box-sizing:border-box;text-align:left}',
            '#clinic-bill-modal .cbm-head{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px}',
            '#clinic-bill-modal .cbm-title{font-size:16px;font-weight:700;color:#111111 !important;line-height:1.35}',
            '#clinic-bill-modal .cbm-close{flex:0 0 auto;background:rgba(17,17,17,.08) !important;border:0;color:#111111 !important;width:36px;height:36px;border-radius:50%;font-size:18px;line-height:1;cursor:pointer}',
            '#clinic-bill-modal .cbm-meta{display:flex;justify-content:space-between;gap:10px;font-size:13px;padding:3px 0;color:rgba(17,17,17,.7) !important}',
            '#clinic-bill-modal .cbm-meta strong{color:#111111 !important;font-weight:600;text-align:right}',
            '#clinic-bill-modal .cbm-items{width:100%;border-collapse:collapse;margin:12px 0 4px;font-size:12px;color:#111111 !important}',
            '#clinic-bill-modal .cbm-items th{text-align:left;font-weight:600;color:rgba(17,17,17,.6) !important;padding:6px 4px;border-bottom:1px solid rgba(17,17,17,.15);background:transparent !important}',
            '#clinic-bill-modal .cbm-items td{padding:6px 4px;border-bottom:1px dashed rgba(17,17,17,.12);vertical-align:top;background:transparent !important;color:#111111 !important}',
            '#clinic-bill-modal .cbm-items .num{text-align:right;white-space:nowrap}',
            '#clinic-bill-modal .cbm-line{display:flex;justify-content:space-between;gap:10px;font-size:13px;padding-top:8px;color:#111111 !important}',
            '#clinic-bill-modal .cbm-line.grand{font-weight:700;font-size:15px}',
            '#clinic-bill-modal .cbm-note{font-size:13px;line-height:1.55;color:rgba(17,17,17,.75) !important;margin:12px 0 0}',
            '#clinic-bill-modal .cbm-note.strong{font-weight:600;color:#111111 !important}',
            '#clinic-bill-modal .cbm-warn{font-size:13px;line-height:1.55;margin:10px 0 0;padding:10px 12px;border-radius:10px;background:rgba(245,158,11,.14) !important;color:#7c4a03 !important}',
            '#clinic-bill-modal .cbm-error{font-size:13px;line-height:1.5;margin:0 0 10px;padding:10px 12px;border-radius:10px;background:rgba(239,68,68,.1) !important;color:#991b1b !important}',
            '#clinic-bill-modal .cbm-heading{font-size:15px;font-weight:700;margin:4px 0 8px;color:#111111 !important}',
            '#clinic-bill-modal .cbm-btn{display:block;width:100%;margin-top:12px;padding:12px 14px;border-radius:10px;font:inherit;font-size:14px;font-weight:600;cursor:pointer;text-align:center;border:1px solid rgba(17,17,17,.18) !important;background:#ffffff !important;color:#111111 !important}',
            '#clinic-bill-modal .cbm-btn.primary{background:#111111 !important;border-color:#111111 !important;color:#ffffff !important}',
            '#clinic-bill-modal .cbm-btn:disabled{opacity:.55;cursor:default}',
            '#clinic-bill-modal .cbm-choice{display:flex;align-items:center;gap:12px;width:100%;margin-top:10px;padding:14px;border-radius:12px;font:inherit;font-size:14px;font-weight:600;text-align:left;cursor:pointer;border:1px solid rgba(17,17,17,.15) !important;background:#fafafa !important;color:#111111 !important}',
            '#clinic-bill-modal .cbm-choice i{width:22px;text-align:center;font-size:18px}',
            '#clinic-bill-modal .cbm-choice small{display:block;font-weight:400;font-size:12px;color:rgba(17,17,17,.6) !important}',
            '#clinic-bill-modal .cbm-choice:disabled{opacity:.5;cursor:default}',
            '#clinic-bill-modal .cbm-loading{padding:30px 0;text-align:center;font-size:13px;color:rgba(17,17,17,.6) !important}',
            '#cbm-toast{position:fixed;left:50%;bottom:90px;transform:translateX(-50%);z-index:10060;max-width:calc(100% - 32px);padding:10px 16px;border-radius:10px;background:#111111;color:#ffffff;font-size:13px;line-height:1.4;box-shadow:0 5px 20px rgba(0,0,0,.25)}'
        ].join('\n');
        document.head.appendChild(style);
    }

    function ensureRoot() {
        var root = document.getElementById('clinic-bill-modal');
        if (root) return root;
        ensureStyle();
        root = document.createElement('div');
        root.id = 'clinic-bill-modal';
        root.setAttribute('aria-hidden', 'true');
        root.innerHTML = '<div class="cbm-sheet" role="dialog" aria-modal="true" aria-labelledby="cbm-title" tabindex="-1">' +
            '<div class="cbm-head"><span class="cbm-title" id="cbm-title"></span>' +
            '<button type="button" class="cbm-close" data-cbm="close" aria-label="Tutup">&times;</button></div>' +
            '<div id="cbm-body"></div></div>';
        document.body.appendChild(root);
        root.addEventListener('click', onClick);
        return root;
    }

    function toast(message) {
        var old = document.getElementById('cbm-toast');
        if (old) old.remove();
        var node = document.createElement('div');
        node.id = 'cbm-toast';
        node.setAttribute('role', 'status');
        node.textContent = message;
        document.body.appendChild(node);
        window.setTimeout(function () { node.remove(); }, 3000);
    }

    function noticeHtml() {
        return state.notice ? '<p class="cbm-error" role="alert">' + escapeHtml(state.notice) + '</p>' : '';
    }

    function canPay(bill) {
        return Boolean(bill) && bill.status === 'confirmed' && Number(bill.amount_due_idr) > 0;
    }

    // Saldo covers the whole bill: the patient can pay it here, and it is lunas at once.
    function canPaySaldo(bill) {
        return Boolean(bill) && bill.status === 'confirmed' && bill.va_reason === 'covered_by_saldo' && Number(bill.total_idr) > 0;
    }

    function itemPrice(item) {
        if (item.price_idr != null) return item.price_idr;
        var qty = Number(item.quantity) || 0;
        return qty > 0 ? Math.round((Number(item.total_idr) || 0) / qty) : item.total_idr;
    }

    function itemsHtml(items) {
        var rows = (items || []).map(function (item) {
            return '<tr><td>' + escapeHtml(item.name) + '</td>' +
                '<td class="num">' + escapeHtml(Number(item.quantity) || 0) + '</td>' +
                '<td class="num">' + escapeHtml(rupiah(itemPrice(item))) + '</td>' +
                '<td class="num">' + escapeHtml(rupiah(item.total_idr)) + '</td></tr>';
        }).join('');
        return '<table class="cbm-items" data-tour="bill-items"><thead><tr><th>Rincian</th><th class="num">Jml</th><th class="num">Harga</th><th class="num">Jumlah</th></tr></thead>' +
            '<tbody>' + rows + '</tbody></table>';
    }

    function metaHtml(bill) {
        var html = '<div class="cbm-meta"><span>Tanggal kunjungan</span><strong id="cbm-visit-date">' + escapeHtml(formatDate(state.visitDate) || '-') + '</strong></div>' +
            '<div class="cbm-meta"><span>Nomor kunjungan</span><strong>' + escapeHtml(state.mrId) + '</strong></div>';
        if (bill && bill.reference_number) {
            html += '<div class="cbm-meta"><span>Nomor tagihan</span><strong>' + escapeHtml(bill.reference_number) + '</strong></div>';
        }
        return html;
    }

    function renderDetails() {
        var bill = state.bill;
        if (!bill || bill.status === 'draft') {
            return noticeHtml() + metaHtml(null) + '<p class="cbm-note strong">' + escapeHtml(COPY.preparing) + '</p>' +
                '<button type="button" class="cbm-btn" data-cbm="close">Tutup</button>';
        }
        var html = noticeHtml() + metaHtml(bill) + itemsHtml(bill.items) +
            '<div class="cbm-line grand"><span>Total tagihan</span><span>' + escapeHtml(rupiah(bill.total_idr)) + '</span></div>';
        if (Number(bill.saldo_used_idr) > 0 && bill.status !== 'cancelled') {
            html += '<div class="cbm-line"><span>Dipotong dari saldo</span><span>' + escapeHtml(rupiah(bill.saldo_used_idr)) + '</span></div>';
        }
        if (bill.status === 'confirmed') {
            html += '<div class="cbm-line grand cbm-due" data-tour="bill-due"><span>Yang perlu dibayar</span><span>' + escapeHtml(rupiah(bill.amount_due_idr)) + '</span></div>';
        }
        if (bill.status_label) {
            html += '<div class="cbm-line"><span>Status</span><span>' + escapeHtml(bill.status_label) + '</span></div>';
        }
        if (bill.status === 'paid') {
            html += '<p class="cbm-note strong">' + escapeHtml(COPY.paid) + '</p>';
            if (bill.payment_label) html += '<div class="cbm-line"><span>Cara bayar</span><span>' + escapeHtml(bill.payment_label) + '</span></div>';
            var paidAt = formatDateTime(bill.paid_at);
            if (paidAt) html += '<div class="cbm-line"><span>Dibayar</span><span>' + escapeHtml(paidAt) + '</span></div>';
        } else if (bill.status === 'confirmed') {
            if (!canPay(bill)) {
                html += '<p class="cbm-note">' + escapeHtml(REASON_COPY[bill.va_reason] || REASON_COPY.not_available) + '</p>';
            } else if (bill.cash_chosen_at && !bill.open_order) {
                html += '<p class="cbm-note">Anda memilih bayar tunai di kasir.</p>';
            }
        }
        if (canPay(bill)) {
            html += '<button type="button" class="cbm-btn primary" data-cbm="pay" data-tour="bill-pay">Bayar</button>';
        } else if (canPaySaldo(bill)) {
            html += '<button type="button" class="cbm-btn primary" data-cbm="saldo" data-tour="bill-pay">' + escapeHtml(COPY.saldo) + '</button>';
        }
        if (bill.status === 'confirmed' || bill.status === 'paid') {
            html += '<button type="button" class="cbm-btn" data-cbm="invoice"' + (state.busy ? ' disabled' : '') + '>' + escapeHtml(COPY.invoice) + '</button>';
        }
        return html;
    }

    function vaMethods() {
        return state.methods.filter(function (method) { return method.type === 'va' && METHOD_KEY_PATTERN.test(method.key || ''); });
    }

    function qrisMethod() {
        return state.methods.find(function (method) { return method.type === 'qris' && METHOD_KEY_PATTERN.test(method.key || ''); }) || null;
    }

    function ovoMethod() {
        return state.methods.find(function (method) { return method.key === 'ovo'; }) || null;
    }

    function doublePayWarning(order) {
        var label = order.method_label || 'online';
        return '<p class="cbm-warn" role="status">' + escapeHtml('Anda sudah membuat pembayaran ' + label +
            ' untuk tagihan ini. Kalau membayar tunai, jangan bayar ' + label + ' itu, supaya tidak terbayar dua kali.') + '</p>';
    }

    function choiceButton(action, icon, label, disabled, hint) {
        return '<button type="button" class="cbm-choice" data-cbm="' + action + '"' + (disabled ? ' disabled' : '') + '>' +
            '<i class="fa-solid ' + icon + '" aria-hidden="true"></i><span>' + escapeHtml(label) +
            (hint ? '<small>' + escapeHtml(hint) + '</small>' : '') + '</span></button>';
    }

    function renderChoice() {
        var bill = state.bill;
        var html = noticeHtml() + '<h3 class="cbm-heading">' + escapeHtml(COPY.choose) + '</h3>' +
            '<div class="cbm-line grand"><span>Yang perlu dibayar</span><span>' + escapeHtml(rupiah(bill.amount_due_idr)) + '</span></div>' +
            '<div class="cbm-choices" data-tour="bill-choices">';
        if (bill.open_order) {
            html += choiceButton('continue', bill.open_order.method_type === 'qris' ? 'fa-qrcode' : (bill.open_order.method_type === 'ewallet' ? 'fa-wallet' : 'fa-building-columns'),
                'Lanjutkan pembayaran ' + (bill.open_order.method_label || ''), false, '');
        } else {
            var onlineOk = bill.va_allowed;
            html += choiceButton('va', 'fa-building-columns', COPY.va, !onlineOk || !vaMethods().length, '');
            html += choiceButton('qris', 'fa-qrcode', COPY.qris, !onlineOk || !qrisMethod(), onlineOk && !qrisMethod() ? 'Belum tersedia' : '');
            if (ovoMethod()) html += choiceButton('ovo', 'fa-wallet', COPY.ovo, !onlineOk, '');
            if (!onlineOk) {
                html += '<p class="cbm-note">' + escapeHtml(REASON_COPY[bill.va_reason] || REASON_COPY.not_available) + '</p>';
            }
        }
        html += choiceButton('cash', 'fa-money-bill-wave', COPY.cash, state.busy, '');
        if (bill.open_order) html += doublePayWarning(bill.open_order);
        html += '</div><button type="button" class="cbm-btn" data-cbm="details">Kembali</button>';
        return html;
    }

    function renderBanks() {
        var html = noticeHtml() + '<h3 class="cbm-heading">Pilih bank</h3>';
        html += vaMethods().map(function (method) {
            return '<button type="button" class="cbm-choice" data-cbm="bank" data-key="' + escapeHtml(method.key) + '">' +
                '<i class="fa-solid fa-building-columns" aria-hidden="true"></i><span>' + escapeHtml(method.label) + '</span></button>';
        }).join('');
        return html + '<button type="button" class="cbm-btn" data-cbm="choice">Kembali</button>';
    }

    function renderCash() {
        var bill = state.bill;
        var html = '<h3 class="cbm-heading">' + escapeHtml(COPY.cashTitle) + '</h3>' +
            '<p class="cbm-note">' + escapeHtml(COPY.cashBody + rupiah(bill.amount_due_idr) + '.') + '</p>';
        if (state.cashOpenOrder) html += doublePayWarning(state.cashOpenOrder);
        return html + '<button type="button" class="cbm-btn" data-cbm="choice">' + escapeHtml(COPY.onlineInstead) + '</button>' +
            '<button type="button" class="cbm-btn primary" data-cbm="close">Tutup</button>';
    }

    function renderSaldoConfirm() {
        var bill = state.bill;
        return noticeHtml() + '<p class="cbm-note strong">Bayar ' + escapeHtml(rupiah(bill.total_idr)) + ' dengan saldo?</p>' +
            '<p class="cbm-note">Tagihan langsung lunas.</p>' +
            '<button type="button" class="cbm-btn primary" data-cbm="saldo-pay"' + (state.busy ? ' disabled' : '') + '>' + escapeHtml(COPY.saldo) + '</button>' +
            '<button type="button" class="cbm-btn" data-cbm="details"' + (state.busy ? ' disabled' : '') + '>Kembali</button>';
    }

    function render() {
        var root = ensureRoot();
        var title = document.getElementById('cbm-title');
        if (title) title.textContent = state.additionalId ? COPY.titleAdditional : COPY.title;
        var body;
        if (state.screen === 'loading') {
            body = noticeHtml() + '<div class="cbm-loading"><i class="fa-solid fa-spinner fa-spin"></i> Memuat tagihan...</div>';
        } else if (state.screen === 'error') {
            body = '<p class="cbm-error" role="alert">' + escapeHtml(COPY.loadError) + '</p>' +
                '<button type="button" class="cbm-btn primary" data-cbm="retry">Coba lagi</button>';
        } else if (state.screen === 'choice' && canPay(state.bill)) {
            body = renderChoice();
        } else if (state.screen === 'banks' && canPay(state.bill)) {
            body = renderBanks();
        } else if (state.screen === 'cash' && state.bill) {
            body = renderCash();
        } else if (state.screen === 'saldo' && canPaySaldo(state.bill)) {
            body = renderSaldoConfirm();
        } else {
            state.screen = 'details';
            body = renderDetails();
        }
        root.querySelector('#cbm-body').innerHTML = body;
        attachTour();
    }

    // ---------------------------------------------------------------- Guided tour

    var tourLoading = null;

    function loadTour() {
        if (window.GuidedTour) return Promise.resolve(window.GuidedTour);
        if (!tourLoading) {
            tourLoading = new Promise(function (resolve, reject) {
                var script = document.createElement('script');
                script.src = TOUR_URL;
                script.onload = function () { if (window.GuidedTour) resolve(window.GuidedTour); else reject(new Error('missing')); };
                script.onerror = reject;
                document.head.appendChild(script);
            }).catch(function () {
                tourLoading = null;
                return null;
            });
        }
        return tourLoading;
    }

    function tourForScreen() {
        if (state.screen === 'choice') return TOURS.choice;
        if (state.screen === 'details' && state.bill && state.bill.status !== 'draft') return TOURS.details;
        return null;
    }

    // "Lihat panduan" below the buttons; the tour starts by itself once, when the patient can pay.
    function attachTour() {
        var tour = tourForScreen();
        if (!tour) return;
        var screen = state.screen;
        var opened = state.token;
        loadTour().then(function (GuidedTour) {
            var body = document.getElementById('cbm-body');
            if (!GuidedTour || !body || opened !== state.token || screen !== state.screen || !isOpen()) return;
            GuidedTour.link(body, tour.id, tour.steps);
            if (!canPay(state.bill)) return;
            window.setTimeout(function () {
                if (opened === state.token && screen === state.screen && isOpen()) GuidedTour.start(tour.id, tour.steps);
            }, 250);
        });
    }

    function show(screen) {
        state.screen = screen;
        state.notice = '';
        render();
        var sheet = document.querySelector('#clinic-bill-modal .cbm-sheet');
        if (sheet) sheet.scrollTop = 0;
    }

    // ---------------------------------------------------------------- Actions

    async function chooseCash() {
        if (state.busy) return;
        state.busy = true;
        state.notice = '';
        render();
        var opened = state.token;
        try {
            var data = await api(PREPAY_API + billBase(state.mrId, state.additionalId) + '/cash', { method: 'POST' });
            state.busy = false;
            if (opened !== state.token) return;
            if (!data.cash_chosen_at) {
                await reload(COPY.changed);
                return;
            }
            state.cashOpenOrder = data.open_order || null;
            state.bill.cash_chosen_at = data.cash_chosen_at;
            show('cash');
        } catch (error) {
            state.busy = false;
            if (opened !== state.token) return;
            if (error.code === 'BILL_NOT_PAYABLE' || error.status === 404) {
                await reload(error.message || COPY.changed);
                return;
            }
            state.notice = error.message || 'Gagal menyimpan pilihan. Silakan coba lagi.';
            render();
        }
    }

    async function paySaldo() {
        if (state.busy) return;
        state.busy = true;
        state.notice = '';
        render();
        var opened = state.token;
        try {
            await api(PREPAY_API + billBase(state.mrId, state.additionalId) + '/saldo', { method: 'POST' });
            state.busy = false;
            if (opened !== state.token) return;
            toast(COPY.saldoPaid);
            await reload('');
        } catch (error) {
            state.busy = false;
            if (opened !== state.token) return;
            if (error.status === 409 || error.status === 404) {
                await reload(error.message || COPY.changed);
                return;
            }
            state.notice = error.message || COPY.saldoError;
            render();
        }
    }

    async function openInvoice(options) {
        var mrId = options && MR_PATTERN.test(options.mrId || '') ? options.mrId : '';
        var additionalId = options && ID_PATTERN.test(String(options.additionalId || '')) ? String(options.additionalId) : '';
        if (!mrId) return false;
        try {
            var data = await api(visitBase(mrId, additionalId) + '/invoice');
            if (!data.downloadUrl) throw new Error(COPY.invoiceError);
            // JSON + window.open (never a blob: the signed R2 URL would fail CORS).
            var opened = window.open(data.downloadUrl, '_blank');
            if (!opened) window.location.href = data.downloadUrl;
            return true;
        } catch (error) {
            toast(error.message || COPY.invoiceError);
            return false;
        }
    }

    async function invoiceFromModal() {
        if (state.busy) return;
        state.busy = true;
        render();
        await openInvoice({ mrId: state.mrId, additionalId: state.additionalId });
        state.busy = false;
        if (state.screen === 'details') render();
    }

    function onClick(event) {
        var root = document.getElementById('clinic-bill-modal');
        if (event.target === root) {
            close();
            return;
        }
        var target = event.target.closest('[data-cbm]');
        if (!target || target.disabled) return;
        var action = target.getAttribute('data-cbm');
        if (action === 'close') {
            close();
        } else if (action === 'retry') {
            reload('');
        } else if (action === 'pay' || action === 'choice') {
            show('choice');
        } else if (action === 'details') {
            show('details');
        } else if (action === 'invoice') {
            invoiceFromModal();
        } else if (action === 'va') {
            show('banks');
        } else if (action === 'bank') {
            var key = target.getAttribute('data-key') || '';
            if (vaMethods().some(function (method) { return method.key === key; })) window.location.href = payPageUrl(key);
        } else if (action === 'qris') {
            var qris = qrisMethod();
            if (qris) window.location.href = payPageUrl(qris.key);
        } else if (action === 'ovo') {
            if (ovoMethod()) window.location.href = payPageUrl('ovo');
        } else if (action === 'continue') {
            window.location.href = payPageUrl('');
        } else if (action === 'cash') {
            chooseCash();
        } else if (action === 'saldo') {
            show('saldo');
        } else if (action === 'saldo-pay') {
            paySaldo();
        }
    }

    // Capture phase: one Escape closes only the top-most layer (an open guided tour handles its own Escape
    // first; the Riwayat Kunjungan sheet under this modal must stay open).
    function onKeydown(event) {
        if (event.key !== 'Escape' || !isOpen()) return;
        if (window.GuidedTour && window.GuidedTour.isOpen()) return;
        event.stopPropagation();
        close();
    }

    function isOpen() {
        var root = document.getElementById('clinic-bill-modal');
        return Boolean(root && root.classList.contains('open'));
    }

    // ---------------------------------------------------------------- Public

    function open(options) {
        options = options || {};
        var mrId = MR_PATTERN.test(options.mrId || '') ? options.mrId : '';
        var additionalId = ID_PATTERN.test(String(options.additionalId || '')) ? String(options.additionalId) : '';
        if (!mrId) return false;
        var root = ensureRoot();
        state.token += 1;
        state.mrId = mrId;
        state.additionalId = additionalId;
        state.visitDate = options.visitDate || null;
        state.onClose = typeof options.onClose === 'function' ? options.onClose : null;
        state.bill = null;
        state.methods = [];
        state.busy = false;
        state.cashOpenOrder = null;
        if (!isOpen()) state.lastFocus = document.activeElement;
        root.classList.add('open');
        root.setAttribute('aria-hidden', 'false');
        document.body.style.overflow = 'hidden';
        var sheet = root.querySelector('.cbm-sheet');
        if (sheet) sheet.focus();
        reload('');
        loadVisitDate();
        return true;
    }

    function close() {
        var root = document.getElementById('clinic-bill-modal');
        if (!root || !root.classList.contains('open')) return;
        state.token += 1;
        if (window.GuidedTour && window.GuidedTour.isOpen()) window.GuidedTour.close();
        root.classList.remove('open');
        root.setAttribute('aria-hidden', 'true');
        document.body.style.overflow = '';
        var callback = state.onClose;
        state.onClose = null;
        if (state.lastFocus && typeof state.lastFocus.focus === 'function') state.lastFocus.focus();
        if (callback) {
            try { callback(); } catch (error) { /* page refresh is best effort */ }
        }
    }

    function openFromQuery(options) {
        var query = new URLSearchParams(window.location.search);
        var mrId = query.get('tagihan') || '';
        if (!MR_PATTERN.test(mrId)) return false;
        var additionalId = query.get('tambahan') || '';
        return open(Object.assign({}, options || {}, {
            mrId: mrId,
            additionalId: ID_PATTERN.test(additionalId) ? additionalId : ''
        }));
    }

    document.addEventListener('keydown', onKeydown, true);

    window.ClinicBillModal = Object.freeze({
        open: open,
        openFromQuery: openFromQuery,
        openInvoice: openInvoice,
        close: close,
        isOpen: isOpen
    });
})();
