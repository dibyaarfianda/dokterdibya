'use strict';

// Words of the visit forms (usg-obstetri.js) for the stored values.
// tests/unit/ResumeMatchesForms.test.js compares them with the form itself.
module.exports = {
    FETAL_LIE: { longitudinal: 'Membujur', transverse: 'Melintang', oblique: 'Oblique' },
    FETAL_PRESENTATION: { cephalic: 'Kepala', breech: 'Bokong', shoulder: 'Bahu/Punggung' },
    FETAL_GENDER: { male: 'Laki-laki', female: 'Perempuan', not_visible: 'Tidak tampak' },
    FETAL_COUNT: { not_visible: 'Belum Tampak', single: 'Tunggal', multiple: 'Kembar' },
    PLACENTA: { anterior: 'Anterior', posterior: 'Posterior', fundus: 'Fundus', lateral: 'Lateral' },
    IMPLANTATION: { intrauterine: 'Intrauterine', ectopic: 'Ectopic' },
    MEMBRANE_SWEEP: { successful: 'Berhasil', failed: 'Gagal' },
    CONTRACEPTION: {
        steril: 'Steril (Tubektomi Bilateral)',
        iud: 'Intra-Uterine Device (IUD)',
        iud_mirena: 'IUD Mirena (hormonal)',
        implant: 'Implant',
        injection: 'Suntik KB 3 bulan',
        pill: 'Pil KB',
        condom: 'Kondom',
        vasectomy: 'Vasektomi',
        none: 'Tanpa kontrasepsi (riwayat infertil)'
    }
};
