/* Booking upcoming/status rules for the patient portal (UMD, no dependencies). */
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.VisitBookingRules = api;
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';

    var UPCOMING_STATUSES = { confirmed: 1, pending: 1, pending_confirmation: 1 };

    var STATUS_INFO = {
        confirmed: { label: 'Dikonfirmasi', tone: 'info', icon: 'fa-check-circle' },
        pending: { label: 'Menunggu Konfirmasi', tone: 'warning', icon: 'fa-hourglass-half' },
        pending_confirmation: { label: 'Menunggu Konfirmasi', tone: 'warning', icon: 'fa-hourglass-half' },
        cancelled: { label: 'Dibatalkan', tone: 'danger', icon: 'fa-times-circle' },
        completed: { label: 'Selesai', tone: 'success', icon: 'fa-check-double' },
        no_show: { label: 'Tidak hadir', tone: 'muted', icon: 'fa-user-slash' }
    };

    function pad(n) { return (n < 10 ? '0' : '') + n; }

    // Calendar date in WIB. Server and phones run in WIB, so local parts are used.
    function todayWib(now) {
        var d = now || new Date();
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    }

    // 'YYYY-MM-DD' for a booking date. The API sends a plain date string; a UTC
    // timestamp ('...Z') is converted to the WIB calendar day, never sliced.
    function dateOnly(value) {
        if (value === null || value === undefined) return '';
        if (value instanceof Date) return isNaN(value.getTime()) ? '' : todayWib(value);
        var s = String(value);
        if (/T.*Z$/i.test(s)) {
            var t = new Date(s);
            if (isNaN(t.getTime())) return '';
            var w = new Date(t.getTime() + 7 * 3600 * 1000);
            return w.getUTCFullYear() + '-' + pad(w.getUTCMonth() + 1) + '-' + pad(w.getUTCDate());
        }
        return s.slice(0, 10);
    }

    function isUpcomingBooking(booking, today) {
        if (!booking || !UPCOMING_STATUSES[booking.status]) return false;
        var d = dateOnly(booking.appointment_date);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
        return d >= String(today);
    }

    function bookingStatusInfo(status) {
        var info = STATUS_INFO[status];
        if (info) return { label: info.label, tone: info.tone, icon: info.icon };
        return { label: String(status), tone: 'muted', icon: 'fa-circle' };
    }

    return {
        todayWib: todayWib,
        isUpcomingBooking: isUpcomingBooking,
        bookingStatusInfo: bookingStatusInfo
    };
});
