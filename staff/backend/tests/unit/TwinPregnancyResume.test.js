'use strict';

// Twins: "Simpan USG" keeps the measurements of each fetus, and the resume and the
// automatic diagnosis read them.

const fs = require('fs');
const path = require('path');

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));

const { generateMedicalResume } = require('../../routes/medical-records');

const read = (file) => fs.readFileSync(path.join(__dirname, '../../../public/scripts/sunday-clinic', file), 'utf8');
const mainSource = read('main.js');
const usgForm = new Function('linkAttributes', 'imageAttributes',
    read('components/obstetri/usg-obstetri.js').replace(/^import .*$/gm, '').replace('export default', 'return'))();
const generateObstetricDiagnosis = new Function(
    `${read('utils/diagnosis-generator.js').replace(/export function/g, 'function')}\nreturn generateObstetricDiagnosis;`
)();

const fetuses = {
    a: { gender: 'male', presentation: 'cephalic', bpd: '30', ac: '31', fl: '30.5', heart_rate: '145', efw: '1600', notes: 'plasenta anterior' },
    b: { gender: 'not_visible', presentation: 'breech', bpd: '29', ac: '29.5', fl: '30', heart_rate: '150', efw: '1480', notes: '' }
};
const twinsThird = { current_trimester: 'third', trimester_3: { fetus_count: 'multiple', fetuses, placenta: 'anterior', afi: '12', edd: '2027-02-10' } };
const resumeOf = (usg) => generateMedicalResume({}, { usg });

async function savedData(values) {
    const from = mainSource.indexOf('    async saveUSGExam() {');
    const to = mainSource.indexOf('    /**', from);
    const saveSection = jest.fn(async () => ({ success: true }));
    const document = {
        getElementById: (id) => (id === 'usg-datetime' ? { value: '2026-12-13T09:00' } : null),
        querySelector: (selector) => {
            if (selector.startsWith('.trimester-selector')) return { value: 'third' };
            const name = /name="([^"]+)"/.exec(selector)[1];
            return name in values ? { value: values[name], checked: values[name] === true } : null;
        }
    };
    const app = new Function('window', 'document', 'stateManager', 'apiClient', 'SECTIONS', 'console',
        `return ({ ${mainSource.slice(from, to)} });`)(
        { getToken: () => 'tok', showToast() {} }, document,
        { getState: () => ({ currentMrId: 'DRD1' }) }, { saveSection }, { USG: 'usg' }, { log() {}, warn() {}, error() {} }
    );
    // The form component reads the same document.
    global.document = document;
    Object.assign(app, { components: { usg: usgForm }, requireAccountPermission: async () => true, showLoading() {}, hideLoading() {},
        showSuccess() {}, showError(m) { throw new Error(m); }, scheduleMetadataRefresh() {}, autoGenerateAndPersistDiagnosis: async () => {} });
    try {
        await app.saveUSGExam();
    } finally {
        delete global.document;
    }
    return saveSection.mock.calls[0][2];
}

describe('Simpan USG with twins', () => {
    test('sends both fetuses and both embryos', async () => {
        const data = await savedData({
            t1_embryo_count: 'multiple', t1_a_crl: '2.1', t1_b_crl: '2.0',
            t2_fetus_count: 'multiple', t2_a_bpd: '20', t2_b_bpd: '19',
            t3_fetus_count: 'multiple', t3_a_efw: '1600', t3_b_efw: '1480', t3_b_presentation: 'breech'
        });
        expect(data.trimester_1.embryos).toMatchObject({ a: { crl: '2.1' }, b: { crl: '2.0' } });
        expect(data.trimester_2.fetuses).toMatchObject({ a: { bpd: '20' }, b: { bpd: '19' } });
        expect(data.trimester_3.fetuses).toMatchObject({ a: { efw: '1600' }, b: { efw: '1480', presentation: 'breech' } });
    });

    test('sends none for a single fetus', async () => {
        const sent = JSON.parse(JSON.stringify(await savedData({ t1_embryo_count: 'single', t2_fetus_count: 'single', t3_fetus_count: 'single' })));
        expect(sent.trimester_1).not.toHaveProperty('embryos');
        expect(sent.trimester_2).not.toHaveProperty('fetuses');
        expect(sent.trimester_3).not.toHaveProperty('fetuses');
    });
});

describe('placenta, membranes and amniotic fluid', () => {
    const radio = (html, name) => [...html.matchAll(new RegExp(`name="${name}" id="[^"]+" value="([^"]+)"( checked)?`, 'g'))].map((m) => m[1] + (m[2] ? '*' : ''));

    test.each([['renderTrimester1', 'trimester_1', 't1'], ['renderTrimester2', 'trimester_2', 't2'], ['renderTrimester3', 'trimester_3', 't3']])(
        '%s offers the twin type only in the twin format', (method, key, prefix) => {
            const html = usgForm[method]({ [key]: { chorionicity: 'monochorion', amnionicity: 'diamnion' } });
            expect(radio(html, `${prefix}_chorionicity`)).toEqual(['dichorion', 'monochorion*']);
            expect(radio(html, `${prefix}_amnionicity`)).toEqual(['diamnion*', 'monoamnion']);
            const block = html.slice(0, html.indexOf(`${prefix}_chorionicity`));
            expect(block.slice(block.lastIndexOf('-format"'))).not.toContain('</div>\n            </div>');
            expect(block.slice(block.lastIndexOf('-format"') - 12)).toContain('multiple-format');
        });

    test.each([['renderTrimester2', 'trimester_2', 't2'], ['renderTrimester3', 'trimester_3', 't3']])('%s offers cukup, kurang or AFI', (method, key, prefix) => {
        const fluid = (data) => radio(usgForm[method]({ [key]: data }), `${prefix}_amniotic_fluid`);
        expect(fluid({})).toEqual(['adequate', 'low', 'afi']);
        expect(fluid({ amniotic_fluid: 'low' })).toEqual(['adequate', 'low*', 'afi']);
        expect(fluid({ afi: '12' })).toEqual(['adequate', 'low', 'afi*']); // saved before this choice existed
    });

    test('are saved; the AFI number only when AFI is chosen', async () => {
        const data = await savedData({
            t1_embryo_count: 'multiple', t1_chorionicity: 'dichorion', t1_amnionicity: 'diamnion',
            t2_fetus_count: 'single', t2_chorionicity: 'dichorion', t2_amniotic_fluid: 'adequate', t2_afi: '9',
            t3_fetus_count: 'multiple', t3_chorionicity: 'monochorion', t3_amnionicity: 'monoamnion', t3_amniotic_fluid: 'afi', t3_afi: '12'
        });
        expect(data.trimester_1).toMatchObject({ chorionicity: 'dichorion', amnionicity: 'diamnion' });
        expect(data.trimester_2).toMatchObject({ amniotic_fluid: 'adequate', afi: '' });
        expect(data.trimester_2.chorionicity).toBeUndefined();
        expect(data.trimester_3).toMatchObject({ chorionicity: 'monochorion', amnionicity: 'monoamnion', amniotic_fluid: 'afi', afi: '12' });
    });

    test('reach the portal card "Hasil USG Terakhir"', () => {
        const { pickUsg } = require('../../services/PregnancyTrackerDetailsRules');
        const afi = (data) => pickUsg({ current_trimester: 'second', trimester_2: { bpd: '20', ...data } }, '2026-12-14')?.afi;
        expect(afi({ amniotic_fluid: 'adequate', afi: '' })).toBe('Cukup');
        expect(afi({ amniotic_fluid: 'low' })).toBe('Kurang');
        expect(afi({ amniotic_fluid: 'afi', afi: '12' })).toBe('12');
        expect(afi({ amniotic_fluid: 'afi', afi: '' })).toBeUndefined();

        const ui = fs.readFileSync(path.join(__dirname, '../../../../public/scripts/pregnancy-tracker-details.js'), 'utf8');
        const render = new Function(`${ui.replace(/^import .*$/gm, '').replace(/^export /gm, '')}\nreturn usgCard;`)();
        const tile = (value) => />Air ketuban<\/div><div class="pt-d-tile-value">([^<]*)</.exec(render({ latest_usg: { trimester_key: 'second', date: '2026-12-14', afi: value } }))[1];
        expect(['Cukup', 'Kurang', '12', '12,5'].map(tile)).toEqual(['Cukup', 'Kurang', '12 cm', '12,5 cm']);
        expect(tile(null)).toBe('—');
    });

    test('are printed in the resume', () => {
        const third = (data) => resumeOf({ current_trimester: 'third', trimester_3: { fetus_count: 'multiple', ...data } });
        expect(third({ chorionicity: 'monochorion', amnionicity: 'diamnion', amniotic_fluid: 'low' })).toContain('Jenis Kembar: Monochorion Diamnion\n');
        expect(third({ amniotic_fluid: 'low' })).toContain('Air Ketuban: Kurang\n');
        expect(third({ amniotic_fluid: 'adequate' })).toContain('Air Ketuban: Cukup\n');
        const afi = third({ amniotic_fluid: 'afi', afi: '12' });
        expect(afi).toContain('Amniotic Fluid Index (AFI): 12 cm\n');
        expect(afi).not.toContain('Air Ketuban');
        expect(third({ fetus_count: 'single', chorionicity: 'monochorion' })).not.toContain('Jenis Kembar');
        expect(resumeOf({ current_trimester: 'first', trimester_1: { embryo_count: 'multiple', chorionicity: 'dichorion' } })).toContain('Jenis Kembar: Dichorion\n');
    });

    test('of trimester 2 are printed in the screening resume of the same scan', () => {
        const usg = (date) => ({ current_trimester: 'screening', screening: { date: '2026-12-14', fetus_count: 'multiple', fetuses: { a: { cavum: true }, b: { cavum: true } } },
            trimester_2: { date, fetus_count: 'multiple', chorionicity: 'dichorion', amnionicity: 'diamnion', placenta: 'fundus', amniotic_fluid: 'adequate' } });
        for (const line of ['Jenis Kembar: Dichorion Diamnion\n', 'Lokasi Plasenta: Fundus\n', 'Air Ketuban: Cukup\n']) {
            expect(resumeOf(usg('2026-12-14'))).toContain(line);
            expect(resumeOf(usg('2026-11-01'))).not.toContain(line);
        }
    });
});

describe('resume medis with twins', () => {
    test('prints each fetus with its own measurements', () => {
        const resume = resumeOf(twinsThird);
        expect(resume).toContain('Jumlah Janin: Kembar\n');
        expect(resume).toContain('Janin A:\n- BPD (Diameter Parietal): 30 minggu\n- AC (Lingkar Perut): 31 minggu\n'
            + '- FL (Panjang Femur): 30.5 minggu\n- Detak Jantung Janin (DJJ): 145 x/menit\n- Taksiran Berat Janin (EFW): 1600 gram\n'
            + '- Presentasi: Kepala\n- Jenis Kelamin: Laki-laki\n- Catatan: plasenta anterior\n');
        expect(resume).toContain('Janin B:\n- BPD (Diameter Parietal): 29 minggu\n');
        expect(resume).toContain('- Presentasi: Bokong\n- Jenis Kelamin: Tidak tampak\n');
        expect(resume).toContain('Lokasi Plasenta: Anterior\n');
    });

    test('leaves out the hidden single-fetus fields', () => {
        const resume = resumeOf({ ...twinsThird, trimester_3: { ...twinsThird.trimester_3, bpd: '11', heart_rate: '99', gender: 'female', presentation: 'shoulder', fetus_lie: 'oblique' } });
        for (const part of ['11 minggu', '99 x/menit', 'Perempuan', 'Bahu', 'Letak Janin']) expect(resume).not.toContain(part);
    });

    test('an older twin record without separate measurements keeps what it has', () => {
        const resume = resumeOf({ current_trimester: 'third', trimester_3: { fetus_count: 'multiple', bpd: '30', fetuses: { a: { bpd: '' }, b: {} } } });
        expect(resume).toContain('Jumlah Janin: Kembar\n');
        expect(resume).toContain('(Diameter Parietal): 30 minggu');
        expect(resume).not.toContain('Janin A');
    });

    test('first trimester prints each embryo', () => {
        const resume = resumeOf({ current_trimester: 'first', trimester_1: { embryo_count: 'multiple', implantation: 'intrauterine',
            embryos: { a: { gs: '8', crl: '2.1', ga_weeks: '8.5', heart_rate: '160' }, b: { crl: '2' } } } });
        expect(resume).toContain('Jumlah Embrio: Kembar\n');
        expect(resume).toContain('Embrio A:\n- Kantung Kehamilan (GS): 8 minggu\n- Crown Rump Length (CRL): 2.1 cm\n- Usia Kehamilan (by CRL): 8.5 minggu\n- Detak Jantung Janin (DJJ): 160 x/menit\n');
        expect(resume).toContain('Embrio B:\n- Crown Rump Length (CRL): 2 cm\n');
    });

    test('a screening resume takes the twins of the same scan from trimester 2', () => {
        const usg = (date) => ({ current_trimester: 'screening', screening: { date: '2026-12-12', cord: true }, trimester_2: { date, fetus_count: 'multiple', fetuses } });
        expect(resumeOf(usg('2026-12-12'))).toContain('Jumlah Janin: Kembar\n');
        expect(resumeOf(usg('2026-12-12'))).toContain('Janin B:\n');
        expect(resumeOf(usg('2026-11-01'))).not.toContain('Janin B:');
    });
});

describe('automatic diagnosis with twins', () => {
    const anamnesa = { gravida: '1', usia_kehamilan: '22 minggu 2 hari' };
    const diagnose = (usg) => generateObstetricDiagnosis({ recordData: { anamnesa, usg } });

    test('reads the count of the open tab: the other tabs default to single', () => {
        const defaults = { trimester_1: { embryo_count: 'single' }, trimester_3: { fetus_count: 'single' } };
        expect(diagnose({ ...defaults, current_trimester: 'second', trimester_2: { fetus_count: 'multiple' } })).toBe('Primigravida 22+2 G/H/H');
        expect(diagnose({ ...defaults, current_trimester: 'screening', trimester_2: { fetus_count: 'multiple' } })).toContain('G/H/H');
        expect(diagnose({ trimester_2: { fetus_count: 'single' }, trimester_3: { fetus_count: 'single' }, current_trimester: 'first', trimester_1: { embryo_count: 'multiple' } })).toContain('G/H/H');
        expect(diagnose({ ...defaults, current_trimester: 'second', trimester_2: { fetus_count: 'single' } })).toContain('T/H');
    });

    test('names the presentation of each fetus', () => {
        expect(diagnose({ ...twinsThird, trimester_3: { ...twinsThird.trimester_3, presentation: 'shoulder' } }))
            .toBe('Primigravida 22+2 G/H/H\nJanin A Letak Kepala, Janin B Letak Sungsang');
    });
});

describe('congenital screening of twins', () => {
    const component = new Function(read('components/shared/resume-medis.js').replace('export default', 'return'))();
    const a = { gender: 'male', hemisphere: true, cavum: true, stomach: true, no_anomaly: true };
    const b = { gender: 'female', hemisphere: true, upper_lip: false, suspect: true, suspect_notes: 'bibir atas, cek ulang' };
    const twins = (scr = {}, t2 = {}) => ({
        current_trimester: 'screening',
        screening: { date: '2026-12-12', fetus_count: 'multiple', fetuses: { a, b }, ...scr },
        trimester_2: { date: '2026-12-12', fetus_count: 'multiple', fetuses, ...t2 }
    });
    const count = (text, part) => text.split(part).length - 1;
    const shown = (html, prefix) => [...html.matchAll(new RegExp(`class="[^"]*${prefix}-(single|multiple)-format[^"]*"[^>]*`, 'g'))];

    test('the form has a checklist for each fetus and shows the saved ticks', () => {
        const html = usgForm.renderScreening({ screening: twins().screening });
        const names = [...html.matchAll(/type="checkbox"[^>]*name="(scr_[^"]+)"/g)].map((m) => m[1]);
        const single = names.filter((name) => !/^scr_[ab]_/.test(name));
        expect(single).toHaveLength(22);
        for (const key of ['a', 'b']) expect(names.filter((n) => n.startsWith(`scr_${key}_`))).toEqual(single.map((n) => n.replace('scr_', `scr_${key}_`)));
        const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
        expect(new Set(ids).size).toBe(ids.length);
        expect(html).toMatch(/name="scr_a_cavum" checked/);
        expect(html).not.toMatch(/name="scr_b_cavum" checked/);
        expect(html).toMatch(/name="scr_b_suspect" checked/);
        expect(html).toContain('bibir atas, cek ulang</textarea>');
        expect(html).toMatch(/id="scr-multiple" value="multiple" checked/);
        expect(shown(html, 'scr').length).toBeGreaterThan(1);
    });

    test('every checklist has "Pilih semua" for the findings, never for the conclusion', () => {
        const html = usgForm.renderScreening({});
        expect([...html.matchAll(/id="(scr[-ab]*-select-all)"/g)].map((m) => m[1])).toEqual(['scr-select-all', 'scr-a-select-all', 'scr-b-select-all']);
        expect(html).not.toMatch(/select-all"[^>]* checked/);
        const all = Object.fromEntries([...html.matchAll(/name="scr_([a-z0-9_]+)"[^>]*class="[^"]*"|class="[^"]*scr-item[^"]*"[^>]*name="scr_([a-z0-9_]+)"/g)]
            .map((m) => m[1] || m[2]).filter((n) => !/^[ab]_/.test(n)).map((n) => [n, true]));
        expect(Object.keys(all)).toHaveLength(20);
        expect(all).not.toHaveProperty('no_anomaly');
        expect(all).not.toHaveProperty('suspect');
        expect(usgForm.renderScreening({ screening: all })).toMatch(/id="scr-select-all"[^>]* checked/);
    });

    test('a new screening opens as twins when trimester 2 says so, an old one keeps its single checklist', () => {
        const multiple = /id="scr-multiple" value="multiple" checked/;
        const trimester2 = { trimester_2: { fetus_count: 'multiple' } };
        expect(usgForm.renderScreening(trimester2)).toMatch(multiple);
        expect(usgForm.renderScreening({ ...trimester2, screening: { hemisphere: true } })).not.toMatch(multiple);
        expect(usgForm.renderScreening({})).not.toMatch(multiple);
    });

    test('the resume prints each checklist with its own conclusion', () => {
        const resume = resumeOf(twins({ cord: true }));
        expect(count(resume, 'Jumlah Janin: Kembar')).toBe(1);
        expect(resume).toContain('Skrining Janin A:\nKepala dan Otak:\n• Simetris hemisfer, Falx cerebri jelas\n• Cavum septum pellucidum\n');
        const [partA, partB] = resume.split('Skrining Janin B:\n');
        expect(partA).toContain('Kesimpulan: Tidak ditemukan kelainan');
        expect(partB).toContain('Kesimpulan: Kecurigaan: bibir atas, cek ulang');
        expect(partB).not.toContain('Cavum septum');
        expect(resume).not.toContain('Insersi tali pusat');
        expect(partA).toContain('Janin A:\n- BPD (Diameter Parietal): 30 minggu');
        expect(count(resume, 'Jenis Kelamin')).toBe(2);
    });

    test('without measurements it prints no empty or single-fetus lines', () => {
        const resume = resumeOf(twins({}, { fetus_count: 'single', fetuses: undefined }));
        expect(resume).toContain('Skrining Janin B:\n');
        expect(resume).toContain('Janin A:\n- Jenis Kelamin: Laki-laki\n\nJanin B:');
        expect(resume).not.toContain('Tunggal');
    });

    test('a fetus without any answer is named as not assessed', () => {
        expect(resumeOf(twins({ fetuses: { a, b: { gender: '', hemisphere: false } } }))).toContain('Skrining Janin B:\nBelum dinilai\n');
    });

    test('the staff screen shows every line once, both checklists in two columns', () => {
        const resume = resumeOf(twins());
        const html = component.formatResumeWithColumns(resume);
        for (const line of resume.split('\n').map((l) => l.trim()).filter((l) => l && !/^[═─]+$/.test(l))) {
            expect(count(html, component.escapeHtml(line))).toBe(count(resume, line));
        }
        expect(count(html, 'column-count: 2')).toBe(2);
        expect(html.indexOf('Skrining Janin A:')).toBeLessThan(html.indexOf('Cavum septum'));
        expect(html.indexOf('Cavum septum')).toBeLessThan(html.indexOf('Skrining Janin B:'));
    });

    test('Simpan USG sends both checklists', async () => {
        const from = mainSource.indexOf('    async saveUSGExam() {');
        expect(mainSource.slice(from, mainSource.indexOf('    /**', from))).toContain('screening: usgForm.collectScreeningData()');
        global.document = { getElementById: () => null, querySelector: (selector) => ({
            scr_fetus_count: { value: 'multiple' }, scr_a_gender: { value: 'male' }, scr_a_cavum: { checked: true },
            scr_b_suspect: { checked: true }, scr_b_suspect_notes: { value: 'cek' }
        })[/name="([^"]+)"/.exec(selector)[1]] || null };
        try {
            const data = usgForm.collectScreeningData();
            expect(data).toMatchObject({ fetus_count: 'multiple', cavum: false,
                fetuses: { a: { gender: 'male', cavum: true, suspect: false }, b: { cavum: false, suspect: true, suspect_notes: 'cek' } } });
        } finally {
            delete global.document;
        }
    });

    test('the diagnosis reads twins from the screening tab', () => {
        const anamnesa = { gravida: '1', usia_kehamilan: '22 minggu 2 hari' };
        expect(generateObstetricDiagnosis({ recordData: { anamnesa, usg: twins({}, { fetus_count: 'single', fetuses: undefined }) } })).toBe('Primigravida 22+2 G/H/H');
    });

    test('the portal counts a twin screening as done only when a checklist is filled', () => {
        const { screeningFilled } = require('../../services/PregnancyTrackerDetailsRules');
        expect(screeningFilled(twins({ date: '' }))).toBe(true);
        expect(screeningFilled(twins({ date: '', fetuses: { a: { gender: '', cavum: false }, b: {} } }))).toBe(false);
    });
});
