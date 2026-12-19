'use strict';

// Trimester 1: GS and CRL are sizes in cm; the gestational age is computed from them
// (CRL wins over GS). HPL stays manual.

const fs = require('fs');
const path = require('path');

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));

const { generateMedicalResume } = require('../../routes/medical-records');

const read = (file) => fs.readFileSync(path.join(__dirname, '../../../public/scripts/sunday-clinic', file), 'utf8');
const usgForm = new Function('linkAttributes', 'imageAttributes',
    read('components/obstetri/usg-obstetri.js').replace(/^import .*$/gm, '').replace('export default', 'return'))();
const age = usgForm.firstTrimesterAge;
const resumeOf = (t1) => generateMedicalResume({}, { usg: { current_trimester: 'first', trimester_1: t1 } });

describe('firstTrimesterAge', () => {
    test('CRL 1.0 cm is 7 weeks 0 days (Hadlock 1992)', () => {
        expect(age('', '1.0')).toEqual({ days: 49, source: 'crl', text: '7 minggu 0 hari' });
    });

    test('CRL follows the published curve', () => {
        expect(age('', '2.0').days).toBe(60); // 8.6 weeks
        expect(age('', '5.0').days).toBe(82); // 11.7 weeks
        expect(age('', '8.4').days).toBe(100); // 14.3 weeks
    });

    test('GS alone: mean sac diameter in mm + 30 days', () => {
        expect(age('1.0', '')).toEqual({ days: 40, source: 'gs', text: '5 minggu 5 hari' });
        expect(age('2.5', null).days).toBe(55);
    });

    test('CRL wins over GS', () => {
        expect(age('1.0', '1.0').source).toBe('crl');
        expect(age('1.0', '9')).toEqual({ outOfRange: true, source: 'crl' });
    });

    test('sizes outside the formula range give no age', () => {
        expect(age('', '9')).toEqual({ outOfRange: true, source: 'crl' });
        expect(age('', '0.1')).toEqual({ outOfRange: true, source: 'crl' });
        expect(age('4', '')).toEqual({ outOfRange: true, source: 'gs' });
    });

    test('nothing usable gives null; a comma decimal is read', () => {
        expect(age('', '')).toBeNull();
        expect(age(undefined, 'abc')).toBeNull();
        expect(age('', '1,0').days).toBe(49);
    });
});

describe('Trimester 1 form', () => {
    const html = usgForm.renderTrimester1({ trimester_1: { gs_cm: '1.2', crl: '1.0', ga_days: '49', ga_source: 'crl', ga_weeks: '7.0' } });

    test('GS and CRL are sizes in cm, the age is read-only', () => {
        expect(html).toMatch(/name="t1_gs_cm" value="1\.2"[^>]*>\s*<div class="input-group-append"><span class="input-group-text">cm</);
        expect(html).toMatch(/name="t1_crl" value="1\.0"/);
        expect(html).toMatch(/name="t1_ga_text" value="7 minggu 0 hari \(dari CRL\)" readonly/);
        expect(html).toMatch(/type="hidden"[^>]*name="t1_ga_days" value="49"/);
        expect(html).not.toMatch(/type="number"[^>]*name="t1_gs"/);
        expect(html).not.toMatch(/type="number"[^>]*name="t1_ga_weeks"/);
    });

    test('twins have the same fields per embryo', () => {
        for (const key of ['a', 'b']) {
            for (const field of ['gs_cm', 'crl', 'ga_text', 'ga_days', 'ga_source', 'ga_weeks']) expect(html).toContain(`name="t1_${key}_${field}"`);
        }
    });

    test('an old record keeps its GS in weeks and its typed age', () => {
        const old = usgForm.renderTrimester1({ trimester_1: { gs: '6.5', ga_weeks: '7' } });
        expect(old).toMatch(/type="hidden"[^>]*name="t1_gs" value="6\.5"/);
        expect(old).toContain('Data lama: 6.5 minggu');
        expect(old).toMatch(/name="t1_ga_text" value="7 minggu"/);
        expect(old).toMatch(/name="t1_ga_weeks" value="7"/);
    });

    test('collects sizes, the computed age and the old GS', () => {
        const values = { t1_gs: '6.5', t1_gs_cm: '1.2', t1_crl: '1.0', t1_ga_days: '49', t1_ga_source: 'crl', t1_ga_weeks: '7.0',
            t1_a_gs_cm: '1.1', t1_a_ga_days: '41', t1_a_ga_source: 'gs' };
        global.document = {
            getElementById: () => null,
            querySelector: (selector) => {
                if (selector.includes('t1_embryo_count')) return { value: 'multiple' };
                const name = /name="([^"]+)"/.exec(selector)?.[1];
                return name in values ? { value: values[name] } : null;
            }
        };
        try {
            const data = usgForm.collectTrimester1Data();
            expect(data).toMatchObject({ gs: '6.5', gs_cm: '1.2', crl: '1.0', ga_days: '49', ga_source: 'crl', ga_weeks: '7.0' });
            expect(data.embryos.a).toMatchObject({ gs_cm: '1.1', ga_days: '41', ga_source: 'gs' });
        } finally {
            delete global.document;
        }
    });
});

describe('Resume medis, trimester 1', () => {
    test('prints the GS size and the age with its source', () => {
        const resume = resumeOf({ embryo_count: 'single', gs_cm: '1.2', crl: '1.0', ga_days: '49', ga_source: 'crl', ga_weeks: '7.0' });
        expect(resume).toContain('Kantung Kehamilan (GS): 1.2 cm\n');
        expect(resume).toContain('Crown Rump Length (CRL): 1.0 cm');
        expect(resume).toContain('Usia Kehamilan (dari CRL): 7 minggu 0 hari\n');
        expect(resume).not.toContain('by CRL');
    });

    test('age from GS', () => {
        expect(resumeOf({ gs_cm: '1.0', ga_days: '40', ga_source: 'gs' })).toContain('Usia Kehamilan (dari GS): 5 minggu 5 hari\n');
    });

    test('an old record prints as before', () => {
        const resume = resumeOf({ gs: '6.5', crl: '0.8', ga_weeks: '7' });
        expect(resume).toContain('Kantung Kehamilan (GS): 6.5 minggu\n');
        expect(resume).toContain('Usia Kehamilan (by CRL): 7 minggu\n');
    });

    test('twins: per embryo, and the hidden single fields are not printed', () => {
        const resume = resumeOf({ embryo_count: 'multiple', gs_cm: '9.9', ga_days: '70', ga_source: 'crl',
            embryos: { a: { gs_cm: '1.2', crl: '1.0', ga_days: '49', ga_source: 'crl', ga_weeks: '7.0' }, b: { gs_cm: '1.0', ga_days: '40', ga_source: 'gs' } } });
        expect(resume).toContain('Embrio A:\n- Kantung Kehamilan (GS): 1.2 cm\n- Crown Rump Length (CRL): 1.0 cm\n- Usia Kehamilan (dari CRL): 7 minggu 0 hari\n');
        expect(resume).toContain('Embrio B:\n- Kantung Kehamilan (GS): 1.0 cm\n- Usia Kehamilan (dari GS): 5 minggu 5 hari\n');
        expect(resume).not.toContain('9.9');
        expect(resume).not.toContain('10 minggu 0 hari');
    });
});
