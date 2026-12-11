const fs = require('fs'); const path = require('path'); const vm = require('vm');
const ref = require('../../services/lab-report/pregnancy-reference');
const { normalizeReport, flag } = require('../../services/lab-report/domain');

const formContext = { atob: value => Buffer.from(value, 'base64').toString('binary') };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../../public/scripts/pages/lab-report-form.js'), 'utf8').replace(/export /g, ''), formContext);

describe('pregnancy lab references (Williams Obstetrics Appendix I)', () => {
    test('trimester boundaries: T1 < 14+0, T2 14+0..27+6, T3 >= 28+0, nothing outside 0..45 weeks', () => {
        expect(ref.trimesterFor(0)).toBe(1);
        expect(ref.trimesterFor(97)).toBe(1);
        expect(ref.trimesterFor(98)).toBe(2);
        expect(ref.trimesterFor(195)).toBe(2);
        expect(ref.trimesterFor(196)).toBe(3);
        expect(ref.trimesterFor(315)).toBe(3);
        expect(ref.trimesterFor(316)).toBeNull();
        expect(ref.trimesterFor(-1)).toBeNull();
    });

    test('values match the Williams table in the editor scale', () => {
        expect(ref.PREGNANCY_REFERENCES.hb.ranges).toEqual(['11.6-13.9', '9.7-14.8', '9.5-15.0']);
        expect(ref.PREGNANCY_REFERENCES.wbc.ranges).toEqual(['5700-13600', '5600-14800', '5900-16900']);
        expect(ref.PREGNANCY_REFERENCES.platelets.ranges).toEqual(['174000-391000', '155000-409000', '146000-429000']);
        expect(ref.PREGNANCY_REFERENCES.creatinine.ranges).toEqual(['0.4-0.7', '0.4-0.8', '0.4-0.9']);
        expect(ref.PREGNANCY_REFERENCES.mchc).toBeUndefined();
        expect(ref.PREGNANCY_REFERENCES.glucose_random).toBeUndefined();
    });

    test('context dates the exam from HPHT, or HPL - 280 days', () => {
        const ctx = ref.pregnancyReferenceContext({ hpht: '2026-07-31' }, '2026-12-06T10:09');
        expect(ctx).toMatchObject({ trimester: 2, ga_weeks: 18, ga_days: 2 });
        expect(ctx.references.hb).toEqual({ unit: 'g/dL', reference: '9.7-14.8' });
        expect(ctx.basis).toMatch(/trimester 2 \(usia kehamilan 18\+2 minggu\).*Williams/);
        expect(ref.pregnancyReferenceContext({ hpl: '2027-01-06' }, '2026-12-06T09:24')).toMatchObject({ trimester: 3, ga_weeks: 35 });
        expect(ref.pregnancyReferenceContext(null, '2026-12-06T09:24')).toBeNull();
        expect(ref.pregnancyReferenceContext({ hpht: '2025-01-01' }, '2026-12-06T09:24')).toBeNull();
    });

    test('fills empty and earlier auto-filled references, keeps staff-typed ones; server and editor agree', () => {
        const ctx = ref.pregnancyReferenceContext({ hpht: '2026-10-09' }, '2026-12-06T09:29');
        const rows = [
            { code: 'hb', reference: '', unit: '', reviewed: true },
            { code: 'wbc', reference: '5600-14800', unit: '/uL', reviewed: true },
            { code: 'platelets', reference: '150000-450000', unit: '', reviewed: true },
            { code: 'mchc', reference: '', unit: '', reviewed: true },
            { code: 'hiv', reference: '', unit: '', reviewed: true }
        ];
        for (const apply of [ref.applyPregnancyReferences, formContext.applyPregnancyReferences]) {
            const { parameters, changed } = apply(rows, ctx);
            expect(changed).toBe(3);
            expect(parameters[0]).toMatchObject({ reference: '11.6-13.9', unit: 'g/dL', reviewed: false });
            expect(parameters[1]).toMatchObject({ reference: '5700-13600', unit: '/uL', reviewed: false });
            expect(parameters[2]).toMatchObject({ reference: '150000-450000', unit: '/uL', reviewed: false });
            expect(parameters[3]).toBe(rows[3]);
            expect(parameters[4]).toBe(rows[4]);
        }
        expect(ref.applyPregnancyReferences(rows, null)).toEqual({ parameters: rows, changed: 0 });
    });

    test('H/L flag works on the filled references and the basis survives normalization', () => {
        expect(flag({ reviewed: true, numeric_value: 8.3, reference: '11.6-13.9' })).toBe('L');
        expect(flag({ reviewed: true, numeric_value: 481000, reference: '174000-391000' })).toBe('H');
        expect(flag({ reviewed: true, numeric_value: 10.5, reference: '9.7-14.8' })).toBe('');
        const data = normalizeReport({ examined_at: '2026-12-06T09:29', parameters: [], reference_basis: 'Wanita hamil trimester 1' });
        expect(data.reference_basis).toBe('Wanita hamil trimester 1');
    });
});
