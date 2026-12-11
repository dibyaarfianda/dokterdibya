'use strict';

const { run, parseArguments } = require('../../scripts/recompute-pregnancy-usg-dating');

function makeDb() {
    const usg = {
        DRD1: { current_trimester: 'first', trimester_1: { edd: '2027-05-08' } }, // P1: HPL moves +7 days
        DRD2: { current_trimester: 'second', trimester_2: { edd: '2027-03-01' } } // P2: already this HPL
    };
    return {
        query: jest.fn(async (sql, params) => {
            if (sql.includes('FROM pregnancies')) {
                return [[
                    { id: 1, patient_id: 'P1', hpht: '2026-07-25', hpl: '2027-05-01' },
                    { id: 2, patient_id: 'P2', hpht: '2026-05-25', hpl: '2027-03-01' },
                    { id: 3, patient_id: 'P3', hpht: '2026-06-01', hpl: '2027-03-08' }
                ]];
            }
            if (sql.includes('FROM sunday_clinic_records')) {
                const mr = { P1: 'DRD1', P2: 'DRD2', P3: 'DRD3' }[params[0]];
                return [[{ mr_id: mr, visit_location: 'klinik_private', visit_date: '2026-11-01' }]];
            }
            const [, mrIds] = params;
            return [mrIds.filter(m => usg[m]).map(m => ({ mr_id: m, version: 1, id: 1, record_data: JSON.stringify(usg[m]) }))];
        })
    };
}

describe('recompute-pregnancy-usg-dating', () => {
    test('dry run lists only pregnancies whose HPL changes and writes nothing', async () => {
        const episodes = { refreshUsgDating: jest.fn() };
        const summary = await run({ db: makeDb(), episodes });
        expect(summary).toMatchObject({ mode: 'dry-run', ongoing: 3, no_usg: 1, unchanged: 1, changed: 1, failed: 0 });
        expect(summary.changes).toEqual([{
            pregnancy_id: 1, patient_id: 'P1', old_hpl: '2027-05-01', new_hpl: '2027-05-08', shift_days: 7,
            source: 'trimester_1', trimester: 'first', mr_id: 'DRD1'
        }]);
        expect(episodes.refreshUsgDating).not.toHaveBeenCalled();
    });

    test('--apply re-dates through the episode service with a system actor', async () => {
        const episodes = { refreshUsgDating: jest.fn(async () => ({})) };
        await run({ db: makeDb(), apply: true, episodes });
        expect(episodes.refreshUsgDating).toHaveBeenCalledTimes(1);
        expect(episodes.refreshUsgDating).toHaveBeenCalledWith('P1', { id: 'system:usg-dating' });
    });

    test('rejects unknown arguments', () => {
        expect(() => parseArguments(['--force'])).toThrow('Argumen tidak dikenal');
        expect(parseArguments(['--apply'])).toEqual({ apply: true });
    });
});
