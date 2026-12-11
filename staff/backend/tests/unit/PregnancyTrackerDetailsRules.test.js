'use strict';

const R = require('../../services/PregnancyTrackerDetailsRules');

describe('PregnancyTrackerDetailsRules', () => {
    test('trimesterOf', () => {
        expect(R.trimesterOf(13)).toBe(1);
        expect(R.trimesterOf(14)).toBe(2);
        expect(R.trimesterOf(27)).toBe(2);
        expect(R.trimesterOf(28)).toBe(3);
    });

    test('hphtOf and daysBetween', () => {
        expect(R.hphtOf({ hpht: null, hpl: '2027-03-10' })).toBe('2026-06-03');
        expect(R.hphtOf({ hpht: null, hpl: null })).toBeNull();
        expect(R.daysBetween('2026-06-03', '2026-11-15')).toBe(165);
        expect(R.daysBetween('2026-03-01', '2026-02-28')).toBe(-1);
    });

    test('hphtOf dates from HPL first, then HPHT', () => {
        expect(R.hphtOf({ hpht: '2026-01-05', hpl: '2027-03-10' })).toBe('2026-06-03');
        expect(R.hphtOf({ hpht: null, hpl: '2027-03-10' })).toBe('2026-06-03');
        expect(R.hphtOf({ hpht: '2026-01-05', hpl: null })).toBe('2026-01-05');
        expect(R.hphtOf({ hpht: null, hpl: null })).toBeNull();
    });

    test('hphtOf and daysBetween accept Date objects via local components', () => {
        expect(R.hphtOf({ hpht: new Date(2026, 0, 5), hpl: null })).toBe('2026-01-05');
        expect(R.hphtOf({ hpht: null, hpl: new Date(2027, 2, 10) })).toBe('2026-06-03');
        expect(R.daysBetween(new Date(2026, 5, 3), new Date(2026, 10, 15))).toBe(165);
    });

    test('gaLabel', () => {
        expect(R.gaLabel(165)).toBe('23 mgg 4 hr');
        expect(R.gaLabel(-1)).toBeNull();
        expect(R.gaLabel(316)).toBeNull();
        expect(R.gaLabel(315)).toBe('45 mgg 0 hr');
    });

    test('parseEfwGrams handles dots and units', () => {
        expect(R.parseEfwGrams('1.200 gram')).toBe(1200);
        expect(R.parseEfwGrams('610')).toBe(610);
        expect(R.parseEfwGrams('1,2 kg')).toBe(1200);
        expect(R.parseEfwGrams('abc')).toBeNull();
        expect(R.parseEfwGrams('7000')).toBeNull();
        expect(R.parseEfwGrams('')).toBeNull();
    });

    test('parseWeightKg', () => {
        expect(R.parseWeightKg('55,5')).toBe(55.5);
        expect(R.parseWeightKg('62.54')).toBe(62.5);
        expect(R.parseWeightKg('20')).toBeNull();
        expect(R.parseWeightKg('')).toBeNull();
    });

    test('parseBp', () => {
        expect(R.parseBp('110/70')).toBe('110/70');
        expect(R.parseBp('110 / 70 mmHg')).toBe('110/70');
        expect(R.parseBp('-')).toBeNull();
    });

    describe('pickUsg', () => {
        const visit = '2026-12-05';
        test('maps real count values', () => {
            const only = (t, extra) => ({ current_trimester: 'first', trimester_1: { date: '', heart_rate: '', crl: '', embryo_count: '', ...t }, ...extra });
            expect(R.pickUsg(only({ embryo_count: 'single' }), visit)).toBeNull();
            expect(R.pickUsg(only({ embryo_count: 'multiple', heart_rate: '150' }), visit)).toMatchObject({ count: 'Kembar' });
            expect(R.pickUsg(only({ embryo_count: 'single', heart_rate: '150' }), visit)).toMatchObject({ count: 'Tunggal' });
            expect(R.pickUsg(only({ embryo_count: 'not_visible', crl: '1.2' }), visit)).toMatchObject({ count: null, crl: '1.2' });
            const f = { current_trimester: 'second', trimester_2: { fetus_count: 'multiple', efw: '610' } };
            expect(R.pickUsg(f, visit)).toMatchObject({ count: 'Kembar' });
        });
        test('ignores filled inactive tabs', () => {
            const rd = {
                current_trimester: 'second',
                trimester_1: { date: '2026-09-01', embryo_count: '1', crl: '5', heart_rate: '160', gs: '3' },
                trimester_2: { date: '2026-12-02', efw: '610', heart_rate: '148', presentation: 'cephalic', afi: '12', fetus_count: '1' },
                screening: {}, trimester_3: {}
            };
            expect(R.pickUsg(rd, visit)).toMatchObject({
                date: '2026-12-02', trimester_key: 'second', efw_g: 610, heart_rate: '148',
                presentation: 'Kepala di bawah', afi: '12', count: '1'
            });
        });
        test('first trimester', () => {
            const rd = {
                current_trimester: 'first',
                trimester_1: { date: '', embryo_count: '1', crl: '2.1', heart_rate: '150' },
                trimester_2: { efw: '' }, screening: {}, trimester_3: {}
            };
            expect(R.pickUsg(rd, visit)).toMatchObject({
                date: visit, trimester_key: 'first', crl: '2.1', heart_rate: '150', count: '1', efw_g: null, afi: null
            });
        });
        test('flat Medify', () => {
            const r = R.pickUsg({ berat_janin: '1.200 gram', presentasi: 'Kepala', ketuban: ' cukup ' }, visit);
            expect(r).toMatchObject({ efw_g: 1200, trimester_key: 'flat', date: visit, presentation: 'Kepala', afi: 'cukup' });
        });
        test('flat maps cephalic', () => {
            expect(R.pickUsg({ presentasi: 'cephalic' }, visit).presentation).toBe('Kepala di bawah');
        });
        test('all empty -> null', () => {
            expect(R.pickUsg({ current_trimester: 'third', trimester_3: { efw: '', date: '2026-12-01' }, trimester_1: {}, trimester_2: {}, screening: {} }, visit)).toBeNull();
            expect(R.pickUsg({}, visit)).toBeNull();
            expect(R.pickUsg(null, visit)).toBeNull();
        });
    });

    describe('pickNextBooking', () => {
        const today = '2026-12-12';
        test('drops past and cancelled, earliest wins', () => {
            const sunday = [
                { date: '2026-12-10', status: 'confirmed', session_label: 'Sesi 1' },
                { date: '2026-12-20', status: 'cancelled', session_label: 'Sesi 1' },
                { date: '2026-12-27', status: 'confirmed', session_label: 'Sesi 2' }
            ];
            const hosp = [
                { date: '2026-12-15', status: 'scheduled', hospital_location: 'rsia_melinda', appointment_time: '09:30:00' },
                { date: '2026-12-14', status: 'completed', hospital_location: 'rsia_melinda' }
            ];
            expect(R.pickNextBooking(sunday, hosp, today)).toEqual({
                date: '2026-12-15', time_label: '09:30', location_label: 'RSIA Melinda', is_walk_in: false
            });
        });
        test('same day Klinik Privat first, walk-in label', () => {
            const sunday = [{ date: '2026-12-15', status: 'confirmed', is_walk_in: true, session_label: 'x' }];
            const hosp = [{ date: '2026-12-15', status: 'scheduled', hospital_location: 'rsud_gambiran', appointment_time: null }];
            expect(R.pickNextBooking(sunday, hosp, today)).toEqual({
                date: '2026-12-15', time_label: 'Walk-in', location_label: 'Klinik Privat', is_walk_in: true
            });
        });
        test('today counts; none -> null; unknown location passes raw', () => {
            expect(R.pickNextBooking([], [], today)).toBeNull();
            const r = R.pickNextBooking([], [{ date: today, status: 'x', hospital_location: 'rs_lain' }], today);
            expect(r).toMatchObject({ date: today, location_label: 'rs_lain', time_label: null, is_walk_in: false });
        });
    });
});
