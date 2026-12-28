import { notificationDestination } from '../notification-link.js?v=20261214ketuban1';
const POPUP_WATCH_MS = 30000;

export function createPatientNotificationController(options = {}) {
    const escapeHtml = options.escapeHtml || (value => String(value ?? ''));
    const formatInfoTime = options.formatInfoTime || (value => String(value || ''));
    const getToken = options.getToken || (() => '');
    const loadNotificationCount = options.loadNotificationCount || (() => {});
    const logout = options.logout || (() => {});
    const openTopbarModal = options.openTopbarModal || (() => {});
    const renderModalLoading = options.renderModalLoading || (() => '');
    const requireRealPatient = options.requireRealPatient || (() => true);
    const stopEvent = options.stopEvent || (() => {});
    let notifications = [];

    function getIcon(type) {
        const iconMap = {
            question_reply: 'fa-solid fa-reply',
            thread_closed: 'fa-solid fa-circle-check',
            booking_confirmed: 'fa-regular fa-calendar-check',
            booking_cancelled: 'fa-regular fa-calendar-xmark',
            appointment: 'fa-regular fa-calendar',
            new_document: 'fa-regular fa-file-lines',
            document: 'fa-regular fa-file-lines',
            new_usg: 'fa-regular fa-image',
            new_lab: 'fa-solid fa-flask',
            announcement: 'fa-solid fa-bullhorn',
            reminder: 'fa-solid fa-bell'
        };
        return iconMap[type] || 'fa-solid fa-bell';
    }

    function render(items) {
        const list = Array.isArray(items) ? items : [];
        const unreadCount = list.filter(item => !item.read_at).length;
        const summary = '<div class="topbar-modal-summary">' +
            '<div><strong>' + list.length + '</strong><span>Total notifikasi</span></div>' +
            '<div><strong>' + unreadCount + '</strong><span>Belum dibaca</span></div>' +
        '</div>';
        if (!list.length) {
            return summary + '<div class="modal-empty"><i class="fa-regular fa-bell-slash"></i><p>Belum ada notifikasi baru.</p></div>';
        }

        const readAll = unreadCount
            ? '<button type="button" class="ghost-action soundable" data-shell-action="mark-all-notifications"><i class="fa-solid fa-check-double"></i> Tandai semua dibaca</button>'
            : '';
        const itemMarkup = list.slice(0, 12).map(item => {
            const isUnread = !item.read_at;
            return '<button type="button" class="notification-item ' + (isUnread ? 'unread' : '') + '" data-shell-action="mark-notification-read" data-notification-id="' + escapeHtml(item.id) + '">' +
                '<span class="notification-icon"><i class="' + getIcon(item.type) + '"></i></span>' +
                '<span class="notification-copy">' +
                    '<strong>' + escapeHtml(item.title || 'Notifikasi') + '</strong>' +
                    '<span>' + escapeHtml(item.message || '') + '</span>' +
                    '<small>' + escapeHtml(formatInfoTime(item.created_at)) + '</small>' +
                '</span>' +
                (isUnread ? '<span class="unread-dot"></span>' : '') +
            '</button>';
        }).join('');
        return summary + readAll + '<div class="notification-list">' + itemMarkup + '</div>';
    }

    async function fetchNotifications() {
        const response = await fetch('/api/patient-notifications?_t=' + Date.now(), {
            headers: {
                'Authorization': 'Bearer ' + getToken(),
                'Cache-Control': 'no-cache'
            },
            cache: 'no-store'
        });
        if (response.status === 401) throw new Error('unauthorized');
        if (!response.ok) throw new Error('notifications failed');
        const data = await response.json().catch(() => ({}));
        return data.success && Array.isArray(data.notifications) ? data.notifications : [];
    }

    const BILL_LINK_PREFIX = '/riwayat-kunjungan.html?tagihan=';
    const ANNOUNCEMENT_LINK = '/info-terbaru.html';
    const CLINIC_BILL_MODAL_URL = '/scripts/clinic-bill-modal.js?v=20261229kronologi1';
    let billModalLoading = null;

    function isBillLink(link) {
        return String(link || '').indexOf(BILL_LINK_PREFIX) === 0;
    }

    // '/riwayat-kunjungan.html?tagihan=<mr>[&tambahan=<id>]' -> { mrId, additionalId }, else null.
    function billFromLink(link) {
        if (!isBillLink(link)) return null;
        const query = new URL(link, window.location.origin).searchParams;
        const mrId = query.get('tagihan') || '';
        if (!/^[A-Za-z0-9-]{3,20}$/.test(mrId)) return null;
        const additionalId = /^[0-9]{1,12}$/.test(query.get('tambahan') || '') ? query.get('tambahan') : '';
        return { mrId, additionalId };
    }

    // The bill modal is a plain script loaded only when a bill pop up is tapped.
    function loadBillModal() {
        if (window.ClinicBillModal) return Promise.resolve(window.ClinicBillModal);
        if (billModalLoading) return billModalLoading;
        billModalLoading = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = CLINIC_BILL_MODAL_URL;
            script.async = true;
            script.onload = () => (window.ClinicBillModal ? resolve(window.ClinicBillModal) : reject(new Error('missing')));
            script.onerror = () => reject(new Error('load'));
            document.head.appendChild(script);
        }).catch(error => {
            billModalLoading = null;
            throw error;
        });
        return billModalLoading;
    }

    async function openBillModal(bill) {
        try {
            await loadBillModal();
            window.ClinicBillModal.open({ mrId: bill.mrId, additionalId: bill.additionalId });
        } catch (_error) {
            window.location.assign(BILL_LINK_PREFIX + encodeURIComponent(bill.mrId) +
                (bill.additionalId ? '&tambahan=' + encodeURIComponent(bill.additionalId) : ''));
        }
    }

    // Pop ups already shown on this page: the watcher below never shows the same one twice.
    const shownPopups = new Set();

    async function showPendingPopup(options = {}) {
        if (!getToken()) return;
        try {
            const response = await fetch('/api/patient-notifications/popup-pending?_t=' + Date.now(), {
                headers: { 'Authorization': 'Bearer ' + getToken(), 'Cache-Control': 'no-cache' },
                cache: 'no-store'
            });
            if (!response.ok) return;
            const data = await response.json();
            const item = data.success && data.notification;
            if (!item || document.getElementById('attendance-confirm-overlay')) return;
            if (options.auto && (shownPopups.has(String(item.id)) || anotherDialogOpen())) return;
            shownPopups.add(String(item.id));
            const link = String(item.link || '');
            const bill = billFromLink(link);
            if (bill) {
                // Klinik Privat bill: the title only; the amount and items are in the bill modal.
                openTopbarModal(item.title || 'Tagihan Klinik Privat dr. Dibya', 'Klinik Privat',
                    '<div class="modal-actions"><button type="button" class="primary-action soundable" data-clinic-bill-popup="' + escapeHtml(item.id) + '">Lihat tagihan</button></div>');
                const button = document.querySelector('[data-clinic-bill-popup]');
                if (button) {
                    button.addEventListener('click', async event => {
                        stopEvent(event);
                        button.disabled = true;
                        await dismissPopup(item.id);
                        if (typeof window.closeTopbarModal === 'function') window.closeTopbarModal();
                        openBillModal(bill);
                    });
                }
                return;
            }
            const bookingLink = link === '/booking-klinik.html'
                ? '<button type="button" class="primary-action soundable" data-shell-action="book-after-patient-popup" data-notification-id="' + escapeHtml(item.id) + '">Booking ulang</button>'
                : link === ANNOUNCEMENT_LINK
                    ? '<button type="button" class="primary-action soundable" data-announcement-popup="' + escapeHtml(item.id) + '">Baca selengkapnya</button>'
                    : '';
            openTopbarModal(item.title || 'Pemberitahuan Klinik', 'Klinik Privat',
                '<p style="white-space:pre-line;line-height:1.6;">' + escapeHtml(item.message || '') + '</p>' +
                '<div class="modal-actions">' + bookingLink +
                '<button type="button" class="ghost-action soundable" data-shell-action="dismiss-patient-popup" data-notification-id="' + escapeHtml(item.id) + '">Saya mengerti</button></div>');
            const readMore = document.querySelector('[data-announcement-popup]');
            if (readMore) {
                // Clinic announcement: the pop up holds the first 200 characters; the full text is on Info Terbaru.
                readMore.addEventListener('click', async event => {
                    stopEvent(event);
                    readMore.disabled = true;
                    await dismissPopup(item.id);
                    window.location.assign(ANNOUNCEMENT_LINK);
                });
            }
        } catch (_error) {}
    }

    async function dismissPopup(id) {
        try {
            const response = await fetch('/api/patient-notifications/' + encodeURIComponent(id) + '/dismiss-popup', {
                method: 'POST',
                headers: { 'Authorization': 'Bearer ' + getToken() }
            });
            if (!response.ok) return false;
            return Boolean((await response.json()).success);
        } catch (_error) {
            return false;
        }
    }

    async function open(event) {
        stopEvent(event);
        if (!requireRealPatient(
            'Notifikasi berisi data pribadi pasien. Masuk dengan akun pasien untuk membukanya.',
            event
        )) return;

        openTopbarModal('Notifikasi', 'Update pasien', renderModalLoading('Memuat notifikasi...'));
        try {
            notifications = await fetchNotifications();
            openTopbarModal('Notifikasi', 'Update pasien', render(notifications));
            loadNotificationCount();
        } catch (error) {
            if (error?.message === 'unauthorized') {
                logout();
                return;
            }
            openTopbarModal(
                'Notifikasi',
                'Update pasien',
                '<div class="modal-empty"><i class="fa-regular fa-bell-slash"></i><p>Notifikasi belum bisa dimuat.</p></div>'
            );
        }
    }

    async function markRead(id) {
        const item = notifications.find(notification => String(notification.id) === String(id));
        if (item) item.read_at = new Date().toISOString();
        openTopbarModal('Notifikasi', 'Update pasien', render(notifications));
        loadNotificationCount();
        try {
            await fetch('/api/patient-notifications/' + encodeURIComponent(id) + '/read', {
                method: 'POST',
                headers: { 'Authorization': 'Bearer ' + getToken() }
            });
        } catch (_error) {}
        // Open what the notification is about (its link, else a page by type). Bill links open the
        // bill modal on Riwayat Kunjungan via ?tagihan=.
        const href = notificationDestination(item);
        if (href) window.location.assign(href);
    }

    async function markAllRead(event) {
        stopEvent(event);
        notifications.forEach(item => { item.read_at = new Date().toISOString(); });
        openTopbarModal('Notifikasi', 'Update pasien', render(notifications));
        loadNotificationCount();
        try {
            await fetch('/api/patient-notifications/read-all', {
                method: 'POST',
                headers: { 'Authorization': 'Bearer ' + getToken() }
            });
        } catch (_error) {}
    }

    function anotherDialogOpen() {
        return Boolean(document.querySelector('#modal-overlay.active, #clinic-bill-modal[aria-hidden="false"], #attendance-confirm-overlay'));
    }

    // A bill (or other pop up) sent while the portal is already open: show it when the app comes back
    // to the front (tapping the push resumes the PWA without a reload) and every 30 s while it is visible.
    function checkPopupWhileOpen() {
        if (document.visibilityState !== 'visible' || anotherDialogOpen()) return;
        showPendingPopup({ auto: true });
    }
    if (typeof window !== 'undefined' && typeof document !== 'undefined' && options.watchPopups !== false) {
        document.addEventListener('visibilitychange', checkPopupWhileOpen);
        window.addEventListener('focus', checkPopupWhileOpen);
        window.setInterval(checkPopupWhileOpen, POPUP_WATCH_MS);
    }

    return Object.freeze({
        dismissPopup,
        markAllRead,
        markRead,
        open,
        showPendingPopup
    });
}
