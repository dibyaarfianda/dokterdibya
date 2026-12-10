const R = require('../../../../public/scripts/visit-booking-rules.js');

test('a booking dated today is upcoming, yesterday is not', () => {
    expect(R.isUpcomingBooking({ status: 'confirmed', appointment_date: '2026-12-10' }, '2026-12-10')).toBe(true);
    expect(R.isUpcomingBooking({ status: 'confirmed', appointment_date: '2026-12-08' }, '2026-12-10')).toBe(false);
    expect(R.isUpcomingBooking({ status: 'confirmed', appointment_date: '2026-12-10T00:00:00.000+07:00' }, '2026-12-10')).toBe(true);
});

test('my-bookings sends a plain YYYY-MM-DD string (normalizeAppointmentDate)', () => {
    expect(R.isUpcomingBooking({ status: 'pending', appointment_date: '2026-12-11' }, '2026-12-10')).toBe(true);
});

test('a UTC ISO timestamp is read as the WIB calendar date', () => {
    // 2026-12-09T17:00:00Z is 2026-12-10 00:00 WIB
    expect(R.isUpcomingBooking({ status: 'confirmed', appointment_date: '2026-12-09T17:00:00.000Z' }, '2026-12-10')).toBe(true);
    expect(R.isUpcomingBooking({ status: 'confirmed', appointment_date: '2026-12-09T16:59:59.000Z' }, '2026-12-10')).toBe(false);
});

test('only confirmed, pending and pending_confirmation can be upcoming', () => {
    ['confirmed', 'pending', 'pending_confirmation'].forEach((s) => {
        expect(R.isUpcomingBooking({ status: s, appointment_date: '2026-12-20' }, '2026-12-10')).toBe(true);
    });
    ['no_show', 'cancelled', 'completed', 'weird'].forEach((s) => {
        expect(R.isUpcomingBooking({ status: s, appointment_date: '2026-12-20' }, '2026-12-10')).toBe(false);
    });
});

test('missing or invalid input is not upcoming', () => {
    expect(R.isUpcomingBooking(null, '2026-12-10')).toBe(false);
    expect(R.isUpcomingBooking({ status: 'confirmed' }, '2026-12-10')).toBe(false);
});

test('no_show shows as Tidak hadir', () => {
    expect(R.bookingStatusInfo('no_show')).toMatchObject({ label: 'Tidak hadir', tone: 'muted' });
    expect(R.bookingStatusInfo('weird')).toMatchObject({ label: 'weird', tone: 'muted' });
});

test('status map labels and tones', () => {
    expect(R.bookingStatusInfo('confirmed')).toMatchObject({ label: 'Dikonfirmasi', tone: 'info' });
    expect(R.bookingStatusInfo('pending')).toMatchObject({ label: 'Menunggu Konfirmasi', tone: 'warning' });
    expect(R.bookingStatusInfo('pending_confirmation')).toMatchObject({ label: 'Menunggu Konfirmasi', tone: 'warning' });
    expect(R.bookingStatusInfo('cancelled')).toMatchObject({ label: 'Dibatalkan', tone: 'danger' });
    expect(R.bookingStatusInfo('completed')).toMatchObject({ label: 'Selesai', tone: 'success' });
    expect(typeof R.bookingStatusInfo('confirmed').icon).toBe('string');
});

test('todayWib uses local date parts', () => {
    expect(R.todayWib(new Date(2026, 11, 10, 0, 30))).toBe('2026-12-10');
    expect(R.todayWib(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
});
