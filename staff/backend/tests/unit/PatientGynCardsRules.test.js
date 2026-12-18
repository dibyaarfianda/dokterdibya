const r = require('../../services/PatientGynCardsRules');

const T = '2026-12-19';

test('age and group', () => {
    expect(r.ageOn('2007-12-20', T)).toBe(18);
    expect(r.ageOn('2007-12-19', T)).toBe(19);
    expect(r.ageOn('', T)).toBeNull();
    expect([9, 10, 19, 20, 39, 40, 49, 50, null].map(r.ageGroup))
        .toEqual(['under_10', '10_19', '10_19', '20_39', '20_39', '40_49', '40_49', '50_plus', '20_39']);
});

test('validYmd is a strict calendar check', () => {
    expect(r.validYmd('2027-01-09')).toBe('2027-01-09');
    expect(r.validYmd('2027-02-31')).toBeNull();
    expect(r.validYmd('-')).toBeNull();
    expect(r.validYmd('')).toBeNull();
    expect(r.validYmd(null)).toBeNull();
});

test('kontrol states', () => {
    const k = (p, extra = {}) => r.kontrolCard({ planning: p, bookingDates: [], visitSince: false, today: T, ...extra });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2027-01-09' })).toEqual({ date: '2027-01-09', state: 'upcoming', days: 21, booking_date: null });
    expect(k({ kontrol_interval: 'tanggal', kontrol_date: T }).days).toBe(0);
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-12-01' })).toMatchObject({ state: 'overdue', days: 18 });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-09-20' })).toMatchObject({ state: 'overdue', days: 90 });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-09-19' })).toBeNull(); // 91 days
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-12-01' }, { visitSince: true })).toBeNull();
    expect(k({ kontrol_interval: 'tidak_perlu', kontrol_date: '2027-01-09' })).toBeNull();
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '' })).toBeNull();
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2027-02-31' })).toBeNull();
    expect(k(null)).toBeNull();
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2027-01-09' }, { bookingDates: ['2027-01-10', '2026-12-26'] }))
        .toEqual({ date: '2027-01-09', state: 'booked', days: 21, booking_date: '2026-12-26' });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-09-19' }, { bookingDates: ['2026-12-26'] })).toBeNull(); // a booking alone never creates the card
});
