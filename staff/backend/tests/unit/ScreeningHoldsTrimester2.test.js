'use strict';

// The congenital screening tab holds the trimester 2 measurements above its checklist, and
// everything that reads a USG takes the tab that was saved.

const fs = require('fs');
const path = require('path');

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));

const { generateMedicalResume } = require('../../routes/medical-records');
const { pickUsgDating } = require('../../services/PregnancyUsgDating');
const { pickUsg } = require('../../services/PregnancyTrackerDetailsRules');

const read = (file) => fs.readFileSync(path.join(__dirname, '../../../public/scripts/sunday-clinic', file), 'utf8');
const form = new Function('linkAttributes', 'imageAttributes',
    read('components/obstetri/usg-obstetri.js').replace(/^import .*$/gm, '').replace('export default', 'return'))();
const generateObstetricDiagnosis = new Function(
    `${read('utils/diagnosis-generator.js').replace(/export function/g, 'function')}\nreturn generateObstetricDiagnosis;`
)();
const resumeOf = (usg) => generateMedicalResume({}, { usg });
const count = (text, part) => text.split(part).length - 1;
const names = (html, prefix) => [...new Set([...html.matchAll(/ name="([^"]+)"/g)].map((m) => m[1])
    .filter((n) => n.startsWith(`${prefix}_`)).map((n) => n.slice(prefix.length + 1)))];

const single = {
    date: '2026-12-14', fetus_count: 'single', gender: 'male', fetus_lie: 'longitudinal', presentation: 'breech',
    bpd: '22', ac: '21', fl: '23', heart_rate: '150', placenta: 'anterior', placenta_previa: '', amniotic_fluid: 'adequate', afi: '',
    efw: '490', edd: '2027-04-20', lmp: '2026-07-14', ga_from_edd: '21 minggu 6 hari', notes: 'janin aktif'
};
const twins = {
    ...single, fetus_count: 'multiple', chorionicity: 'dichorion', amnionicity: 'diamnion',
    fetuses: {
        a: { gender: 'male', presentation: 'cephalic', bpd: '22', efw: '490', hemisphere: true, no_anomaly: true },
        b: { gender: 'female', presentation: 'breech', bpd: '21', efw: '470', cavum: true, suspect: true, suspect_notes: 'cek bibir' }
    }
};
// Another, older scan on the trimester 2 tab must never leak into a screening.
const otherTab = { date: '2026-12-14', fetus_count: 'single', bpd: '99', efw: '999', placenta: 'posterior', edd: '2027-01-01' };

describe('the form', () => {
    const html = form.renderScreening({ current_trimester: 'screening', screening: { ...single, hemisphere: true } });

    test('has every trimester 2 field above the checklist', () => {
        expect(names(html, 'scr')).toEqual(expect.arrayContaining(names(form.renderTrimester2({}), 't2')));
        expect(html.lastIndexOf('name="scr_notes"')).toBeLessThan(html.indexOf('name="scr_hemisphere"'));
        expect(html).toMatch(/name="scr_bpd" value="22"/);
        expect(html).toMatch(/id="scr-longitudinal" value="longitudinal" checked/);
        expect(html).not.toMatch(/"t2[_-]|'t2'/);
        expect(count(html, '<div')).toBe(count(html, '</div>'));
    });

    test('asks the sex once per fetus and keeps ids unique', () => {
        const all = form.renderTrimester2({}) + html;
        const ids = [...all.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
        expect(new Set(ids).size).toBe(ids.length);
        expect(count(html, 'name="scr_gender"')).toBe(3);
        expect(count(html, 'name="scr_a_gender"')).toBe(1);
    });

    test('shows the saved measurements of twins', () => {
        const twinHtml = form.renderScreening({ current_trimester: 'screening', screening: twins });
        expect(twinHtml).toMatch(/id="scr-multiple" value="multiple" checked/);
        expect(twinHtml).toMatch(/name="scr_b_bpd" value="21"/);
        expect(twinHtml).toMatch(/name="scr_b_cavum" checked/);
        expect(twinHtml).toMatch(/id="scr-chorionicity-dichorion" value="dichorion" checked/);
    });

    test('a screening saved before this change opens with its trimester 2 measurements', () => {
        const old = { current_trimester: 'screening', screening: { date: '2026-12-14', gender: 'female', hemisphere: true }, trimester_2: { ...single } };
        const oldHtml = form.renderScreening(old);
        expect(oldHtml).toMatch(/name="scr_bpd" value="22"/);
        expect(oldHtml).toMatch(/id="scr-female" value="female" checked/);
        expect(form.renderScreening({ ...old, screening: { ...old.screening, date: '2026-11-01' } })).not.toMatch(/name="scr_bpd" value="22"/);
        expect(form.renderScreening({ ...old, current_trimester: 'second' })).not.toMatch(/name="scr_bpd" value="22"/);
        // Emptied on purpose after the change: stays empty.
        expect(form.renderScreening({ ...old, screening: { ...old.screening, bpd: '' } })).not.toMatch(/name="scr_bpd" value="22"/);
    });

    test('saves the measurements and the checklist together', () => {
        const values = { scr_fetus_count: 'multiple', scr_bpd: '', scr_edd: '2027-04-20', scr_amniotic_fluid: 'low',
            scr_chorionicity: 'monochorion', scr_a_bpd: '22', scr_a_gender: 'male', scr_a_hemisphere: true, scr_b_suspect_notes: 'cek' };
        global.document = {
            getElementById: () => null,
            querySelector: (selector) => {
                const name = /name="([^"]+)"/.exec(selector)[1];
                return name in values ? { value: values[name], checked: values[name] === true } : null;
            }
        };
        try {
            expect(form.collectScreeningData()).toMatchObject({
                fetus_count: 'multiple', bpd: '', edd: '2027-04-20', amniotic_fluid: 'low', chorionicity: 'monochorion',
                fetuses: { a: { bpd: '22', gender: 'male', hemisphere: true }, b: { suspect_notes: 'cek', hemisphere: false } }
            });
        } finally { delete global.document; }
    });
});

describe('the resume', () => {
    test('of a screening reads the screening tab only, measurements above the checklist', () => {
        const resume = resumeOf({ current_trimester: 'screening', screening: { ...single, hemisphere: true, no_anomaly: true }, trimester_2: otherTab });
        for (const line of ['Jumlah Janin: Tunggal', 'BPD (Diameter Parietal): 22 minggu', '490 gram', 'Letak Janin: Membujur', 'Presentasi: Bokong',
            'Jenis Kelamin: Laki-laki', 'Lokasi Plasenta: Anterior', 'Air Ketuban: Cukup', '2027-04-20', 'janin aktif', 'Tanggal Pemeriksaan: 2026-12-14']) {
            expect(count(resume, line)).toBe(1);
        }
        expect(resume).not.toMatch(/99|Posterior|2027-01-01/);
        expect(resume.indexOf('janin aktif')).toBeLessThan(resume.indexOf('Hasil Skrining Kelainan Kongenital:'));
        expect(resume.indexOf('Hasil Skrining Kelainan Kongenital:')).toBeLessThan(resume.indexOf('• Simetris hemisfer'));
    });

    test('never falls back to trimester 2 when the screening fields were left empty', () => {
        const resume = resumeOf({ current_trimester: 'screening', screening: { date: '2026-12-14', fetus_count: 'single', bpd: '', hemisphere: true }, trimester_2: otherTab });
        expect(resume).not.toMatch(/99|Posterior|2027-01-01/);
    });

    test('of twins prints the measurements and the checklist of each fetus', () => {
        const resume = resumeOf({ current_trimester: 'screening', screening: twins, trimester_2: otherTab });
        const at = (text) => resume.indexOf(text);
        expect(count(resume, 'Jumlah Janin: Kembar')).toBe(1);
        expect(resume).toContain('Janin B:\n- BPD (Diameter Parietal): 21 minggu\n');
        expect(resume).toContain('Jenis Kembar: Dichorion Diamnion');
        expect(count(resume, 'Jenis Kelamin')).toBe(2);
        expect(at('Janin B:\n- BPD')).toBeLessThan(at('Skrining Janin A:'));
        expect(at('Skrining Janin A:')).toBeLessThan(at('Skrining Janin B:'));
        expect(resume).toContain('Kecurigaan: cek bibir');
    });

    test('of trimester 2 reads trimester 2 only', () => {
        const resume = resumeOf({ current_trimester: 'second', trimester_2: otherTab, screening: { ...single, hemisphere: true } });
        expect(resume).toContain('99 minggu');
        expect(resume).not.toMatch(/22 minggu|Skrining/);
    });
});

describe('other readers of a saved screening', () => {
    const usg = { current_trimester: 'screening', screening: single, trimester_2: otherTab, trimester_3: { fetus_count: 'single', presentation: '' } };
    const diagnose = (data) => generateObstetricDiagnosis({ recordData: { anamnesa: { gravida: '1', usia_kehamilan: '22 minggu 2 hari' }, usg: data } });

    test('automatic diagnosis', () => {
        expect(diagnose(usg)).toBe('Primigravida 22+2 T/H\nLetak Sungsang');
        expect(diagnose({ ...usg, screening: twins })).toBe('Primigravida 22+2 G/H/H\nJanin A Letak Kepala, Janin B Letak Sungsang');
    });

    test('HPL of the pregnancy and the portal', () => {
        expect(pickUsgDating([{ mr_id: 'DRD1', visit_location: 'klinik_private', visit_date: '2026-12-14', usg }]))
            .toMatchObject({ hpl: '2027-04-20', trimester: 'screening' });
        expect(pickUsg(usg, '2026-12-14')).toMatchObject({ efw_g: 490, heart_rate: '150', afi: 'Cukup' });
    });

    test('Medify summary', () => {
        const source = fs.readFileSync(path.join(__dirname, '../../services/sundayClinicMedifySyncQueue.js'), 'utf8');
        expect(source).toMatch(/screening: screeningTab\(usg\)/);
    });
});
