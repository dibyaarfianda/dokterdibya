// /my-bookings is sorted by date DESC. The home panel shows the earliest active booking
// (confirmed / pending / pending_confirmation) dated today or later, or null when there is
// none: a past booking (attended or missed) is never shown. Dates are 'YYYY-MM-DD' strings
// built from local date parts (no UTC conversion).
const ACTIVE = ['confirmed', 'pending', 'pending_confirmation'];
export function pickHomeBooking(bookings, now = new Date()) {
    const today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    const dateOf = (b) => String(b.appointment_date || '').slice(0, 10);
    const upcoming = (bookings || [])
        .filter(b => ACTIVE.includes(b.status) && dateOf(b) >= today)
        .sort((a, b) => (dateOf(a) < dateOf(b) ? -1 : dateOf(a) > dateOf(b) ? 1 : 0));
    return upcoming[0] || null;
}
