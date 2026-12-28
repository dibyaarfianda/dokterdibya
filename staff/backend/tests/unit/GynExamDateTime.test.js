const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '../../../public/scripts/sunday-clinic/components/shared/pemeriksaan-ginekologi.js');
const source = fs.readFileSync(file, 'utf8');
const start = source.indexOf('const DATE_TIME'), end = source.indexOf('export default {');
const examDateTime = new Function(`${source.slice(start, end).replace('export function', 'function')}; return examDateTime;`)();
const at = text => new Date(text); // local time, like the form

describe('examination time in the gynecology form', () => {
    const visit = { created_at: at('2026-12-27T17:30:54').toISOString(), anamnesa: { record_datetime: '2026-12-27T17:36' } };
    test('a saved time always wins', () => {
        expect(examDateTime({ ...visit, pemeriksaan_ginekologi: { record_datetime: '2026-12-27T17:37', saved_at: at('2026-12-29T02:36').toISOString() } }, at('2026-12-29T03:00')))
            .toBe('2026-12-27T17:37');
    });
    test('on the visit day: now, or the time it was saved', () => {
        expect(examDateTime(visit, at('2026-12-27T17:50'))).toBe('2026-12-27T17:50');
        expect(examDateTime({ ...visit, pemeriksaan_ginekologi: { saved_at: at('2026-12-27T17:45').toISOString() } }, at('2026-12-29T03:00'))).toBe('2026-12-27T17:45');
    });
    test('written up on a later day: the time of the visit', () => {
        expect(examDateTime(visit, at('2026-12-29T02:33'))).toBe('2026-12-27T17:36');
        expect(examDateTime({ created_at: visit.created_at }, at('2026-12-29T02:33'))).toBe('2026-12-27T17:30');
        expect(examDateTime({ ...visit, pemeriksaan_ginekologi: { saved_at: at('2026-12-29T02:36').toISOString() } }, at('2026-12-30T09:00'))).toBe('2026-12-27T17:36');
    });
    test('without any visit time: now', () => {
        expect(examDateTime(undefined, at('2026-12-29T02:33'))).toBe('2026-12-29T02:33');
        expect(examDateTime({ created_at: 'x', anamnesa: { record_datetime: '' } }, at('2026-12-29T02:33'))).toBe('2026-12-29T02:33');
    });
    test('the form saves the time with the examination', () => {
        expect(source).toContain('id="gyn-exam-datetime"');
        expect(source).toMatch(/record_datetime: recordDatetime,\s+record_date: recordDatetime\.slice\(0, 10\)/);
    });
});
