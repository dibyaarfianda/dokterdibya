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
        ['no anomaly', { no_anomaly: true }, 'Kesimpulan: Tidak tampak kelainan kongenital mayor'],
        ['suspected', { suspect: true, suspect_notes: 'cek ulang' }, 'Catatan: cek ulang']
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

describe('cycle regularity in the resume', () => {
    test.each([
        ['Ya', 'Teratur'], ['ya', 'Teratur'], ['Tidak', 'Tidak Teratur'], ['tidak', 'Tidak Teratur']
    ])('%s -> %s', (value, label) => {
        const resume = generateMedicalResume({}, { anamnesa: { hpht: '2026-07-09', siklus_teratur: value } });
        expect(resume).toContain(`- Keteraturan Siklus: ${label}\n`);
    });
});
