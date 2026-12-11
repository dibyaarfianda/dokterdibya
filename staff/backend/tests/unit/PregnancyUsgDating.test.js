'use strict';

const { pickUsgDating, validDating, usgDatingFor } = require('../../services/PregnancyUsgDating');

const visit = (mr_id, visit_location, visit_date, usg) => ({ mr_id, visit_location, visit_date, usg });

describe('validDating', () => {
    test('HPHT = HPL - 280 days', () => {
        expect(validDating('2027-06-01', '2026-10-01')).toEqual({ hpht: '2026-08-25', hpl: '2027-06-01' });
    });
    test('rejects a non-date, an impossible date and a visit before HPHT or past 45 weeks', () => {
        expect(validDating('', '2026-10-01')).toBeNull();
        expect(validDating('2027-02-30', '2026-10-01')).toBeNull();
        expect(validDating('2027-12-01', '2026-10-01')).toBeNull(); // HPHT 2027-02-24, after the visit
        expect(validDating('2026-01-01', '2026-12-01')).toBeNull(); // visit > 315 days after HPHT
    });
});

describe('pickUsgDating', () => {
    test('newest visit with a trimester 1 HPL wins, from any location, over a newer current-trimester HPL', () => {
        const result = pickUsgDating([
            visit('DRD3', 'klinik_private', '2026-12-10', { current_trimester: 'second', trimester_2: { edd: '2027-05-20' } }),
            visit('DRD2', 'rsia_melinda', '2026-10-15', { current_trimester: 'first', trimester_1: { edd: '2027-05-10' } }),
            visit('DRD1', 'klinik_private', '2026-09-20', { current_trimester: 'first', trimester_1: { edd: '2027-05-01' } })
        ]);
        expect(result).toMatchObject({ source: 'trimester_1', mr_id: 'DRD2', hpl: '2027-05-10', hpht: '2026-08-03' });
    });

    test('without trimester 1, uses the newest klinik_private visit current-trimester tab only', () => {
        const result = pickUsgDating([
            visit('DRD4', 'rsia_melinda', '2026-12-11', { current_trimester: 'third', trimester_3: { edd: '2027-02-01' } }),
            visit('DRD3', 'klinik_private', '2026-12-10', { current_trimester: 'second', trimester_2: { edd: '2027-03-20' }, trimester_3: { edd: '2027-01-01' } })
        ]);
        expect(result).toMatchObject({ source: 'current_trimester', trimester: 'second', mr_id: 'DRD3', hpl: '2027-03-20' });
    });

    test('an empty current tab is skipped (no other tab of that visit), screening has no HPL', () => {
        const result = pickUsgDating([
            visit('DRD5', 'klinik_private', '2026-12-11', { current_trimester: 'screening', screening: { notes: 'x' }, trimester_2: { edd: '2027-03-01' } }),
            visit('DRD4', 'klinik_private', '2026-12-04', { current_trimester: 'third', trimester_3: { edd: '' }, trimester_2: { edd: '2027-03-02' } }),
            visit('DRD3', 'klinik_private', '2026-11-20', { current_trimester: 'second', trimester_2: { edd: '2027-03-05' } })
        ]);
        expect(result).toMatchObject({ mr_id: 'DRD3', hpl: '2027-03-05' });
    });

    test('null when no USG holds a usable HPL', () => {
        expect(pickUsgDating([visit('DRD1', 'klinik_private', '2026-12-01', null)])).toBeNull();
        expect(pickUsgDating([])).toBeNull();
    });
});

describe('usgDatingFor', () => {
    test('scopes visits to the pregnancy and reads the newest USG version per visit', async () => {
        const conn = {
            query: jest.fn(async (sql, params) => {
                if (sql.includes('FROM sunday_clinic_records')) {
                    expect(params).toEqual(['P1', 7, '2026-07-21', '2026-07-21']);
                    return [[{ mr_id: 'DRD9', visit_location: 'klinik_private', visit_date: '2026-10-01' }]];
                }
                return [[
                    { mr_id: 'DRD9', version: 1, id: 1, record_data: JSON.stringify({ trimester_1: { edd: '2027-05-01' } }) },
                    { mr_id: 'DRD9', version: 2, id: 2, record_data: JSON.stringify({ trimester_1: { edd: '2027-05-08' } }) }
                ]];
            })
        };
        const result = await usgDatingFor(conn, 'P1', { id: 7, hpht: '2026-08-04' });
        expect(result).toMatchObject({ hpl: '2027-05-08', mr_id: 'DRD9' });
    });
});
