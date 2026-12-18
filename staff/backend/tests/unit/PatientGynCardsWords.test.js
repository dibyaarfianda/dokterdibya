const { generateMedicalResume } = require('../../routes/medical-records');
const r = require('../../services/PatientGynCardsRules');

const usg = {
    uterus_posisi: 'retroverted', uterus_length: '8', uterus_width: '5', uterus_depth: '4', uterus_volume: '60',
    mioma: 'ada', mioma_submukosa: true, mioma_subserosa: true, mioma_size_1: '3.2', mioma_size_2: '2', mioma_multiple: 'ya',
    adenomyosis: 'ada',
    endometrium_thickness: '8', endo_trilaminar: true, endo_polyp: true,
    ovarium_kanan_1: '3', ovarium_kanan_2: '2', ovarium_kanan_3: '1', folikel_kanan_min: '4', folikel_kanan_max: '9',
    ovarium_kiri_visible: true, ovarium_pco: true,
    ovarium_massa: true, massa_size_1: '4', massa_size_2: '3', massa_padat: true, massa_campuran: true,
    echo_rendah: true, septa: 'tipis', dinding: 'halus',
    kesan: 'Mioma uteri'
};

const resume = generateMedicalResume({}, { usg });
const entry = r.usgEntry({ mr_id: 'DRD1', date: '2026-12-01', location_label: 'Klinik Privat', usg });
const value = (key) => entry.lines.find((l) => l.key === key).value;

describe('the card uses the words of the resume', () => {
    test('whole values printed on one resume line', () => {
        expect(resume).toContain(`- Mioma: ${value('mioma')}\n`);
        expect(resume).toContain(`- Adenomyosis: ${value('adenomiosis')}\n`);
        expect(resume).toContain(`- Kanan: ${value('ovarium_kanan').replace(', PCO', '')}\n`);
        expect(resume).toContain(`Kesan / Kesimpulan:\n${entry.kesan}\n`);
    });

    // The resume prints these on separate lines, the card joins them with ", ".
    test('values the resume prints as separate lines, part by part', () => {
        expect(value('rahim').split(', ')).toEqual(['Retroverted', '8 x 5 x 4 cm', '60 ml']);
        expect(resume).toContain('- Posisi: Retroverted\n');
        expect(resume).toContain('- Ukuran: 8 x 5 x 4 cm\n');
        expect(resume).toContain('- Volume: 60 ml\n');

        const [thickness, ...morphology] = value('endometrium').split(', ');
        expect(resume).toContain(`- Ketebalan: ${thickness}\n`);
        expect(resume).toContain(`- Morfologi: ${morphology.join(', ')}\n`);

        expect(value('ovarium_kiri')).toBe('Teridentifikasi, PCO');
        expect(resume).toContain('- Kiri: Teridentifikasi\n');
        expect(resume).toContain('PCO (Polycystic): Ya');

        const [ada, size, ...types] = value('massa').split(', ');
        expect(resume).toContain(`- Massa: ${ada}, ${size}\n`);
        expect(resume).toContain(`- Jenis Massa: ${types.join(', ')}\n`);
    });

    test('every line value of a "Tidak" answer', () => {
        const tidak = { mioma: 'tidak_ada', adenomyosis: 'tidak_ada' };
        const e = r.usgEntry({ mr_id: 'D', date: '2026-12-01', location_label: '', usg: tidak });
        const text = generateMedicalResume({}, { usg: tidak });
        for (const l of e.lines) expect(text).toContain(`: ${l.value}\n`);
    });

    test.each(['anteverted', 'retroverted', 'anteflexed', 'retroflexed'])('uterus position %s is printed the same way', (pos) => {
        const u = { uterus_posisi: pos, uterus_length: '7' };
        const e = r.usgEntry({ mr_id: 'D', date: '2026-12-01', location_label: '', usg: u });
        const word = e.lines.find((l) => l.key === 'rahim').value.split(', ')[0];
        expect(generateMedicalResume({}, { usg: u })).toContain(`- Posisi: ${word}\n`);
    });
});
