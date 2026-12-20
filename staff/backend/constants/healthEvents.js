'use strict';

// Kesehatan Saya stage 2. dr. Dibya approved every interval here on 20 Dec 2026 (implant 3 years for every type).
// While HEALTH_SCHEDULE_APPROVED is false no "berikutnya" line and no reminder is shown or sent.

const KINDS = ['skrining_serviks', 'kb_pasang', 'kb_kontrol', 'kb_lepas', 'hpv_dosis'];

const METHOD_LABELS = { pap: 'Pap smear', iva: 'IVA', hpv_dna: 'Tes HPV DNA', kolposkopi: 'Kolposkopi' };
const RESULT_LABELS = {
    normal: 'Normal',
    tidak_normal: 'Tidak normal',
    belum_keluar: 'Hasil belum keluar',
    tidak_tahu: 'Tidak tahu'
};
const DEVICE_LABELS = {
    iud_tembaga: 'IUD tembaga',
    iud_hormonal_52: 'IUD hormonal 52 mg',
    iud_hormonal_lain: 'IUD hormonal (lainnya)',
    implan_1: 'Implan 1 batang',
    implan_2: 'Implan 2 batang'
};
const DEVICE_LIFE_YEARS = { iud_tembaga: 10, iud_hormonal_52: 8, implan_1: 3, implan_2: 3 };
const SCREENING_YEARS = { pap: 3, iva: 3, hpv_dna: 5 };
const IUD_CHECK_MONTHS = 12;
const HPV_DOSE_MONTHS = { 2: [0, 6], 3: [0, 2, 6] };
const SAME_EVENT_DAYS = 30;
const HEALTH_SCHEDULE_APPROVED = true;

module.exports = {
    KINDS,
    METHOD_LABELS,
    RESULT_LABELS,
    DEVICE_LABELS,
    DEVICE_LIFE_YEARS,
    SCREENING_YEARS,
    IUD_CHECK_MONTHS,
    HPV_DOSE_MONTHS,
    SAME_EVENT_DAYS,
    HEALTH_SCHEDULE_APPROVED
};
