const fs = require('fs');
const path = require('path');
const catalog = require('../../constants/preAnamnesaCatalog');

const { CATALOG_VERSION, CATEGORIES, BASELINE, COMPLAINTS, DANGER_ADVISORY, STORY_MAX } = catalog;

const CANONICAL_KEYS = [
    'hpht', 'usia_menarche', 'siklus_hari', 'siklus_teratur', 'durasi_haid', 'jumlah_haid', 'nyeri_haid',
    'gravida', 'para', 'abortus', 'anak_hidup', 'kehamilan_sebelumnya', 'ektopik', 'ektopik_ke',
    'cara_persalinan', 'kb', 'kb_gagal', 'kb_gagal_jenis', 'alergi_obat', 'alergi_makanan',
    'alergi_lingkungan', 'penyakit', 'penyakit_lain', 'keluarga', 'keluarga_lain', 'riwayat_kista',
    'riwayat_mioma', 'riwayat_endometriosis', 'riwayat_benjolan', 'penyakit_kandungan_lain',
    'riwayat_perdarahan_hub', 'riwayat_keputihan', 'riwayat_pengobatan_gyn', 'skrining_iva',
    'skrining_papsmear', 'skrining_kolposkopi', 'hasil_skrining'
];

// Real field keys of the ERM anamnesa forms (spec section 6).
const ERM_KEYS = {
    obstetri: [
        'hpht', 'usia_menarche', 'lama_siklus', 'siklus_teratur', 'gravida', 'para', 'abortus', 'anak_hidup',
        'riwayat_ektopik', 'ektopik_kehamilan_ke', 'metode_kb_terakhir', 'kegagalan_kb', 'jenis_kb_gagal',
        'alergi_obat', 'alergi_makanan', 'alergi_lingkungan', 'detail_riwayat_penyakit', 'riwayat_keluarga'
    ],
    gyn: [
        'hpht', 'usia_menarche', 'siklus_mens', 'durasi_mens', 'jumlah_perdarahan', 'dismenore', 'gravida',
        'para', 'abortus', 'anak_hidup', 'cara_persalinan', 'metode_kb', 'kegagalan_kb', 'alergi_obat',
        'alergi_makanan', 'alergi_lingkungan', 'riwayat_keluarga', 'riwayat_kista', 'riwayat_mioma',
        'riwayat_endometriosis', 'riwayat_benjolan', 'penyakit_kandungan_lain', 'riwayat_perdarahan_hub',
        'riwayat_keputihan', 'riwayat_pengobatan_gyn', 'skrining_iva', 'skrining_papsmear',
        'skrining_kolposkopi', 'hasil_skrining'
    ]
};

const FORMATS = ['int', 'suffix_tahun', 'suffix_hari', 'ya_tidak_cap', 'ya_tidak_lower', 'kb_label', 'kb_code',
    'bool', 'text', 'date', 'join_labels'];
const TYPES = ['date_or_unknown', 'number', 'choice', 'multi', 'text', 'yesno', 'pregnancy_list'];
const GROUPS = ['haid', 'riwayat', 'kb_alergi', 'penyakit'];
const ERM_TARGETS = ['riwayat_kehamilan_saat_ini', 'keluhan_utama', 'catatan'];

const EXHAUSTIVE_SETS = [['sedikit', 'normal', 'banyak']];

function hasWayOut(q) {
    if (q.unknown_label || q.empty_label) return true;
    if (q.type === 'yesno') return true;
    const values = (q.options || []).map(o => o.value);
    if (values.includes('tidak_ada') || values.includes('tidak_tahu')) return true;
    return EXHAUSTIVE_SETS.some(set => set.length === values.length && set.every(v => values.includes(v)));
}

describe('PreAnamnesaCatalog', () => {
    test('constants', () => {
        expect(CATALOG_VERSION).toBe(1);
        expect(STORY_MAX).toBe(10000);
        expect(CATEGORIES).toEqual(['obstetri', 'gyn_repro', 'gyn_special']);
        expect(DANGER_ADVISORY).toBe('Keluhan ini sebaiknya tidak menunggu jadwal. Segera ke IGD rumah sakit terdekat atau hubungi klinik.');
    });

    describe('BASELINE', () => {
        test('keys are unique and equal the canonical list', () => {
            const keys = BASELINE.map(q => q.key);
            expect(new Set(keys).size).toBe(keys.length);
            expect([...keys].sort()).toEqual([...CANONICAL_KEYS].sort());
        });

        test('shape of every question', () => {
            BASELINE.forEach(q => {
                expect(TYPES).toContain(q.type);
                expect(GROUPS).toContain(q.group);
                expect(typeof q.label).toBe('string');
                expect(q.label.length).toBeGreaterThan(3);
                expect(q.categories.length).toBeGreaterThan(0);
                q.categories.forEach(c => expect(CATEGORIES).toContain(c));
                if (['choice', 'multi'].includes(q.type)) expect(q.options.length).toBeGreaterThan(1);
            });
        });

        test('erm keys are real form keys and formats are known converters', () => {
            BASELINE.forEach(q => {
                Object.entries(q.erm || {}).forEach(([form, target]) => {
                    expect(['obstetri', 'gyn']).toContain(form);
                    expect(ERM_KEYS[form]).toContain(target.key);
                    expect(FORMATS).toContain(target.format);
                });
            });
        });

        test('a question with an erm target is only asked in categories of that form', () => {
            BASELINE.forEach(q => {
                if (q.erm.obstetri && !q.erm.gyn) expect(q.categories).toEqual(['obstetri']);
                if (q.erm.gyn && !q.erm.obstetri) expect(q.categories).not.toContain('obstetri');
            });
        });

        test('hpht offers "Lupa"', () => {
            const hpht = BASELINE.find(q => q.key === 'hpht');
            expect(hpht.type).toBe('date_or_unknown');
            expect(hpht.unknown_label).toBe('Lupa');
        });

        test('every question has a way out', () => {
            BASELINE.forEach(q => {
                if (q.type === 'pregnancy_list') return;
                expect({ key: q.key, ok: hasWayOut(q) }).toEqual({ key: q.key, ok: true });
            });
        });

        test('number questions say "Tidak tahu", text questions say "Tidak ada"', () => {
            BASELINE.filter(q => q.type === 'number').forEach(q => expect(q.unknown_label).toBe('Tidak tahu'));
            BASELINE.filter(q => q.type === 'text').forEach(q => expect(q.empty_label).toBe('Tidak ada'));
        });

        test('option values copied from the ERM forms', () => {
            const vals = key => BASELINE.find(q => q.key === key).options.map(o => o.value);
            expect(vals('jumlah_haid')).toEqual(['sedikit', 'normal', 'banyak']);
            expect(vals('nyeri_haid')).toEqual(expect.arrayContaining(['tidak_ada', 'ringan', 'berat']));
            expect(vals('cara_persalinan')).toEqual(expect.arrayContaining(['belum_pernah', 'normal', 'sesar', 'vakum']));
            expect(vals('kb')).toEqual(expect.arrayContaining(
                ['tidak_pernah', 'pil', 'suntik_1bln', 'suntik_3bln', 'implant', 'iud', 'kondom', 'steril']));
        });
    });

    describe('ask_if', () => {
        const byKey = key => BASELINE.find(q => q.key === key);

        test('dependent questions name a parent question that comes earlier', () => {
            const dependents = BASELINE.filter(q => q.ask_if);
            expect(dependents.map(q => q.key).sort()).toEqual(
                ['ektopik_ke', 'hasil_skrining', 'kb_gagal_jenis', 'kehamilan_sebelumnya', 'keluarga_lain', 'penyakit_lain'].sort());
            dependents.forEach(q => {
                const conds = q.ask_if.by_category ? Object.values(q.ask_if.by_category) : [q.ask_if];
                const parents = conds.flatMap(c => c.any || [c.key]);
                parents.forEach(k => {
                    expect(BASELINE.findIndex(b => b.key === k)).toBeGreaterThanOrEqual(0);
                    expect(BASELINE.findIndex(b => b.key === k)).toBeLessThan(BASELINE.indexOf(q));
                });
            });
        });

        test('"lainnya" option exists on the parent of penyakit_lain and keluarga_lain', () => {
            ['penyakit', 'keluarga'].forEach(k => expect(byKey(k).options.map(o => o.value)).toContain('lainnya'));
            expect(byKey('penyakit_lain').ask_if).toEqual({ key: 'penyakit', includes: 'lainnya' });
            expect(byKey('keluarga_lain').ask_if).toEqual({ key: 'keluarga', includes: 'lainnya' });
        });
    });

    describe('COMPLAINTS', () => {
        const CODES = {
            obstetri: ['kontrol_rutin', 'usg_skrining', 'pasca_salin', 'mual_muntah', 'perdarahan', 'nyeri_perut', 'cairan', 'gerakan_janin',
                'pusing_bengkak', 'keputihan', 'lainnya', 'cerita'],
            gyn_repro: ['belum_pernah_hamil', 'ingin_hamil_lagi', 'haid_tidak_teratur', 'riwayat_keguguran',
                'konsultasi_hasil', 'lainnya', 'cerita'],
            gyn_special: ['perdarahan', 'haid_tidak_teratur', 'nyeri', 'keputihan', 'benjolan', 'pasca_operasi', 'konsultasi_kb',
                'skrining', 'menopause', 'lainnya', 'cerita']
        };

        test('the fetal anomaly scan complaint is read by the live queue estimate', () => {
            const { isScreeningLikely } = require('../../services/QueueCallEstimate');
            const scan = COMPLAINTS.obstetri.find(c => c.code === 'usg_skrining');
            expect(scan).toMatchObject({ label: 'Ingin USG skrining kelainan janin', questions: [] });
            expect(isScreeningLikely({ chiefComplaint: scan.sentence })).toBe(true);
            const pap = COMPLAINTS.gyn_special.find(c => c.code === 'skrining');
            expect(isScreeningLikely({ chiefComplaint: pap.sentence })).toBe(false);
        });

        test('"Kontrol setelah melahirkan": obstetri only, one text question, no danger, no scan minutes', () => {
            const { isScreeningLikely } = require('../../services/QueueCallEstimate');
            const item = COMPLAINTS.obstetri.find(c => c.code === catalog.POSTNATAL_COMPLAINT);
            expect(item).toEqual({
                code: 'pasca_salin', label: 'Kontrol setelah melahirkan',
                questions: [{ key: 'keluhan_pasca_salin', label: 'Apa keluhan Anda sekarang?', type: 'text', empty_label: 'Tidak ada' }],
                sentence: 'Kontrol setelah melahirkan, keluhan: {keluhan_pasca_salin}', erm_target: 'riwayat_kehamilan_saat_ini'
            });
            ['gyn_repro', 'gyn_special'].forEach(cat => expect(COMPLAINTS[cat].some(c => c.code === 'pasca_salin')).toBe(false));
            expect(isScreeningLikely({ chiefComplaint: item.label })).toBe(false);
            expect(isScreeningLikely({ chiefComplaint: item.sentence })).toBe(false);
        });

        test.each(CATEGORIES)('%s has exactly the ruled complaint codes', cat => {
            expect(COMPLAINTS[cat].map(c => c.code)).toEqual(CODES[cat]);
        });

        test.each(CATEGORIES)('%s: lainnya, cerita, unique question keys, shapes', cat => {
            const list = COMPLAINTS[cat];
            const lainnya = list.find(c => c.code === 'lainnya');
            expect(lainnya.questions).toHaveLength(1);
            expect(lainnya.questions[0]).toMatchObject({ key: 'lainnya_detail', type: 'text' });
            const cerita = list.find(c => c.code === 'cerita');
            expect(cerita.label).toBe('Ceritakan dengan kata-kata sendiri');
            expect(cerita.questions).toEqual([]);
            expect(list.some(c => c.code === 'kontrol_rutin')).toBe(cat === 'obstetri');

            const seen = new Map();
            list.forEach(c => {
                expect(ERM_TARGETS).toContain(c.erm_target);
                expect(typeof c.sentence).toBe('string');
                expect(c.sentence.length).toBeGreaterThan(0);
                c.questions.forEach(q => {
                    expect(TYPES).toContain(q.type);
                    // a shared question must be identical, so it is asked once
                    if (seen.has(q.key)) expect(q).toEqual(seen.get(q.key));
                    else seen.set(q.key, q);
                    expect({ code: c.code, key: q.key, ok: hasWayOut(q) }).toEqual({ code: c.code, key: q.key, ok: true });
                    (q.options || []).forEach(o => {
                        expect(typeof o.value).toBe('string');
                        expect(typeof o.label).toBe('string');
                    });
                });
                // every placeholder in the sentence is a question of this complaint
                const keys = c.questions.map(q => q.key);
                (c.sentence.match(/\{(\w+)\}/g) || []).forEach(p => {
                    expect(keys).toContain(p.slice(1, -1));
                });
            });
        });

        test('erm_target rules', () => {
            COMPLAINTS.obstetri.forEach(c => expect(c.erm_target).toBe('riwayat_kehamilan_saat_ini'));
            COMPLAINTS.gyn_special.forEach(c => expect(c.erm_target).toBe('keluhan_utama'));
            ['belum_pernah_hamil', 'ingin_hamil_lagi'].forEach(code =>
                expect(COMPLAINTS.gyn_repro.find(c => c.code === code).erm_target).toBe('catatan'));
            expect(COMPLAINTS.gyn_repro.find(c => c.code === 'lainnya').erm_target).toBe('keluhan_utama');
        });

        test('danger marks', () => {
            const gerak = COMPLAINTS.obstetri.find(c => c.code === 'gerakan_janin');
            expect(gerak.questions.some(q => q.danger_any === true)).toBe(true);
            const darah = COMPLAINTS.obstetri.find(c => c.code === 'perdarahan');
            const banyak = darah.questions.flatMap(q => q.options || []).find(o => o.value === 'banyak');
            expect(banyak.danger).toBe(true);
        });
    });

    test('migration creates the table with a unique appointment id', () => {
        const sql = fs.readFileSync(path.join(__dirname, '../../migrations/20261212_patient_pre_anamnesa.sql'), 'utf8');
        expect(sql).toContain('CREATE TABLE IF NOT EXISTS patient_pre_anamnesa');
        expect(sql).toContain('UNIQUE KEY uq_pre_anamnesa_appointment (appointment_id)');
        expect(sql).toContain('KEY idx_pre_anamnesa_patient (patient_id)');
        expect(sql).not.toMatch(/FOREIGN KEY/i);
        expect(sql).not.toMatch(/confirmed_known/);
    });
});
