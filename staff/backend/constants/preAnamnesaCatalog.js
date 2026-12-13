'use strict';

/**
 * Question catalog for the patient pre-visit anamnesa (spec 2026-12-12-patient-pre-anamnesa-design.md).
 * DRAFT wording: needs dr. Dibya's approval before patients see it.
 *
 * Conventions
 * - All keys are snake_case (CLAUDE.md section 16).
 * - Complaint `sentence` is a plain template. `{key}` is replaced by the patient's answer to the complaint
 *   question with that key (option label for choice/multi, free text for text, number for number). A
 *   placeholder whose question was not answered is dropped by the rules module, together with its
 *   neighbouring words up to the previous comma. Placeholders always name a question of the same complaint.
 * - A question key is unique per category. A question shared by two complaints is defined once (same object)
 *   and the patient is asked it once.
 * - `danger: true` on an option and `danger_any: true` on a question mark an answer that triggers the
 *   advisory (DANGER_ADVISORY). Advice only: nothing is blocked.
 * - Every choice/multi/yesno question has a way out; number questions have `unknown_label`, text questions
 *   have `empty_label` (stored as '-'), hpht has the "Lupa" choice (stored as 'lupa').
 * - `ask_if` (optional, on a baseline question) makes it dependent: `{ key, equals }`, `{ key, includes }`,
 *   `{ key, gt }`, `{ key, gte }`, `{ by_category: { <category>: condition } }` or `{ any: [keys], equals }` read the patient's answer (or the known value) of the parent
 *   question. The rules module only asks the question when the condition holds.
 * - `label_by_category` (optional) replaces `label` for the named categories.
 * - `skip_if_asked` (optional, on a complaint question) names a baseline question that asks the same thing:
 *   when that baseline question is shown in the same form, the complaint question is not asked.
 * - `erm` maps a baseline answer to the staff anamnesa form field (`obstetri` form or `gyn` form shared by
 *   gyn_repro and gyn_special); `format` names a converter in the rules module.
 */

const CATALOG_VERSION = 1;
const STORY_MAX = 10000;
// Complaint code "Kontrol setelah melahirkan": a birth sign for staff, and it opens the patient report.
const POSTNATAL_COMPLAINT = 'pasca_salin';
const CATEGORIES = ['obstetri', 'gyn_repro', 'gyn_special'];
const DANGER_ADVISORY = 'Keluhan ini sebaiknya tidak menunggu jadwal. Segera ke IGD rumah sakit terdekat atau hubungi klinik.';

const ALL = ['obstetri', 'gyn_repro', 'gyn_special'];
const GYN = ['gyn_repro', 'gyn_special'];

const opt = (value, label, danger) => (danger ? { value, label, danger: true } : { value, label });
const UNKNOWN = opt('tidak_tahu', 'Tidak tahu');
const NONE = opt('tidak_ada', 'Tidak ada');
const YES_NO = [opt('ya', 'Ya'), opt('tidak', 'Tidak')];
const YES_NO_UNKNOWN = [opt('ya', 'Ya'), opt('tidak', 'Tidak'), UNKNOWN];

const KB_OPTIONS = [
    opt('tidak_pernah', 'Tidak pernah'),
    opt('pil', 'Pil'),
    opt('suntik_1bln', 'Suntik 1 bulan'),
    opt('suntik_3bln', 'Suntik 3 bulan'),
    opt('implant', 'Implant'),
    opt('iud', 'IUD / spiral'),
    opt('kondom', 'Kondom'),
    opt('steril', 'Sterilisasi'),
    UNKNOWN
];

const num = (key, label, extra) => ({
    key, label, type: 'number', min: 0, max: 20, unknown_label: 'Tidak tahu', ...extra
});
const text = (key, label, extra) => ({ key, label, type: 'text', empty_label: 'Tidak ada', ...extra });

// ---------------------------------------------------------------------------------------------
// Baseline questions (spec section 6)
// ---------------------------------------------------------------------------------------------

const BASELINE = [
    {
        key: 'hpht', label: 'Hari pertama haid terakhir', type: 'date_or_unknown', unknown_label: 'Lupa',
        categories: ALL, group: 'haid',
        erm: { obstetri: { key: 'hpht', format: 'date' }, gyn: { key: 'hpht', format: 'date' } }
    },
    {
        key: 'usia_menarche', label: 'Usia berapa pertama kali haid?', type: 'number', min: 7, max: 20,
        unknown_label: 'Tidak tahu', categories: ALL, group: 'haid',
        erm: { obstetri: { key: 'usia_menarche', format: 'suffix_tahun' }, gyn: { key: 'usia_menarche', format: 'int' } }
    },
    {
        key: 'siklus_hari', label: 'Haid biasanya datang tiap berapa hari?', type: 'number', min: 10, max: 120,
        unknown_label: 'Tidak tahu', categories: ALL, group: 'haid',
        erm: { obstetri: { key: 'lama_siklus', format: 'suffix_hari' }, gyn: { key: 'siklus_mens', format: 'int' } }
    },
    {
        key: 'siklus_teratur', label: 'Apakah haid Anda teratur?', type: 'yesno', options: YES_NO,
        categories: ['obstetri'], group: 'haid',
        erm: { obstetri: { key: 'siklus_teratur', format: 'ya_tidak_cap' } }
    },
    {
        key: 'durasi_haid', label: 'Haid biasanya berlangsung berapa hari?', type: 'number', min: 1, max: 30,
        unknown_label: 'Tidak tahu', categories: GYN, group: 'haid',
        erm: { gyn: { key: 'durasi_mens', format: 'int' } }
    },
    {
        key: 'jumlah_haid', label: 'Bagaimana banyaknya darah haid?', type: 'choice',
        options: [opt('sedikit', 'Sedikit'), opt('normal', 'Normal'), opt('banyak', 'Banyak')],
        categories: GYN, group: 'haid',
        erm: { gyn: { key: 'jumlah_perdarahan', format: 'text' } }
    },
    {
        key: 'nyeri_haid', label: 'Apakah haid disertai nyeri?', type: 'choice',
        options: [opt('tidak_ada', 'Tidak ada'), opt('ringan', 'Ringan'), opt('berat', 'Berat')],
        categories: GYN, group: 'haid',
        erm: { gyn: { key: 'dismenore', format: 'text' } }
    },
    {
        // Obstetri counts the current pregnancy; gyn patients are not pregnant now (see kehamilan_sebelumnya ask_if).
        key: 'gravida', label: 'Sudah berapa kali hamil (termasuk yang sekarang)?', type: 'number', min: 0, max: 20,
        label_by_category: { gyn_repro: 'Berapa kali Anda pernah hamil?', gyn_special: 'Berapa kali Anda pernah hamil?' },
        unknown_label: 'Tidak tahu', categories: ALL, group: 'riwayat',
        erm: { obstetri: { key: 'gravida', format: 'int' }, gyn: { key: 'gravida', format: 'int' } }
    },
    {
        key: 'para', label: 'Berapa kali melahirkan?', type: 'number', min: 0, max: 20,
        unknown_label: 'Tidak tahu', categories: ALL, group: 'riwayat',
        erm: { obstetri: { key: 'para', format: 'int' }, gyn: { key: 'para', format: 'int' } }
    },
    {
        key: 'abortus', label: 'Berapa kali keguguran?', type: 'number', min: 0, max: 20,
        unknown_label: 'Tidak tahu', categories: ALL, group: 'riwayat',
        erm: { obstetri: { key: 'abortus', format: 'int' }, gyn: { key: 'abortus', format: 'int' } }
    },
    {
        key: 'anak_hidup', label: 'Berapa jumlah anak yang hidup?', type: 'number', min: 0, max: 20,
        unknown_label: 'Tidak tahu', categories: ALL, group: 'riwayat',
        erm: { obstetri: { key: 'anak_hidup', format: 'int' }, gyn: { key: 'anak_hidup', format: 'int' } }
    },
    {
        // Detail of each earlier pregnancy: only for patients without pregnancies rows (spec 8.3).
        key: 'kehamilan_sebelumnya', label: 'Ceritakan tiap kehamilan sebelumnya', type: 'pregnancy_list',
        // Obstetri gravida counts the current pregnancy (> 1); gyn gravida counts earlier ones (>= 1).
        categories: ALL, group: 'riwayat', erm: {},
        ask_if: {
            by_category: {
                obstetri: { key: 'gravida', gt: 1 },
                gyn_repro: { key: 'gravida', gte: 1 },
                gyn_special: { key: 'gravida', gte: 1 }
            }
        }
    },
    {
        key: 'ektopik', label: 'Pernah hamil di luar kandungan?', type: 'yesno', options: YES_NO,
        categories: ['obstetri'], group: 'riwayat',
        erm: { obstetri: { key: 'riwayat_ektopik', format: 'ya_tidak_cap' } }
    },
    {
        key: 'ektopik_ke', label: 'Pada kehamilan ke berapa?', type: 'number', min: 1, max: 20,
        unknown_label: 'Tidak tahu', categories: ['obstetri'], group: 'riwayat',
        ask_if: { key: 'ektopik', equals: 'ya' },
        erm: { obstetri: { key: 'ektopik_kehamilan_ke', format: 'int' } }
    },
    {
        key: 'cara_persalinan', label: 'Bagaimana cara persalinan terakhir?', type: 'choice',
        options: [
            opt('belum_pernah', 'Belum pernah melahirkan'), opt('normal', 'Normal'), opt('sesar', 'Sesar'),
            opt('vakum', 'Vakum / forceps'), UNKNOWN
        ],
        categories: GYN, group: 'riwayat',
        erm: { gyn: { key: 'cara_persalinan', format: 'text' } }
    },
    {
        key: 'kb', label: 'KB apa yang terakhir dipakai?', type: 'choice', options: KB_OPTIONS,
        categories: ALL, group: 'kb_alergi',
        erm: { obstetri: { key: 'metode_kb_terakhir', format: 'kb_label' }, gyn: { key: 'metode_kb', format: 'kb_code' } }
    },
    {
        key: 'kb_gagal', label: 'Pernah hamil saat sedang memakai KB?', type: 'yesno', options: YES_NO,
        categories: ALL, group: 'kb_alergi',
        erm: {
            obstetri: { key: 'kegagalan_kb', format: 'ya_tidak_cap' },
            gyn: { key: 'kegagalan_kb', format: 'ya_tidak_lower' }
        }
    },
    {
        key: 'kb_gagal_jenis', label: 'KB apa yang dipakai saat itu?', type: 'text', empty_label: 'Tidak ada',
        categories: ['obstetri'], group: 'kb_alergi', ask_if: { key: 'kb_gagal', equals: 'ya' },
        erm: { obstetri: { key: 'jenis_kb_gagal', format: 'text' } }
    },
    {
        key: 'alergi_obat', label: 'Apakah ada alergi obat?', type: 'text', empty_label: 'Tidak ada',
        categories: ALL, group: 'kb_alergi',
        erm: { obstetri: { key: 'alergi_obat', format: 'text' }, gyn: { key: 'alergi_obat', format: 'text' } }
    },
    {
        key: 'alergi_makanan', label: 'Apakah ada alergi makanan?', type: 'text', empty_label: 'Tidak ada',
        categories: ALL, group: 'kb_alergi',
        erm: { obstetri: { key: 'alergi_makanan', format: 'text' }, gyn: { key: 'alergi_makanan', format: 'text' } }
    },
    {
        key: 'alergi_lingkungan', label: 'Apakah ada alergi lain (debu, cuaca, bahan lain)?', type: 'text', empty_label: 'Tidak ada',
        categories: ALL, group: 'kb_alergi',
        erm: { obstetri: { key: 'alergi_lingkungan', format: 'text' }, gyn: { key: 'alergi_lingkungan', format: 'text' } }
    },
    {
        key: 'penyakit', label: 'Penyakit apa yang pernah atau sedang Anda derita?', type: 'multi',
        options: [
            opt('diabetes', 'Kencing manis (diabetes)'), opt('hipertensi', 'Tekanan darah tinggi'),
            opt('jantung', 'Penyakit jantung'), opt('asma', 'Asma'), opt('tiroid', 'Gangguan tiroid'),
            opt('anemia', 'Kurang darah'), opt('lainnya', 'Lainnya'), NONE, UNKNOWN
        ],
        categories: ['obstetri'], group: 'penyakit',
        erm: { obstetri: { key: 'detail_riwayat_penyakit', format: 'join_labels' } }
    },
    {
        key: 'penyakit_lain', label: 'Penyakit lain yang belum disebut', type: 'text', empty_label: 'Tidak ada',
        categories: ['obstetri'], group: 'penyakit', ask_if: { key: 'penyakit', includes: 'lainnya' },
        erm: { obstetri: { key: 'detail_riwayat_penyakit', format: 'text' } }
    },
    {
        key: 'keluarga', label: 'Penyakit apa yang ada di keluarga (orang tua, saudara)?', type: 'multi',
        options: [
            opt('diabetes', 'Kencing manis (diabetes)'), opt('hipertensi', 'Tekanan darah tinggi'),
            opt('kanker', 'Kanker'), opt('jantung', 'Penyakit jantung'), opt('lainnya', 'Lainnya'), NONE, UNKNOWN
        ],
        categories: ALL, group: 'penyakit',
        erm: { obstetri: { key: 'riwayat_keluarga', format: 'join_labels' }, gyn: { key: 'riwayat_keluarga', format: 'join_labels' } }
    },
    {
        key: 'keluarga_lain', label: 'Penyakit keluarga lain yang belum disebut', type: 'text', empty_label: 'Tidak ada',
        categories: ALL, group: 'penyakit', ask_if: { key: 'keluarga', includes: 'lainnya' },
        erm: { obstetri: { key: 'riwayat_keluarga', format: 'text' }, gyn: { key: 'riwayat_keluarga', format: 'text' } }
    },
    {
        key: 'riwayat_kista', label: 'Pernah didiagnosis kista?', type: 'yesno', options: YES_NO,
        categories: GYN, group: 'riwayat', erm: { gyn: { key: 'riwayat_kista', format: 'bool' } }
    },
    {
        key: 'riwayat_mioma', label: 'Pernah didiagnosis mioma?', type: 'yesno', options: YES_NO,
        categories: GYN, group: 'riwayat', erm: { gyn: { key: 'riwayat_mioma', format: 'bool' } }
    },
    {
        key: 'riwayat_endometriosis', label: 'Pernah didiagnosis endometriosis?', type: 'yesno', options: YES_NO,
        categories: GYN, group: 'riwayat', erm: { gyn: { key: 'riwayat_endometriosis', format: 'bool' } }
    },
    {
        key: 'riwayat_benjolan', label: 'Pernah ada benjolan di kandungan atau payudara?', type: 'yesno', options: YES_NO,
        categories: GYN, group: 'riwayat', erm: { gyn: { key: 'riwayat_benjolan', format: 'bool' } }
    },
    {
        key: 'penyakit_kandungan_lain', label: 'Penyakit kandungan lain yang pernah dialami', type: 'text', empty_label: 'Tidak ada',
        categories: GYN, group: 'riwayat', erm: { gyn: { key: 'penyakit_kandungan_lain', format: 'text' } }
    },
    {
        key: 'riwayat_perdarahan_hub', label: 'Pernah berdarah setelah berhubungan?', type: 'yesno', options: YES_NO,
        categories: GYN, group: 'riwayat', erm: { gyn: { key: 'riwayat_perdarahan_hub', format: 'bool' } }
    },
    {
        key: 'riwayat_keputihan', label: 'Sering mengalami keputihan?', type: 'yesno', options: YES_NO,
        categories: GYN, group: 'riwayat', erm: { gyn: { key: 'riwayat_keputihan', format: 'bool' } }
    },
    {
        key: 'riwayat_pengobatan_gyn', label: 'Pernah operasi atau pengobatan kandungan? Apa?', type: 'text', empty_label: 'Tidak ada',
        categories: GYN, group: 'riwayat', erm: { gyn: { key: 'riwayat_pengobatan_gyn', format: 'text' } }
    },
    {
        key: 'skrining_iva', label: 'Pernah periksa IVA?', type: 'yesno', options: YES_NO,
        categories: GYN, group: 'riwayat', erm: { gyn: { key: 'skrining_iva', format: 'bool' } }
    },
    {
        key: 'skrining_papsmear', label: 'Pernah periksa pap smear?', type: 'yesno', options: YES_NO,
        categories: GYN, group: 'riwayat', erm: { gyn: { key: 'skrining_papsmear', format: 'bool' } }
    },
    {
        key: 'skrining_kolposkopi', label: 'Pernah periksa kolposkopi?', type: 'yesno', options: YES_NO,
        categories: GYN, group: 'riwayat', erm: { gyn: { key: 'skrining_kolposkopi', format: 'bool' } }
    },
    {
        key: 'hasil_skrining', label: 'Apa hasil pemeriksaan tersebut?', type: 'text', empty_label: 'Tidak ada',
        categories: GYN, group: 'riwayat',
        ask_if: { any: ['skrining_iva', 'skrining_papsmear', 'skrining_kolposkopi'], equals: 'ya' },
        erm: { gyn: { key: 'hasil_skrining', format: 'text' } }
    }
];

// ---------------------------------------------------------------------------------------------
// Complaint follow-up questions (spec section 7). Shared objects are asked once per category.
// ---------------------------------------------------------------------------------------------

const SEJAK = {
    key: 'sejak', label: 'Sejak kapan?', type: 'choice',
    options: [
        opt('hari_ini', 'Mulai hari ini'), opt('1_3_hari', '1 sampai 3 hari'), opt('4_7_hari', '4 sampai 7 hari'),
        opt('lebih_seminggu', 'Lebih dari seminggu'), UNKNOWN
    ]
};
const WARNA_KEPUTIHAN = {
    key: 'warna_keputihan', label: 'Apa warna keputihan?', type: 'choice',
    options: [
        opt('bening', 'Bening'), opt('putih', 'Putih'), opt('kuning', 'Kuning'), opt('hijau', 'Kehijauan'),
        opt('kecoklatan', 'Kecoklatan'), UNKNOWN
    ]
};
const GATAL_BAU = {
    key: 'gatal_bau', label: 'Apakah disertai gatal atau bau?', type: 'multi',
    options: [opt('gatal', 'Gatal'), opt('bau', 'Berbau'), NONE]
};
const JARAK_HAID = {
    // Same question as the baseline cycle length: not asked when siklus_hari is asked in the same form.
    key: 'jarak_haid', label: 'Biasanya haid datang tiap berapa hari?', type: 'choice', skip_if_asked: 'siklus_hari',
    options: [
        opt('kurang_21', 'Kurang dari 21 hari'), opt('21_35', '21 sampai 35 hari'),
        opt('36_60', '36 sampai 60 hari'), opt('lebih_60', 'Lebih dari 60 hari'), UNKNOWN
    ]
};
const LAMA_MENCOBA = {
    key: 'lama_mencoba', label: 'Sudah berapa lama mencoba hamil?', type: 'choice',
    options: [
        opt('kurang_6_bulan', 'Kurang dari 6 bulan'), opt('6_12_bulan', '6 sampai 12 bulan'),
        opt('1_2_tahun', '1 sampai 2 tahun'), opt('lebih_2_tahun', 'Lebih dari 2 tahun'), UNKNOWN
    ]
};
const PERIKSA_PROMIL = {
    key: 'periksa_promil', label: 'Pernah periksa atau berobat program hamil?', type: 'yesno', options: YES_NO
};
const PERIKSA_PROMIL_APA = text('periksa_promil_apa', 'Pemeriksaan atau pengobatan apa?');

const COMPLAINTS = {
    obstetri: [
        { code: 'kontrol_rutin', label: 'Kontrol rutin, tidak ada keluhan', questions: [],
            sentence: 'Kontrol rutin, tidak ada keluhan', erm_target: 'riwayat_kehamilan_saat_ini' },
        // The sentence must keep the word "skrining": the live queue reads it from the
        // booking complaint to add the scan's extra minutes (QueueCallEstimate.isScreeningLikely).
        { code: 'usg_skrining', label: 'Ingin USG skrining kelainan janin', questions: [],
            sentence: 'Ingin USG skrining kelainan janin', erm_target: 'riwayat_kehamilan_saat_ini' },
        {
            code: POSTNATAL_COMPLAINT, label: 'Kontrol setelah melahirkan',
            questions: [text('keluhan_pasca_salin', 'Apa keluhan Anda sekarang?')],
            sentence: 'Kontrol setelah melahirkan, keluhan: {keluhan_pasca_salin}', erm_target: 'riwayat_kehamilan_saat_ini'
        },
        {
            code: 'mual_muntah', label: 'Mual / muntah',
            questions: [
                SEJAK,
                { key: 'frekuensi_muntah', label: 'Berapa kali muntah dalam sehari?', type: 'choice',
                    options: [opt('tidak_muntah', 'Tidak muntah'), opt('1_3_kali', '1 sampai 3 kali'),
                        opt('4_6_kali', '4 sampai 6 kali'), opt('lebih_6_kali', 'Lebih dari 6 kali'), UNKNOWN] },
                { key: 'bisa_makan_minum', label: 'Apakah masih bisa makan dan minum?', type: 'choice',
                    options: [opt('bisa', 'Masih bisa'), opt('sedikit', 'Hanya sedikit'),
                        opt('tidak_bisa', 'Tidak bisa sama sekali', true), UNKNOWN] }
            ],
            sentence: 'Mual muntah sejak {sejak}, muntah {frekuensi_muntah}, makan minum {bisa_makan_minum}',
            erm_target: 'riwayat_kehamilan_saat_ini'
        },
        {
            code: 'perdarahan', label: 'Perdarahan / flek',
            questions: [
                SEJAK,
                { key: 'jenis_darah', label: 'Berupa flek atau darah segar?', type: 'choice',
                    options: [opt('flek', 'Flek'), opt('darah_segar', 'Darah segar'), UNKNOWN] },
                { key: 'jumlah', label: 'Bagaimana banyaknya?', type: 'choice',
                    options: [opt('sedikit', 'Sedikit'), opt('sedang', 'Sedang'), opt('banyak', 'Banyak', true), UNKNOWN] },
                { key: 'nyeri_perut_ikut', label: 'Apakah disertai nyeri perut?', type: 'yesno', options: YES_NO }
            ],
            sentence: 'Perdarahan sejak {sejak}, berupa {jenis_darah}, jumlah {jumlah}, nyeri perut {nyeri_perut_ikut}',
            erm_target: 'riwayat_kehamilan_saat_ini'
        },
        {
            code: 'nyeri_perut', label: 'Nyeri perut / kencang-kencang',
            questions: [
                SEJAK,
                { key: 'pola_nyeri', label: 'Bagaimana nyerinya?', type: 'choice',
                    options: [opt('hilang_timbul', 'Hilang timbul'), opt('terus_menerus', 'Terus-menerus', true),
                        opt('teratur_makin_sering', 'Teratur dan makin sering', true), UNKNOWN] },
                { key: 'lokasi_nyeri', label: 'Di bagian mana?', type: 'choice',
                    options: [opt('perut_bawah', 'Perut bawah'), opt('perut_atas', 'Perut atas'), opt('pinggang', 'Pinggang'),
                        opt('seluruh_perut', 'Seluruh perut'), UNKNOWN] }
            ],
            sentence: 'Nyeri perut sejak {sejak}, pola {pola_nyeri}, di {lokasi_nyeri}',
            erm_target: 'riwayat_kehamilan_saat_ini'
        },
        {
            code: 'cairan', label: 'Keluar cairan dari jalan lahir',
            questions: [
                SEJAK,
                { key: 'jumlah_cairan', label: 'Merembes sedikit atau banyak?', type: 'choice',
                    options: [opt('merembes', 'Merembes sedikit'), opt('banyak', 'Banyak', true), UNKNOWN] },
                { key: 'warna_cairan', label: 'Apa warna cairannya?', type: 'choice',
                    options: [opt('bening', 'Bening'), opt('keruh', 'Keruh'), opt('kehijauan', 'Kehijauan'),
                        opt('kemerahan', 'Kemerahan'), UNKNOWN] }
            ],
            sentence: 'Keluar cairan sejak {sejak}, {jumlah_cairan}, warna {warna_cairan}',
            erm_target: 'riwayat_kehamilan_saat_ini'
        },
        {
            // Own key (not the shared `sejak`): every answer to this question raises the advisory.
            code: 'gerakan_janin', label: 'Gerakan janin terasa berkurang',
            questions: [
                { key: 'sejak_gerak', label: 'Sejak kapan gerakan janin terasa berkurang?', type: 'choice', danger_any: true,
                    options: SEJAK.options }
            ],
            sentence: 'Gerakan janin terasa berkurang sejak {sejak_gerak}',
            erm_target: 'riwayat_kehamilan_saat_ini'
        },
        {
            code: 'pusing_bengkak', label: 'Pusing / bengkak / pandangan kabur',
            questions: [
                { key: 'keluhan_pusing', label: 'Keluhan yang mana?', type: 'multi',
                    options: [opt('pusing', 'Pusing'), opt('bengkak', 'Bengkak'),
                        opt('pandangan_kabur', 'Pandangan kabur', true), opt('nyeri_kepala_hebat', 'Nyeri kepala hebat', true),
                        UNKNOWN] },
                SEJAK
            ],
            sentence: 'Keluhan {keluhan_pusing} sejak {sejak}',
            erm_target: 'riwayat_kehamilan_saat_ini'
        },
        {
            code: 'keputihan', label: 'Keputihan / gatal',
            questions: [SEJAK, WARNA_KEPUTIHAN, GATAL_BAU],
            sentence: 'Keputihan sejak {sejak}, warna {warna_keputihan}, {gatal_bau}',
            erm_target: 'riwayat_kehamilan_saat_ini'
        },
        {
            code: 'lainnya', label: 'Lainnya',
            questions: [text('lainnya_detail', 'Tuliskan keluhan Anda')],
            sentence: '{lainnya_detail}', erm_target: 'riwayat_kehamilan_saat_ini'
        },
        {
            code: 'cerita', label: 'Ceritakan dengan kata-kata sendiri', questions: [],
            sentence: 'Pasien menceritakan keluhannya dengan kata-kata sendiri', erm_target: 'riwayat_kehamilan_saat_ini'
        }
    ],

    gyn_repro: [
        {
            code: 'belum_pernah_hamil', label: 'Ingin hamil, belum pernah hamil',
            questions: [
                { key: 'lama_menikah', label: 'Sudah berapa lama menikah?', type: 'choice',
                    options: [opt('kurang_1_tahun', 'Kurang dari 1 tahun'), opt('1_2_tahun', '1 sampai 2 tahun'),
                        opt('3_5_tahun', '3 sampai 5 tahun'), opt('lebih_5_tahun', 'Lebih dari 5 tahun'), UNKNOWN] },
                LAMA_MENCOBA,
                PERIKSA_PROMIL,
                PERIKSA_PROMIL_APA,
                { key: 'pasangan_diperiksa', label: 'Apakah pasangan pernah diperiksa?', type: 'choice',
                    options: [opt('ya', 'Sudah'), opt('belum', 'Belum'), UNKNOWN] }
            ],
            sentence: 'Menikah {lama_menikah}, mencoba hamil {lama_mencoba}, periksa promil {periksa_promil} ({periksa_promil_apa}), pasangan diperiksa {pasangan_diperiksa}',
            erm_target: 'catatan'
        },
        {
            code: 'ingin_hamil_lagi', label: 'Ingin hamil lagi',
            questions: [LAMA_MENCOBA, PERIKSA_PROMIL, PERIKSA_PROMIL_APA],
            sentence: 'Ingin hamil lagi, mencoba {lama_mencoba}, periksa promil {periksa_promil} ({periksa_promil_apa})',
            erm_target: 'catatan'
        },
        {
            code: 'haid_tidak_teratur', label: 'Haid tidak teratur',
            questions: [SEJAK, JARAK_HAID],
            sentence: 'Haid tidak teratur sejak {sejak}, jarak antar haid {jarak_haid}',
            erm_target: 'keluhan_utama'
        },
        {
            code: 'riwayat_keguguran', label: 'Pernah keguguran, ingin periksa',
            questions: [
                num('jumlah_keguguran', 'Sudah berapa kali keguguran?', { min: 1 }),
                { key: 'keguguran_terakhir', label: 'Kapan keguguran terakhir?', type: 'choice',
                    options: [opt('kurang_6_bulan', 'Kurang dari 6 bulan lalu'), opt('6_12_bulan', '6 sampai 12 bulan lalu'),
                        opt('lebih_1_tahun', 'Lebih dari 1 tahun lalu'), UNKNOWN] }
            ],
            sentence: 'Pernah keguguran {jumlah_keguguran} kali, terakhir {keguguran_terakhir}',
            erm_target: 'keluhan_utama'
        },
        {
            code: 'konsultasi_hasil', label: 'Konsultasi hasil pemeriksaan',
            questions: [
                { key: 'hasil_apa', label: 'Hasil pemeriksaan apa?', type: 'multi',
                    options: [opt('usg', 'USG'), opt('lab', 'Laboratorium'), opt('sperma', 'Analisa sperma'),
                        opt('hsg', 'HSG'), opt('lainnya', 'Lainnya'), UNKNOWN] }
            ],
            sentence: 'Konsultasi hasil pemeriksaan {hasil_apa}',
            erm_target: 'keluhan_utama'
        },
        {
            code: 'lainnya', label: 'Lainnya',
            questions: [text('lainnya_detail', 'Tuliskan keluhan Anda')],
            sentence: '{lainnya_detail}', erm_target: 'keluhan_utama'
        },
        {
            code: 'cerita', label: 'Ceritakan dengan kata-kata sendiri', questions: [],
            sentence: 'Pasien menceritakan keluhannya dengan kata-kata sendiri', erm_target: 'keluhan_utama'
        }
    ],

    gyn_special: [
        {
            code: 'perdarahan', label: 'Perdarahan di luar haid',
            questions: [
                SEJAK,
                { key: 'jumlah', label: 'Bagaimana banyaknya?', type: 'choice',
                    options: [opt('sedikit', 'Sedikit (flek)'), opt('sedang', 'Sedang'), opt('banyak', 'Banyak'),
                        opt('banyak_lemas', 'Banyak, disertai lemas atau pusing', true), UNKNOWN] },
                { key: 'setelah_hubungan', label: 'Terjadi setelah berhubungan?', type: 'yesno', options: YES_NO }
            ],
            sentence: 'Perdarahan di luar haid sejak {sejak}, jumlah {jumlah}, setelah berhubungan {setelah_hubungan}',
            erm_target: 'keluhan_utama'
        },
        {
            code: 'haid_tidak_teratur', label: 'Haid tidak teratur / tidak haid',
            questions: [
                SEJAK, JARAK_HAID,
                { key: 'mungkin_hamil', label: 'Apakah mungkin sedang hamil?', type: 'choice',
                    options: [opt('ya', 'Mungkin'), opt('tidak', 'Tidak'), UNKNOWN] }
            ],
            sentence: 'Haid tidak teratur atau tidak haid sejak {sejak}, jarak antar haid {jarak_haid}, kemungkinan hamil {mungkin_hamil}',
            erm_target: 'keluhan_utama'
        },
        {
            code: 'nyeri', label: 'Nyeri haid / nyeri perut bawah',
            questions: [
                SEJAK,
                { key: 'nyeri_saat_haid_saja', label: 'Apakah nyeri hanya saat haid?', type: 'yesno', options: YES_NO },
                { key: 'gangguan_nyeri', label: 'Seberapa mengganggu nyerinya?', type: 'choice',
                    options: [opt('ringan', 'Ringan'), opt('sedang', 'Sedang, mengganggu aktivitas'),
                        opt('hebat_mendadak', 'Hebat dan mendadak', true), UNKNOWN] }
            ],
            sentence: 'Nyeri perut bawah atau nyeri haid sejak {sejak}, hanya saat haid {nyeri_saat_haid_saja}, tingkat nyeri {gangguan_nyeri}',
            erm_target: 'keluhan_utama'
        },
        {
            code: 'keputihan', label: 'Keputihan / gatal',
            questions: [SEJAK, WARNA_KEPUTIHAN, GATAL_BAU],
            sentence: 'Keputihan sejak {sejak}, warna {warna_keputihan}, {gatal_bau}',
            erm_target: 'keluhan_utama'
        },
        {
            code: 'benjolan', label: 'Benjolan',
            questions: [
                { key: 'lokasi_benjolan', label: 'Benjolan di mana?', type: 'choice',
                    options: [opt('payudara', 'Payudara'), opt('perut_bawah', 'Perut bawah'),
                        opt('kemaluan', 'Daerah kemaluan'), opt('lainnya', 'Tempat lain'), UNKNOWN] },
                SEJAK,
                { key: 'membesar', label: 'Apakah benjolan membesar?', type: 'choice',
                    options: [opt('ya', 'Ya'), opt('tidak', 'Tidak'), UNKNOWN] },
                { key: 'nyeri_benjolan', label: 'Apakah terasa nyeri?', type: 'yesno', options: YES_NO }
            ],
            sentence: 'Benjolan di {lokasi_benjolan} sejak {sejak}, membesar {membesar}, nyeri {nyeri_benjolan}',
            erm_target: 'keluhan_utama'
        },
        {
            code: 'pasca_operasi', label: 'Kontrol pasca operasi',
            questions: [
                { key: 'jenis_operasi', label: 'Operasi apa yang dijalani?', type: 'choice',
                    options: [opt('sesar', 'Caesar (SC)'), opt('miom_kista', 'Miom atau kista'),
                        opt('angkat_rahim', 'Angkat rahim'), opt('kuret', 'Kuret'), opt('steril', 'Steril'),
                        opt('lainnya', 'Lainnya'), UNKNOWN] },
                { key: 'waktu_operasi', label: 'Kapan operasinya?', type: 'choice',
                    options: [opt('kurang_1_minggu', 'Kurang dari 1 minggu lalu'), opt('1_2_minggu', '1 sampai 2 minggu lalu'),
                        opt('3_6_minggu', '3 sampai 6 minggu lalu'), opt('lebih_6_minggu', 'Lebih dari 6 minggu lalu'), UNKNOWN] },
                { key: 'keluhan_operasi', label: 'Apakah ada keluhan setelah operasi?', type: 'multi',
                    options: [opt('nyeri_ringan', 'Nyeri ringan di bekas operasi'), opt('luka_merah', 'Luka merah atau bengkak'),
                        opt('luka_nanah', 'Luka bernanah atau terbuka'), opt('demam', 'Demam'),
                        opt('nyeri_hebat', 'Nyeri hebat'), opt('perdarahan_banyak', 'Perdarahan banyak'), NONE] }
            ],
            sentence: 'Kontrol pasca operasi {jenis_operasi}, operasi {waktu_operasi}, keluhan {keluhan_operasi}',
            erm_target: 'keluhan_utama'
        },
        {
            code: 'konsultasi_kb', label: 'Konsultasi KB',
            questions: [
                { key: 'kb_sekarang', label: 'KB apa yang dipakai sekarang?', type: 'choice', options: KB_OPTIONS },
                { key: 'keinginan_kb', label: 'Apa yang ingin dilakukan?', type: 'choice',
                    options: [opt('pasang', 'Pasang KB'), opt('lepas', 'Lepas KB'), opt('ganti', 'Ganti KB'),
                        opt('keluhan', 'Ada keluhan dengan KB'), UNKNOWN] }
            ],
            sentence: 'Konsultasi KB, KB sekarang {kb_sekarang}, ingin {keinginan_kb}',
            erm_target: 'keluhan_utama'
        },
        {
            code: 'skrining', label: 'Skrining (pap smear / IVA)',
            questions: [
                { key: 'skrining_sebelumnya', label: 'Pernah periksa sebelumnya? Kapan?', type: 'choice',
                    options: [opt('belum_pernah', 'Belum pernah'), opt('kurang_1_tahun', 'Kurang dari 1 tahun lalu'),
                        opt('1_3_tahun', '1 sampai 3 tahun lalu'), opt('lebih_3_tahun', 'Lebih dari 3 tahun lalu'), UNKNOWN] }
            ],
            sentence: 'Ingin skrining pap smear atau IVA, pemeriksaan sebelumnya {skrining_sebelumnya}',
            erm_target: 'keluhan_utama'
        },
        {
            code: 'menopause', label: 'Keluhan menopause',
            questions: [
                // Same question as the baseline hpht: not asked when hpht is asked in the same form.
                { key: 'haid_terakhir_menopause', label: 'Kapan haid terakhir?', type: 'choice', skip_if_asked: 'hpht',
                    options: [opt('kurang_6_bulan', 'Kurang dari 6 bulan lalu'), opt('6_12_bulan', '6 sampai 12 bulan lalu'),
                        opt('lebih_1_tahun', 'Lebih dari 1 tahun lalu'), UNKNOWN] },
                { key: 'keluhan_menopause', label: 'Keluhan apa yang dirasakan?', type: 'multi',
                    options: [opt('hot_flush', 'Rasa panas mendadak'), opt('sulit_tidur', 'Sulit tidur'),
                        opt('vagina_kering', 'Vagina kering'), opt('mood', 'Mudah cemas atau berubah suasana hati'),
                        opt('nyeri_sendi', 'Nyeri sendi'), NONE] }
            ],
            sentence: 'Keluhan menopause, haid terakhir {haid_terakhir_menopause}, keluhan {keluhan_menopause}',
            erm_target: 'keluhan_utama'
        },
        {
            code: 'lainnya', label: 'Lainnya',
            questions: [text('lainnya_detail', 'Tuliskan keluhan Anda')],
            sentence: '{lainnya_detail}', erm_target: 'keluhan_utama'
        },
        {
            code: 'cerita', label: 'Ceritakan dengan kata-kata sendiri', questions: [],
            sentence: 'Pasien menceritakan keluhannya dengan kata-kata sendiri', erm_target: 'keluhan_utama'
        }
    ]
};

module.exports = { CATALOG_VERSION, CATEGORIES, BASELINE, COMPLAINTS, DANGER_ADVISORY, STORY_MAX, POSTNATAL_COMPLAINT };
