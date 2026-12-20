'use strict';

const R = require('../../services/PatientBirthDetailsRules');

const TODAY = '2026-12-20';
const base = (o = {}) => ({
    id: 1, status: 'ended', outcome: 'unknown', ended_on: null, hpht: null, hpl: '2026-03-01',
    delivery_place: null, delivery_method: null, delivery_indication: null,
    patient_birth_report_at: null, term: null, ga_weeks_at_end: null, ...o
});

describe('isEligible', () => {
    test('unknown outcome without ended_on within window', () => {
        expect(R.isEligible(base(), TODAY)).toBe(true);
    });
    test('false when already reported', () => {
        expect(R.isEligible(base({ patient_birth_report_at: '2026-12-01 10:00:00' }), TODAY)).toBe(false);
    });
    test('window edge of two years', () => {
        expect(R.isEligible(base({ hpl: '2024-12-19' }), TODAY)).toBe(false);
        expect(R.isEligible(base({ hpl: '2024-12-20' }), TODAY)).toBe(true);
    });
    test('false when ongoing', () => {
        expect(R.isEligible(base({ status: 'ongoing' }), TODAY)).toBe(false);
    });
    test('false for a complete live birth, true when place missing', () => {
        const full = base({ outcome: 'lahir_hidup', delivery_place: 'RS', delivery_method: 'Vakum' });
        expect(R.isEligible(full, TODAY)).toBe(false);
        expect(R.isEligible({ ...full, delivery_place: null }, TODAY)).toBe(true);
    });
    test('false when every date is null', () => {
        expect(R.isEligible(base({ hpl: null }), TODAY)).toBe(false);
    });
});

describe('pickEligible / labelOf / referenceDate', () => {
    test('newest reference wins', () => {
        const rows = [base({ id: 1, hpl: '2025-06-01' }), base({ id: 2, hpl: '2026-05-01' })];
        expect(R.pickEligible(rows, TODAY).id).toBe(2);
        expect(R.pickEligible([], TODAY)).toBeNull();
    });
    test('label', () => {
        expect(R.labelOf({ hpl: '2026-03-10' })).toBe('Kehamilan dengan perkiraan lahir Maret 2026');
    });
    test('reference order', () => {
        expect(R.referenceDate({ ended_on: '2026-01-02', hpl: '2026-03-01' })).toBe('2026-01-02');
        expect(R.referenceDate({ hpht: '2025-06-01' })).toBe('2026-03-08');
    });
});

describe('normalizeBirthDetails', () => {
    const ctx = { today: TODAY, patientId: 'P1' };

    test('known outcome: only the empty place', () => {
        const row = base({ outcome: 'lahir_hidup', delivery_method: 'SC (Caesar)', ended_on: '2026-03-01' });
        const { cols } = R.normalizeBirthDetails({ place: 'RSIA Melinda' }, row, ctx);
        expect(cols.delivery_place).toBe('RSIA Melinda');
        expect(cols).not.toHaveProperty('delivery_method');
        expect(cols).not.toHaveProperty('patient_birth_report_at');
        expect(cols.review_reason).toBe('Dilengkapi pasien');
        expect(cols.needs_review).toBe(1);
        expect(typeof cols.patient_birth_report).toBe('string');
    });

    test('unknown outcome: birth', () => {
        const row = base({ hpht: '2025-06-01', hpl: null });
        const { cols } = R.normalizeBirthDetails(
            { answer: 'lahir', ended_on: '2026-03-05', place: 'RS X', delivery: 'normal' }, row, ctx);
        expect(cols.outcome).toBe('lahir_hidup');
        expect(cols.delivery_method).toBe('Spt B (Spontan)');
        expect(cols.ended_on).toBe('2026-03-05');
        expect(cols.term).toBe('aterm');
        expect(cols).not.toHaveProperty('delivery_indication');
    });

    test('indication rule', () => {
        const row = base({ hpht: '2025-06-01', hpl: null });
        const b = { answer: 'lahir', ended_on: '2026-03-05', place: 'RS X', delivery: 'sc' };
        expect(R.normalizeBirthDetails(b, row, ctx).cols.delivery_indication)
            .toBe('Menurut pasien, indikasi belum diisi');
        expect(R.normalizeBirthDetails(b, { ...row, delivery_indication: 'KPD' }, ctx).cols)
            .not.toHaveProperty('delivery_indication');
    });

    test('mismatch keeps outcome out', () => {
        const row = base({ hpht: '2025-06-01', ended_on: '2026-02-22' });
        const { cols } = R.normalizeBirthDetails({ answer: 'keguguran' }, row, ctx);
        expect(cols).not.toHaveProperty('outcome');
        expect(cols).not.toHaveProperty('term');
        expect(cols.review_reason).toBe('Jawaban pasien tidak cocok dengan tanggal');
    });

    test('keguguran without computable GA never writes outcome', () => {
        const mism = 'Jawaban pasien tidak cocok dengan tanggal';
        const before = base({ hpht: '2025-06-01', ended_on: '2025-05-01' });
        const noHpht = base({ hpl: null, hpht: null, ended_on: '2026-02-22' });
        for (const row of [before, noHpht]) {
            const { cols, report } = R.normalizeBirthDetails({ answer: 'keguguran' }, row, ctx);
            expect(cols).not.toHaveProperty('outcome');
            expect(report.filled).not.toContain('outcome');
            expect(cols.review_reason).toBe(mism);
        }
    });

    test('report.answer is null for a known outcome', () => {
        const row = base({ outcome: 'lahir_hidup', ended_on: '2026-03-01', delivery_method: 'Vakum' });
        const { report } = R.normalizeBirthDetails({ answer: '<script>x', place: 'RS' }, row, ctx);
        expect(report.answer).toBeNull();
    });

    test('ektopik and keguguran with a patient date', () => {
        const row = base({ hpht: '2025-06-01', hpl: null });
        const e = R.normalizeBirthDetails({ answer: 'ektopik', ended_on: '2025-07-20' }, row, ctx);
        expect(e.cols.outcome).toBe('ektopik');
        expect(e.cols.ended_on).toBe('2025-07-20');
        expect(e.cols).not.toHaveProperty('delivery_method');
        const k = R.normalizeBirthDetails({ answer: 'keguguran', ended_on: '2025-08-10', place: 'RS Y' }, row, ctx);
        expect(k.cols.outcome).toBe('abortus');
        expect(k.cols.delivery_place).toBe('RS Y');
        expect(k.report.answer).toBe('keguguran');
    });

    test('validation errors', () => {
        const row = base({ hpht: '2025-06-01', hpl: null });
        const ok = { answer: 'lahir', ended_on: '2026-03-05', place: 'RS', delivery: 'normal' };
        const err = (b, r = row) => { try { R.normalizeBirthDetails(b, r, ctx); } catch (e) { return e; } return null; };
        expect(err({ ...ok, ended_on: '2027-01-01' })).toMatchObject({ status: 400, message: 'Tanggal tidak boleh di masa depan.' });
        expect(err({ ...ok, place: '' })).toMatchObject({ status: 400, message: 'Tempat bersalin wajib diisi.' });
        expect(err({ ...ok, delivery: 'x' })).toMatchObject({ status: 400, message: 'Cara persalinan tidak valid.' });
        expect(err({ ...ok, answer: 'zzz' })).toMatchObject({ status: 400, message: 'Jawaban tidak valid.' });
    });
});

describe('merge artefacts and the same pregnancy as an ongoing row', () => {
    test('rows marked by a patient merge are never asked about', () => {
        const merged = base({ review_reason: 'Digabung dari pasien lain' });
        const dup = base({ review_reason: 'Dilengkapi pasien; Kemungkinan duplikat setelah gabung pasien' });
        expect(R.isEligible(merged, TODAY)).toBe(false);
        expect(R.isEligible(dup, TODAY)).toBe(false);
        expect(R.pickEligible([merged, dup], TODAY)).toBeNull();
        expect(R.isEligible(base({ review_reason: 'Dilaporkan pasien' }), TODAY)).toBe(true);
    });
    test('merge reason strings match PatientMergeService', () => {
        const src = require('fs').readFileSync(require.resolve('../../services/PatientMergeService'), 'utf8');
        expect(src).toContain("'Digabung dari pasien lain'");
        expect(src).toContain("'Kemungkinan duplikat setelah gabung pasien'");
    });
    test('unknown outcome within 14 days of an ongoing HPHT is the same pregnancy', () => {
        const ended = base({ id: 1, hpht: '2026-05-01', hpl: null });
        const near = { id: 2, status: 'ongoing', hpht: '2026-05-14', hpl: null };
        const far = { id: 3, status: 'ongoing', hpht: '2026-05-16', hpl: null };
        expect(R.isEligible(ended, TODAY, [ended, near])).toBe(false);
        expect(R.pickEligible([ended, near], TODAY)).toBeNull();
        expect(R.isEligible(ended, TODAY, [ended, far])).toBe(true);
        expect(R.pickEligible([ended, far], TODAY).id).toBe(1);
        // HPL-only ongoing row: HPHT = HPL - 280.
        const viaHpl = { id: 4, status: 'ongoing', hpht: null, hpl: '2027-02-05' };
        expect(R.pickEligible([ended, viaHpl], TODAY)).toBeNull();
    });
    test('a known birth missing its place is still asked even near an ongoing HPHT', () => {
        const birth = base({ id: 1, outcome: 'lahir_hidup', hpht: '2026-05-01', ended_on: '2026-06-01', delivery_method: 'Vakum' });
        const near = { id: 2, status: 'ongoing', hpht: '2026-05-05' };
        expect(R.pickEligible([birth, near], TODAY).id).toBe(1);
    });
});

describe('review_reason keeps the earlier reason', () => {
    const ctx = { today: TODAY, patientId: 'P1' };
    const row = o => base({ outcome: 'lahir_hidup', delivery_method: 'SC (Caesar)', ended_on: '2026-03-01', ...o });
    test('appends to an earlier reason', () => {
        const { cols } = R.normalizeBirthDetails({ place: 'RS' }, row({ review_reason: 'Dilaporkan pasien' }), ctx);
        expect(cols.review_reason).toBe('Dilaporkan pasien; Dilengkapi pasien');
    });
    test('no earlier reason = the new one only; never twice', () => {
        expect(R.normalizeBirthDetails({ place: 'RS' }, row({ review_reason: null }), ctx).cols.review_reason)
            .toBe('Dilengkapi pasien');
        expect(R.normalizeBirthDetails({ place: 'RS' }, row({ review_reason: 'Dilengkapi pasien' }), ctx).cols.review_reason)
            .toBe('Dilengkapi pasien');
    });
});

describe('report.ended_on', () => {
    const ctx = { today: TODAY, patientId: 'P1' };
    test('only a date the patient supplied is kept in the report', () => {
        const known = base({ outcome: 'lahir_hidup', delivery_method: 'SC (Caesar)', ended_on: '2026-03-01' });
        expect(R.normalizeBirthDetails({ place: 'RS' }, known, ctx).report.ended_on).toBeNull();
        const unknownWithDate = base({ ended_on: '2026-03-01', hpht: '2025-06-01', hpl: null });
        expect(R.normalizeBirthDetails({ answer: 'lahir', place: 'RS', delivery: 'sc' }, unknownWithDate, ctx).report.ended_on)
            .toBeNull();
        const unknownNoDate = base({ hpht: '2025-06-01', hpl: null });
        const { report } = R.normalizeBirthDetails({ answer: 'lahir', ended_on: '2026-03-01', place: 'RS', delivery: 'sc' }, unknownNoDate, ctx);
        expect(report.ended_on).toBe('2026-03-01');
        expect(report.filled).toContain('ended_on');
    });
});

describe('review_reason never exceeds VARCHAR(255)', () => {
    const ctx = { today: TODAY, patientId: 'P1' };
    test('a 250-char earlier reason is shortened, the new reason kept whole', () => {
        const old = 'x'.repeat(250);
        const mism = 'Jawaban pasien tidak cocok dengan tanggal';
        const out = R.appendReason(old, mism);
        expect(out.length).toBeLessThanOrEqual(255);
        expect(out.endsWith('...; ' + mism)).toBe(true);
        expect(out.startsWith('xxxx')).toBe(true);
        const row = base({ hpht: '2025-06-01', hpl: null, ended_on: '2025-08-01', review_reason: old });
        const { cols } = R.normalizeBirthDetails({ answer: 'lahir', place: 'RS', delivery: 'sc' }, row, ctx);
        expect(cols.review_reason).toBe(out);
        expect(cols.review_reason.length).toBeLessThanOrEqual(255);
    });
    test('a short combination is unchanged', () => {
        expect(R.appendReason('Dilaporkan pasien', 'Dilengkapi pasien')).toBe('Dilaporkan pasien; Dilengkapi pasien');
    });
});
