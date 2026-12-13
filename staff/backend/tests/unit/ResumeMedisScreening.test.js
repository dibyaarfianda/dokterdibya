'use strict';

const fs = require('fs');
const path = require('path');

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));

const { generateMedicalResume } = require('../../routes/medical-records');

const componentSource = fs.readFileSync(
    path.join(__dirname, '../../../public/scripts/sunday-clinic/components/shared/resume-medis.js'),
    'utf8'
);
const component = new Function(componentSource.replace('export default', 'return'))();

const screening = (extra = {}) => ({
    current_trimester: 'screening',
    screening: { date: '2026-12-12', hemisphere: true, stomach: true, cord: true, ...extra }
});
const build = (usg) => generateMedicalResume({}, {
    usg,
    diagnosis: { diagnosis_utama: 'Primigravida 22+2 T/H' },
    planning: { rencana: 'Kontrol saat usia kehamilan 28-31w' }
});
const count = (text, part) => text.split(part).length - 1;

describe('resume medis with a congenital screening on the staff screen', () => {
    test.each([
        ['without a conclusion', {}, null],
        ['no anomaly', { no_anomaly: true }, 'Kesimpulan: Tidak ditemukan kelainan'],
        ['suspected', { suspect: true, suspect_notes: 'cek ulang' }, 'Kesimpulan: Kecurigaan: cek ulang']
    ])('%s: shows every line of the resume once', (_name, extra, conclusion) => {
        const resume = build(screening(extra));
        const html = component.formatResumeWithColumns(resume);

        for (const line of resume.split('\n').map((item) => item.trim()).filter((item) => item && !/^[═─]+$/.test(item))) {
            expect(count(html, component.escapeHtml(line))).toBe(count(resume, line));
        }
        expect(html).toContain('VII. DIAGNOSIS');
        expect(html).toContain('Kontrol saat usia kehamilan 28-31w');
        if (conclusion) expect(html).toContain(conclusion);
        expect(html.indexOf('Insersi tali pusat baik')).toBeLessThan(html.indexOf('VII. DIAGNOSIS'));
        expect(html).toContain('column-count: 2');
        expect(count(html, '<div')).toBe(count(html, '</div>'));
    });
});

describe('heart items of the screening', () => {
    test.each(['apex', 'septum_interv'])('%s ("Apex" on the form, new and old) prints the apex, never the septum', (field) => {
        const resume = build(screening({ [field]: true }));
        expect(resume).toContain('• Apex jantung ke arah kiri (~45°)\n');
        expect(resume).not.toContain('Septum');
    });
});

describe('cycle regularity in the resume', () => {
    test.each([
        ['Ya', 'Teratur'], ['ya', 'Teratur'], ['Tidak', 'Tidak Teratur'], ['tidak', 'Tidak Teratur']
    ])('%s -> %s', (value, label) => {
        const resume = generateMedicalResume({}, { anamnesa: { hpht: '2026-07-09', siklus_teratur: value } });
        expect(resume).toContain(`- Keteraturan Siklus: ${label}\n`);
    });
});

describe('fetal measurements of trimester 2 in a screening resume', () => {
    const trimester2 = { date: '2026-12-12', fetus_count: 'single', gender: 'female', bpd: '22', ac: '21', fl: '23', heart_rate: '150', efw: '490' };
    const withTrimester2 = (changes = {}) => build({ ...screening(), trimester_2: { ...trimester2, ...changes } });

    test('a record saved before v572 prints them above the checklist, sizes in weeks as on the form', () => {
        const resume = withTrimester2();
        expect(resume).toContain('Biometri Janin:\n'
            + '- BPD (Diameter Parietal): 22 minggu\n'
            + '- AC (Lingkar Perut): 21 minggu\n'
            + '- FL (Panjang Femur): 23 minggu\n');
        expect(resume).toContain('Detak Jantung Janin (DJJ): 150 x/menit\n');
        expect(resume).toContain('Taksiran Berat Janin (EFW): 490 gram\n');
        expect(count(resume, 'Jenis Kelamin: Perempuan')).toBe(1);
        expect(resume.indexOf('Biometri Janin:')).toBeLessThan(resume.indexOf('Insersi tali pusat baik'));
        expect(resume.indexOf('Insersi tali pusat baik')).toBeLessThan(resume.indexOf('VII. DIAGNOSIS'));

        const html = component.formatResumeWithColumns(resume);
        for (const part of ['(Diameter Parietal): 22 minggu', '490 gram', 'VII. DIAGNOSIS']) expect(html).toContain(part);
    });

    test('accepts an empty trimester 2 date, skips measurements of another date', () => {
        expect(withTrimester2({ date: '' })).toContain('(Diameter Parietal): 22 minggu');
        expect(withTrimester2({ date: '2026-11-01' })).not.toContain('Biometri Janin');
        expect(withTrimester2({ fetus_count: 'multiple' })).not.toContain('Biometri Janin');
    });

    test('prints no empty measurement when trimester 2 has no measurements', () => {
        const empty = { bpd: '', ac: '', fl: '', heart_rate: '', efw: '' };
        expect(withTrimester2(empty)).not.toMatch(/Biometri|Detak|Taksiran/);
    });

    test('an ordinary trimester 2 resume also prints weeks', () => {
        const resume = build({ current_trimester: 'second', trimester_2: trimester2 });
        expect(resume).toContain('(Diameter Parietal): 22 minggu');
        expect(resume).not.toContain('22 cm');
    });
});
