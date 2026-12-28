const { pickVisitTime, visitTimeOf, resumeTitle, resumeTitleOf } = require('../../services/sunday-clinic/visitTime');

const clinic = extra => pickVisitTime({ location: 'klinik_private', created: '2026-12-27T17:30:54', appointmentDate: '2026-12-27', savedOn: '2026-12-29', ...extra });
const hospital = extra => pickVisitTime({ location: 'rsia_melinda', ...extra });
const text = ({ date, time }) => `${date} ${time}`.trim();

describe('visit time in the clinic', () => {
    test('the examination time on the day of the visit, however late the resume is saved', () => {
        expect(text(clinic({ times: { anamnesa: '2026-12-27T17:37', diagnosis: '2026-12-29T02:38' } }))).toBe('2026-12-27 17:37');
        expect(text(clinic({ times: { diagnosis: '2026-12-29T02:38' } }))).toBe('2026-12-27 17:30');
        expect(text(clinic({}))).toBe('2026-12-27 17:30');
    });
    test('opened days before the appointment', () => {
        const early = { created: '2026-08-06T18:15:42', appointmentDate: '2026-08-09', savedOn: '2026-08-09' };
        expect(text(clinic({ ...early, times: { anamnesa: '2026-08-06T18:16', usg: '2026-08-09T13:18' } }))).toBe('2026-08-09 13:18');
        expect(text(clinic(early))).toBe('2026-08-09');
        expect(text(clinic({ ...early, savedOn: '2026-08-06' }))).toBe('2026-08-06 18:15');
        expect(text(clinic({ ...early, times: { usg: '2026-08-06T18:20' } }))).toBe('2026-08-06 18:20');
    });
    test('without an appointment: the examination within a week, not a late write-up', () => {
        const open = { appointmentDate: null, created: '2026-08-06T18:21:08' };
        expect(text(clinic({ ...open, times: { usg: '2026-08-09T11:23' } }))).toBe('2026-08-09 11:23');
        expect(text(clinic({ ...open, times: { usg: '2026-09-20T11:23' } }))).toBe('2026-08-06 18:21');
    });
    test('a time in the night is a time of writing: date only', () => {
        expect(text(clinic({ created: '2026-12-10T03:00:02', appointmentDate: '2026-12-10', times: { planning: '2026-12-10T03:09' } }))).toBe('2026-12-10');
    });
    test('ignores broken times', () => {
        expect(text(clinic({ times: { anamnesa: 'null', usg: '2026-12-27T99:10', planning: null } }))).toBe('2026-12-27 17:30');
    });
});

describe('visit time in the hospitals', () => {
    test('an imported visit time is exact', () => {
        expect(text(hospital({ created: '2025-12-08T19:54:00', times: { anamnesa: '2026-01-03T11:52' } }))).toBe('2025-12-08 19:54');
        expect(text(hospital({ created: '2025-12-08T12:00:00' }))).toBe('2025-12-08');
        expect(text(hospital({ created: '2025-12-30T00:00:00', times: { anamnesa: '2025-12-30T21:41' } }))).toBe('2025-12-30 21:41');
        expect(text(hospital({ created: '2025-12-30T00:00:00' }))).toBe('2025-12-30');
    });
    test('typed in later: the time entered by hand, else the date only', () => {
        expect(text(hospital({ created: '2026-01-05T09:52:02', times: { anamnesa: '2026-01-03T10:04' } }))).toBe('2026-01-03 10:04');
        expect(text(hospital({ created: '2025-12-03T02:17:17', times: { anamnesa: '2026-01-03T11:55' } }))).toBe('2025-12-03');
    });
    test('the UTC stamp of a Medify import is not a visit time', () => {
        expect(text(hospital({ source: 'medify_rsia_melinda', created: '2026-01-06T23:36:17', times: { anamnesa: '2026-01-06T16:36' } }))).toBe('2026-01-06');
        expect(text(hospital({ source: 'medify_rsia_melinda', created: '2026-01-07T01:10:00', times: { anamnesa: '2026-01-06T18:10' } }))).toBe('2026-01-07 01:10');
        expect(text(hospital({ source: 'medify_rsia_melinda', created: '2026-01-06T23:38:04', times: { anamnesa: '2026-01-05T20:38' } }))).toBe('2026-01-05 20:38');
    });
});

describe('resume title', () => {
    test('date and time of the visit', () => {
        expect(resumeTitle('A - B', { date: '2026-12-27', time: '17:37' })).toBe('Resume Medis - A - B - 27/12/2026 17.37');
        expect(resumeTitle('', { date: '2026-12-27', time: '' })).toBe('Resume Medis - Pasien - 27/12/2026');
    });
    test('reads the visit; an unknown visit gets the day of saving', async () => {
        const query = jest.fn(async sql => (/sunday_clinic_records/.test(sql)
            ? [[{ visit_location: 'klinik_private', import_source: null, created: '2026-12-27T17:30:54', appointment_date: '2026-12-27', saved_on: '2026-12-27' }]]
            : [[{ record_type: 'usg', record_datetime: '2026-12-27T17:41' }]]));
        expect(await resumeTitleOf({ query }, 'DRD1', 'A')).toBe('Resume Medis - A - 27/12/2026 17.41');
        expect(await visitTimeOf({ query: async () => [[]] }, 'DRD2')).toBeNull();
        expect(await resumeTitleOf({ query: async () => [[]] }, 'DRD2', 'A')).toMatch(/^Resume Medis - A - \d\d\/\d\d\/\d{4}$/);
        expect(await resumeTitleOf({ query: () => { throw new Error('unused'); } }, null, 'A')).toMatch(/\d{4}$/);
    });
});
