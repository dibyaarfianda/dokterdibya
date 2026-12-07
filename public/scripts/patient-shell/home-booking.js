// /my-bookings is sorted by date DESC. The home panel shows the earliest booking that is
// not past and not cancelled; with none, it keeps the first row. Dates are 'YYYY-MM-DD'
// strings built from local date parts (no UTC conversion).
export function pickHomeBooking(bookings, now = new Date()) {
    const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    const dateOf = (b) => String(b.appointment_date || '').slice(0, 10);
    const upcoming = bookings
        .filter(b => b.status !== 'cancelled' && dateOf(b) >= today)
        .sort((a, b) => (dateOf(a) < dateOf(b) ? -1 : dateOf(a) > dateOf(b) ? 1 : 0));
    return upcoming[0] || bookings[0];
}
