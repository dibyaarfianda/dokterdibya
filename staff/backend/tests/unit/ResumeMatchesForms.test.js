'use strict';

// The resume prints every answer of the visit forms with the words of the form itself.
// The labels below are read from the form sources, so a new or renamed option fails here.

const fs = require('fs');
const path = require('path');

jest.mock('../../db', () => ({ query: jest.fn(), getConnection: jest.fn() }));

const { generateMedicalResume } = require('../../routes/medical-records');

const COMPONENTS = path.join(__dirname, '../../../public/scripts/sunday-clinic/components');
const read = (file) => fs.readFileSync(path.join(COMPONENTS, file), 'utf8');
const usgForm = new Function('linkAttributes', 'imageAttributes',
    read('obstetri/usg-obstetri.js').replace(/^import .*$/gm, '').replace('export default', 'return'))();

/** [[value, label]] of the radios called `name`. */
const radios = (html, name) => [...html.matchAll(new RegExp(`name="${name}"[^>]*?value="([^"]+)"[^>]*>\\s*<label[^>]*>([^<]+)</label>`, 'g'))]
    .map((m) => [m[1], m[2].trim()]);
/** [[id, label]] of the checkboxes whose id starts with one of `prefixes`. */
const checkboxes = (html, prefixes) => [...html.matchAll(/type="checkbox"[^>]*?id="([^"]+)"[\s\S]*?<label[^>]*>([^<]+)<\/label>/g)]
    .map((m) => [m[1], m[2].trim()]).filter(([id]) => prefixes.some((p) => id.startsWith(p)));
const options = (html, id) => [...new RegExp(`<select[^>]*id="${id}"[\\s\\S]*?</select>`).exec(html)[0]
    .matchAll(/<option value="([^"]+)"[^>]*>([^<]+)</g)].map((m) => [m[1], m[2].trim()]);

const third = (data) => generateMedicalResume({}, { usg: { current_trimester: 'third', trimester_3: data } });
const gynUsg = (usg) => generateMedicalResume({}, { usg });
const anamnesa = (data) => generateMedicalResume({}, { anamnesa: data });

describe('obstetric USG', () => {
    const html = usgForm.renderTrimester3({});

    test.each([
        ['fetus_lie', 'Letak Janin', 3], ['presentation', 'Presentasi', 3], ['gender', 'Jenis Kelamin', 3], ['placenta', 'Lokasi Plasenta', 4]
    ])('%s', (field, title, count) => {
        const list = radios(html, `t3_${field}`);
        expect(list).toHaveLength(count);
        for (const [value, label] of list) expect(third({ [field]: value })).toContain(`${title}: ${label}\n`);
    });

    test('the lie is Membujur, Melintang or Oblique', () => {
        expect(third({ fetus_lie: 'longitudinal' })).toContain('Letak Janin: Membujur\n');
        expect(third({ fetus_lie: 'longitudinal' })).not.toContain('Longitudinal');
    });

    test('stripping of membrane and contraception', () => {
        expect(third({ membrane_sweep: 'successful' })).toContain('Stripping of membrane: Berhasil\n');
        expect(third({ membrane_sweep: 'failed' })).toContain('Stripping of membrane: Gagal\n');
        const list = [...html.matchAll(/name="t3_contra_([a-z_]+)"[\s\S]*?<label[^>]*>([^<]+)<\/label>/g)].map((m) => [m[1], m[2].trim()]);
        expect(list).toHaveLength(9);
        for (const [value, label] of list) expect(third({ contraception: [value] })).toContain(`Rencana Kontrasepsi: ${label}\n`);
    });

    test('implantation, date and units', () => {
        const first = (data) => generateMedicalResume({}, { usg: { current_trimester: 'first', trimester_1: data } });
        for (const [value, label] of radios(usgForm.renderTrimester1({}), 't1_implantation')) {
            expect(first({ implantation: value })).toContain(`Implantasi: ${label}\n`);
        }
        expect(first({ date: '2026-12-14', heart_rate: '150' })).toContain('Tanggal Pemeriksaan: 2026-12-14\n');
        expect(first({ heart_rate: '150' })).toContain('150 x/menit');
    });

    test('every screening finding and the conclusion', () => {
        const spelled = (text) => text.replace('kearah', 'ke arah').replace('echogenocity', 'echogenicity').replace(/&lt;/g, '<').replace(/&amp;/g, '&');
        const list = [...usgForm.renderScreeningChecklist('scr', {}).matchAll(/name="scr_([a-z0-9_]+)"[^>]*>\s*<label[^>]*>([^\n]+?)<\/label>/g)]
            .filter((m) => m[0].includes('scr-item') || !/gender/.test(m[1])).map((m) => [m[1], m[2].trim()]);
        const findings = list.filter(([name]) => !['no_anomaly', 'suspect'].includes(name));
        expect(findings).toHaveLength(20);
        const screening = (data) => generateMedicalResume({}, { usg: { current_trimester: 'screening', screening: data } });
        for (const [name, label] of findings) expect(screening({ [name]: true })).toContain(`• ${spelled(label)}\n`);
        expect(screening({ no_anomaly: true })).toContain('Kesimpulan: Tidak ditemukan kelainan\n');
        // A suspicion is never hidden by the other tick.
        expect(screening({ no_anomaly: true, suspect: true, suspect_notes: 'VSD' })).toContain('Kecurigaan: VSD\n');
        expect(screening({ suspect: true })).toContain('Kesimpulan: Kecurigaan\n');
    });
});

describe('gynaecology', () => {
    const html = read('shared/usg-ginekologi.js');

    test('the examination text', () => {
        const resume = generateMedicalResume({}, { pemeriksaan_ginekologi: { content: 'Portio licin, tidak ada massa' } });
        expect(resume).toContain('IV. PEMERIKSAAN GINEKOLOGI\n');
        expect(resume).toContain('Portio licin, tidak ada massa\n');
    });

    test('every USG choice', () => {
        for (const [value, label] of radios(html, 'uterus-posisi')) expect(gynUsg({ uterus_posisi: value })).toContain(`- Posisi: ${label}\n`);
        for (const [value, label] of radios(html, 'mioma')) expect(gynUsg({ mioma: value })).toContain(`- Mioma: ${label}`);
        for (const [value, label] of radios(html, 'adenomyosis')) expect(gynUsg({ adenomyosis: value })).toContain(`- Adenomyosis: ${label}`);
        for (const [value, label] of radios(html, 'septa')) expect(gynUsg({ ovarium_massa: true, septa: value })).toContain(`Septa: ${label}\n`);
        for (const [value, label] of radios(html, 'dinding')) expect(gynUsg({ ovarium_massa: true, dinding: value })).toContain(`Dinding: ${label}\n`);
        const boxes = checkboxes(html, ['endo-', 'massa-', 'echo-', 'mioma-']);
        expect(boxes).toHaveLength(17);
        for (const [id, label] of boxes) {
            expect(gynUsg({ mioma: 'ada', ovarium_massa: true, [id.replace(/-/g, '_')]: true })).toContain(label);
        }
    });

    test('USG method, sizes and follicles', () => {
        expect(gynUsg({ keduanya: true, kesan: 'Normal' })).toContain('Metode: Transabdominal + Transvaginal\n');
        const resume = gynUsg({ mioma: 'ada', mioma_multiple: 'ya', mioma_size_1: '3', mioma_size_2: '2', ovarium_kanan_visible: true,
            ovarium_kiri_1: '3', ovarium_kiri_2: '2', ovarium_kiri_3: '1', folikel_kanan_min: '4', folikel_kanan_max: '9', endometrium_thickness: '8' });
        expect(resume).toContain('- Mioma: Ada, ukuran 3 x 2 cm, multiple\n');
        expect(resume).toContain('- Kanan: Teridentifikasi, folikel 4 - 9 mm\n');
        expect(resume).toContain('- Kiri: 3 x 2 x 1 cm\n');
        expect(resume).toContain('- Ketebalan: 8 mm\n');
        expect(gynUsg({ mioma: '', transabdominal: false, saved_at: 'x', photos: [{}] })).not.toContain('ULTRASONOGRAFI');
    });

    test.each(['gyn_repro', 'gyn_special'])('every anamnesa answer of %s', (category) => {
        const form = read(`${category}/anamnesa-${category}.js`);
        for (const [id, field, title] of [['anamnesa-jumlah-perdarahan', 'jumlah_perdarahan', 'Jumlah Perdarahan'], ['anamnesa-dismenore', 'dismenore', 'Dismenore'],
            ['anamnesa-cara-persalinan', 'cara_persalinan', 'Cara Persalinan Terakhir'], ['anamnesa-metode-kb', 'metode_kb', 'Metode KB'],
            ['anamnesa-kegagalan-kb', 'kegagalan_kb', 'Kegagalan KB']]) {
            const list = options(form, id);
            expect(list.length).toBeGreaterThan(1);
            for (const [value, label] of list) expect(anamnesa({ [field]: value })).toContain(`${title}: ${label}\n`);
        }
        const boxes = checkboxes(form, ['riwayat-', 'skrining-']);
        expect(boxes).toHaveLength(9);
        for (const [id, label] of boxes) expect(anamnesa({ [id.replace(/-/g, '_')]: true })).toContain(label);
        const resume = anamnesa({ siklus_mens: '28', durasi_mens: '6', usia_menarche: '12', penyakit_kandungan_lain: 'Polip', riwayat_pengobatan_gyn: 'Kuret 2020', hasil_skrining: 'Negatif', catatan: 'Cemas' });
        for (const text of ['Siklus Menstruasi: 28 hari\n', 'Durasi Menstruasi: 6 hari\n', 'Usia Menarche: 12 tahun\n', 'Polip', 'Kuret 2020', 'Hasil Skrining: Negatif\n', 'Catatan Tambahan:\nCemas\n']) {
            expect(resume).toContain(text);
        }
    });
});

describe('other sections', () => {
    test('obstetric contraception history and the month of a delivery', () => {
        const resume = anamnesa({ metode_kb_terakhir: 'IUD', kegagalan_kb: 'Ya', jenis_kb_gagal: 'Pil', riwayat_persalinan: [{ type: 'DELIVERY', tahun: 2020, bulan: 5, persalinan: 'Aterm' }] });
        expect(resume).toContain('Metode KB Terakhir: IUD\n');
        expect(resume).toContain('Kegagalan KB: Pernah (Pil)\n');
        expect(resume).toContain('Persalinan 1: Tahun 2020, bulan 5, Aterm\n');
        expect(anamnesa({ kegagalan_kb: 'Tidak' })).toContain('Kegagalan KB: Tidak Pernah\n');
    });

    test('a dash is an empty answer', () => {
        const resume = anamnesa({ keluhan_utama: 'Mual', alergi_obat: '-', alergi_lingkungan: 'tidak ada', usia_menarche: '-', lama_siklus: '-', riwayat_keluarga: '-', metode_kb_terakhir: '-', hpht: '2026-07-09' });
        expect(resume).toContain('Tidak ada alergi yang dilaporkan');
        for (const text of ['Menarche', 'Siklus', 'Penyakit Keluarga', 'Metode KB']) expect(resume).not.toContain(text);
    });

    test('a BMI category is never invented', () => {
        const exam = (data) => generateMedicalResume({}, { physical_exam: { berat_badan: '90', imt: '35', ...data } });
        expect(exam({})).toContain('35 kg/m²\n');
        expect(exam({ kategori_imt: 'Obesitas' })).toContain('35 kg/m² (Obesitas)\n');
    });

    test('the next visit', () => {
        expect(generateMedicalResume({}, { planning: { kontrol_interval: '1_minggu', kontrol_date: '2026-12-21' } })).toContain('Kontrol Berikutnya: 21 Desember 2026\n');
        expect(generateMedicalResume({}, { planning: { kontrol_interval: 'tidak_perlu', kontrol_date: '' } })).toContain('Kontrol Berikutnya: Tidak perlu\n');
    });

    test('the birth date is a calendar date and the age follows it', () => {
        const year = new Date().getFullYear();
        const resume = generateMedicalResume({ nama: 'A', tanggal_lahir: new Date(year - 30, 0, 1), umur: 12 }, {});
        expect(resume).toContain(`: 1 Januari ${year - 30}\n`);
        expect(resume).toContain('Usia               : 30 tahun\n');
        expect(resume).not.toContain('GMT');
    });
});

describe('Skrining, KB & Vaksin HPV card', () => {
    // The staff card cannot import backend files, so it keeps its own label objects; they must equal the
    // constants the resume prints with, or the card and the resume would use different words.
    const card = read('shared/health-events-card.js');
    const labelsOf = (name) => {
        const m = new RegExp(`export const ${name} = (\\{[\\s\\S]*?\\});`).exec(card);
        return new Function(`return ${m[1]};`)();
    };
    const HEALTH = require('../../constants/healthEvents');

    test.each(['METHOD_LABELS', 'RESULT_LABELS', 'DEVICE_LABELS', 'DEVICE_LIFE_YEARS'])('%s equals constants/healthEvents.js', (name) => {
        expect(labelsOf(name)).toEqual(HEALTH[name]);
    });

    test('the resume prints the words of the card', () => {
        const events = [
            { id: 1, kind: 'skrining_serviks', event_date: '2026-12-01', date_precision: 'day', detail: { method: 'hpv_dna', result: 'belum_keluar' } },
            { id: 2, kind: 'kb_pasang', event_date: '2026-12-01', date_precision: 'day', detail: { device: 'implan_2', life_years: 5 } }
        ];
        const text = generateMedicalResume({}, { anamnesa: { keluhan_utama: 'Kontrol' } }, { obat: [], tindakan: [] }, events);
        expect(text).toContain(`${labelsOf('METHOD_LABELS').hpv_dna} 1 Desember 2026: ${labelsOf('RESULT_LABELS').belum_keluar}`);
        expect(text).toContain(`Pasang ${labelsOf('DEVICE_LABELS').implan_2} 1 Desember 2026 (masa pakai 5 tahun)`);
    });
});
