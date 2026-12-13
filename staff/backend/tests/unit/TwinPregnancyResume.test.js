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

describe('Simpan USG with twins', () => {
    async function savedData(values) {
        const from = mainSource.indexOf('    async saveUSGExam() {');
        const to = mainSource.indexOf('    /**', from);
        const saveSection = jest.fn(async () => ({ success: true }));
        const document = {
            getElementById: (id) => (id === 'usg-datetime' ? { value: '2026-12-13T09:00' } : null),
            querySelector: (selector) => {
                if (selector.startsWith('.trimester-selector')) return { value: 'third' };
                const name = /name="([^"]+)"/.exec(selector)[1];
                return name in values ? { value: values[name] } : null;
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

describe('resume medis with twins', () => {
    test('prints each fetus with its own measurements', () => {
        const resume = resumeOf(twinsThird);
        expect(resume).toContain('Jumlah Janin: Kembar\n');
        expect(resume).toContain('Janin A:\n- Biparietal Diameter (BPD): 30 minggu\n- Abdominal Circumference (AC): 31 minggu\n'
            + '- Femur Length (FL): 30.5 minggu\n- Denyut Jantung Janin (DJJ): 145 bpm\n- Estimasi Berat Janin (EFW): 1600 gram\n'
            + '- Presentasi: Kepala\n- Jenis Kelamin: Laki-laki\n- Catatan: plasenta anterior\n');
        expect(resume).toContain('Janin B:\n- Biparietal Diameter (BPD): 29 minggu\n');
        expect(resume).toContain('- Presentasi: Sungsang\n- Jenis Kelamin: Tidak tampak\n');
        expect(resume).toContain('Lokasi Plasenta: Anterior\n');
    });

    test('leaves out the hidden single-fetus fields', () => {
        const resume = resumeOf({ ...twinsThird, trimester_3: { ...twinsThird.trimester_3, bpd: '11', heart_rate: '99', gender: 'female', presentation: 'shoulder', fetus_lie: 'oblique' } });
        for (const part of ['11 minggu', '99 bpm', 'Perempuan', 'Bahu', 'Letak Janin']) expect(resume).not.toContain(part);
    });

    test('an older twin record without separate measurements keeps what it has', () => {
        const resume = resumeOf({ current_trimester: 'third', trimester_3: { fetus_count: 'multiple', bpd: '30', fetuses: { a: { bpd: '' }, b: {} } } });
        expect(resume).toContain('Jumlah Janin: Kembar\n');
        expect(resume).toContain('(BPD): 30 minggu');
        expect(resume).not.toContain('Janin A');
    });

    test('first trimester prints each embryo', () => {
        const resume = resumeOf({ current_trimester: 'first', trimester_1: { embryo_count: 'multiple', implantation: 'intrauterine',
            embryos: { a: { gs: '8', crl: '2.1', ga_weeks: '8.5', heart_rate: '160' }, b: { crl: '2' } } } });
        expect(resume).toContain('Jumlah Embrio: Kembar\n');
        expect(resume).toContain('Embrio A:\n- Kantung Kehamilan (GS): 8 minggu\n- Crown-Rump Length (CRL): 2.1 cm\n- Usia Kehamilan: 8.5 minggu\n- Denyut Jantung Janin (DJJ): 160 bpm\n');
        expect(resume).toContain('Embrio B:\n- Crown-Rump Length (CRL): 2 cm\n');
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
