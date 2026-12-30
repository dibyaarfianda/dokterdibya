/* Aturan NIK pasien. Dipakai bersama oleh portal pasien dan backend. Tidak pernah mencatat NIK. */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.NikRules = api;
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';

    const ADULT_AGE = 17;
    const NO_NIK_REASONS = { wna: 'Warga negara asing', belum_terbit: 'NIK belum terbit' };
    const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

    /** Spaces and dots are only separators; everything else must be a digit. */
    function cleanNik(value) {
        return String(value == null ? '' : value).replace(/[\s.]/g, '');
    }

    function maskNik(nik) {
        const text = cleanNik(nik);
        return /^\d{16}$/.test(text) ? `${text.slice(0, 4)}********${text.slice(12)}` : null;
    }

    /** Full years on `todayYmd`, or null when a date is missing or impossible. */
    function ageOn(birthYmd, todayYmd) {
        const birth = YMD.exec(String(birthYmd || ''));
        const today = YMD.exec(String(todayYmd || ''));
        if (!birth || !today || birthYmd > todayYmd || Number(birth[2]) === 0 || Number(birth[3]) === 0) return null;
        const age = Number(today[1]) - Number(birth[1]);
        return `${today[2]}${today[3]}` < `${birth[2]}${birth[3]}` ? age - 1 : age;
    }

    /** Digits 7-12 are the birth date (DDMMYY; women: day + 40). null = cannot be compared. */
    function birthDateMatches(nik, birthYmd) {
        const text = cleanNik(nik);
        const birth = YMD.exec(String(birthYmd || ''));
        if (!/^\d{16}$/.test(text) || !birth) return null;
        const day = Number(text.slice(6, 8));
        return (day > 40 ? day - 40 : day) === Number(birth[3])
            && text.slice(8, 10) === birth[2]
            && text.slice(10, 12) === birth[1].slice(2);
    }

    function invalid(message, field) {
        return { valid: false, message, field, value: null };
    }

    /**
     * input: { nik, owner: 'self'|'mother'|'none', no_nik_reason }, context: { birthDate, today } as YYYY-MM-DD.
     * -> { valid, message, field, value: { nik, owner, no_nik_reason } }
     */
    function validateIdentity(input, context) {
        const data = input || {};
        const { birthDate, today } = context || {};
        const owner = data.owner || 'self';
        if (!['self', 'mother', 'none'].includes(owner)) return invalid('Pilihan pemilik NIK tidak valid.', 'nik');

        if (owner === 'none') {
            const reason = String(data.no_nik_reason || '');
            if (!Object.prototype.hasOwnProperty.call(NO_NIK_REASONS, reason)) {
                return invalid('Pilih alasan tidak memiliki NIK.', 'no_nik_reason');
            }
            return { valid: true, message: '', field: null, value: { nik: null, owner, no_nik_reason: reason } };
        }

        const nik = cleanNik(data.nik);
        if (!nik) return invalid('NIK wajib diisi. NIK ada di KTP dan Kartu Keluarga.', 'nik');
        if (!/^\d{16}$/.test(nik)) return invalid('NIK harus 16 angka. Periksa kembali.', 'nik');
        if (/^(\d)\1{15}$/.test(nik)) return invalid('NIK tidak valid. Periksa kembali.', 'nik');
        if (owner === 'mother') {
            const age = ageOn(birthDate, today);
            if (age === null || age >= ADULT_AGE) {
                return invalid(`NIK ibu hanya untuk pasien di bawah ${ADULT_AGE} tahun. Isi NIK Anda sendiri.`, 'nik');
            }
        }
        return { valid: true, message: '', field: null, value: { nik, owner, no_nik_reason: null } };
    }

    return { ADULT_AGE, NO_NIK_REASONS, cleanNik, maskNik, ageOn, birthDateMatches, validateIdentity };
});
