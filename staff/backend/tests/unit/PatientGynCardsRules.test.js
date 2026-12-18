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
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-12-01' }, { bookingDates: ['2026-12-26'] }))
        .toEqual({ date: '2026-12-01', state: 'booked', days: 18, booking_date: '2026-12-26' });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-12-01' }, { bookingDates: ['2026-12-26'], visitSince: true })).toBeNull();
});

describe('cycleCard', () => {
    const c = (o) => r.cycleCard({ age: 30, logged: [], clinic: null, lastPregnancyEnd: null, today: T, ...o });

    test('age under 10 gives null', () => { expect(c({ age: 9 })).toBeNull(); });

    test('recent pregnancy end', () => {
        expect(c({ lastPregnancyEnd: '2026-08-01', clinic: { hpht: '2026-12-01', siklus_mens: '28', record_date: '2026-12-05' } })).toBeNull();
        expect(c({ lastPregnancyEnd: '2026-08-01', logged: ['2026-12-03'] })).toMatchObject({ source: 'patient', last_period: '2026-12-03' });
    });

    test('invitation and age rules', () => {
        expect(c({})).toEqual({ source: null, source_date: null, last_period: null, cycle_day: null, next_period: null, average_days: null, predict: false, can_log: 'page' });
        expect(c({ age: 55 })).toBeNull();
        expect(c({ age: 17 }).can_log).toBe('inline');
        expect(c({ age: null }).can_log).toBe('page');
        expect(c({ age: 52, logged: ['2025-11-01'] })).toBeNull();
    });

    test('patient log with average and prediction', () => {
        expect(c({ logged: ['2026-12-03', '2026-11-04', '2026-10-05'] }))
            .toEqual({ source: 'patient', source_date: '2026-12-03', last_period: '2026-12-03', cycle_day: 17, next_period: '2027-01-02', average_days: 30, predict: true, can_log: 'page' });
        expect(c({ logged: ['2026-12-03'] })).toMatchObject({ cycle_day: 17, next_period: null, average_days: null, predict: false });
        expect(c({ logged: ['2026-12-03', '2026-08-01'] }).average_days).toBeNull();
    });

    test('clinic candidate', () => {
        expect(c({ clinic: { hpht: '2026-12-10', siklus_mens: '28', metode_kb: 'iud', record_date: '2026-12-12' } }))
            .toMatchObject({ source: 'clinic', source_date: '2026-12-12', cycle_day: 10, next_period: '2027-01-07', predict: true });
        expect(c({ clinic: { hpht: '2026-12-10', siklus_mens: '28', metode_kb: 'suntik_3bln', record_date: '2026-12-12' } })).toMatchObject({ predict: false, next_period: null });
        expect(c({ logged: ['2026-11-01'], clinic: { hpht: '2026-12-10', siklus_mens: '', record_date: '2026-12-12' } }).source).toBe('clinic');
        expect(c({ clinic: { hpht: '2026-05-01', siklus_mens: '28', record_date: '2026-05-02' } }).source).toBeNull();
        expect(c({ clinic: { hpht: '2027-01-01', siklus_mens: '28', record_date: '2026-12-12' } }).source).toBeNull();
        expect(c({ clinic: { hpht: '-', siklus_mens: '-', record_date: '2026-12-12' } }).source).toBeNull();
    });

    test('tie goes to patient; old period has no day or prediction', () => {
        expect(c({ logged: ['2026-12-10'], clinic: { hpht: '2026-12-10', siklus_mens: '28', record_date: '2026-12-12' } }).source).toBe('patient');
        expect(c({ logged: ['2026-09-01', '2026-08-02'] })).toMatchObject({ last_period: '2026-09-01', cycle_day: null, next_period: null, predict: false });
    });
});
