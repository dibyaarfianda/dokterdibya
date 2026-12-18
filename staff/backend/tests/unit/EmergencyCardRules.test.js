'use strict';

const { buildCard, allergyLine, isOld, OLD_AFTER_DAYS } = require('../../services/EmergencyCardRules');

const TODAY = '2026-12-18';
const PATIENT = { id: 'P2026000', full_name: 'Ny. Contoh Pasien', birth_date: '1996-03-14' };

function input(over = {}) {
    return {
        patient: PATIENT, ongoing: null, pregnancies: [], visit: null, anamnesa: null, identityAllergy: null,
        usg: null, exam: null, diagnosis: null, therapy: null, operations: [], ...over
    };
}

const line = (list, key) => list.find((l) => l.key === key);
const usgThird = (over = {}) => ({
    date: '2026-12-12',
    data: { current_trimester: 'third', trimester_3: { fetus_count: 'single', presentation: 'cephalic', placenta: 'posterior', amniotic_fluid: 'adequate', efw: '1700', ...over } }
});

describe('allergyLine', () => {
    test('prints what was written, with the anamnesa date', () => {
        expect(allergyLine('Amoksisilin, ruam', '2026-12-12')).toMatchObject({
            key: 'drug_allergy', label: 'Alergi obat', value: 'Amoksisilin, ruam', empty: false, source: 'Anamnesa 12 Des 2026', old: false
        });
    });

    test.each([['-'], ['  '], [null], [undefined], [''], ['--']])('%p means nobody recorded it', (raw) => {
        expect(allergyLine(raw, '2026-12-12')).toMatchObject({ value: 'Belum tercatat', empty: true, source: 'Tanyakan langsung ke pasien' });
    });

    test.each([['Tidak ada'], ['tidak'], ['Tdk ada'], [' TIDAK ADA. ']])('%p means none, with the date it was recorded', (raw) => {
        expect(allergyLine(raw, '2026-12-12')).toMatchObject({ value: 'Tidak ada', empty: false, source: 'Dicatat 12 Des 2026' });
    });

    test('"none" without a date is still unknown', () => {
        expect(allergyLine('Tidak ada', null)).toMatchObject({ value: 'Belum tercatat', empty: true });
    });
});

describe('isOld', () => {
    test('more than 183 days is old', () => {
        expect(OLD_AFTER_DAYS).toBe(183);
        expect(isOld('2026-06-18', TODAY)).toBe(false); // 183 days
        expect(isOld('2026-06-17', TODAY)).toBe(true);  // 184 days
        expect(isOld(null, TODAY)).toBe(false);
    });
});

describe('identity', () => {
    test('name, birth date and age in full years', () => {
        expect(buildCard(input(), TODAY).patient).toEqual({ id: 'P2026000', name: 'Ny. Contoh Pasien', birth_date: '1996-03-14', age_years: 30 });
    });

    test('age is one less before the birthday', () => {
        const card = buildCard(input({ patient: { ...PATIENT, birth_date: '1996-12-19' } }), TODAY);
        expect(card.patient.age_years).toBe(29);
    });

    test('a missing birth date gives no age', () => {
        const card = buildCard(input({ patient: { ...PATIENT, birth_date: null } }), TODAY);
        expect(card.patient).toMatchObject({ birth_date: null, age_years: null });
    });
});

describe('pregnant headline', () => {
    const pregnant = (ongoing, pregnancies = []) => buildCard(input({ ongoing, pregnancies: [...pregnancies, { status: 'ongoing' }] }), TODAY);

    test('usia kehamilan today, HPL and G P A', () => {
        const card = pregnant({ hpht: '2026-05-11', hpl: '2027-02-15' }, [{ status: 'ended', outcome: 'lahir_hidup' }]);
        expect(card.headline).toEqual({
            state: 'Sedang hamil, usia kehamilan hari ini', big: '31 minggu 4 hari', old: false,
            pairs: [{ label: 'HPL', value: '15 Feb 2027' }, { label: 'Gravida, para, abortus', value: 'G2 P1 A0' }]
        });
    });

    test('HPL decides the age when HPHT disagrees', () => {
        const card = pregnant({ hpht: '2026-04-01', hpl: '2027-02-15' });
        expect(card.headline.big).toBe('31 minggu 4 hari');
    });

    test('whole weeks print without days', () => {
        const card = pregnant({ hpht: null, hpl: '2027-02-19' }); // 280 - 63 = 217 days = 31 weeks
        expect(card.headline.big).toBe('31 minggu');
    });

    test.each([
        ['an HPHT in the future', { hpht: '2027-01-01', hpl: null }],
        ['an HPHT more than 45 weeks ago', { hpht: '2025-11-01', hpl: null }]
    ])('%s prints no age', (_name, ongoing) => {
        const card = pregnant(ongoing);
        expect(card.headline.state).toBe('Sedang hamil');
        expect(card.headline.big).toBeNull();
        expect(card.headline.pairs.map((p) => p.label)).toContain('HPL');
    });

    test('a pregnancy with no dates still says pregnant', () => {
        const card = pregnant({ hpht: null, hpl: null });
        expect(card.headline).toMatchObject({ state: 'Sedang hamil', big: null });
        expect(card.headline.pairs.map((p) => p.label)).toEqual(['Gravida, para, abortus']);
    });
});

describe('not pregnant headline', () => {
    test('newest diagnosis', () => {
        const card = buildCard(input({ diagnosis: { text: 'Infertilitas primer 3 tahun\nPCOS', date: '2026-12-09' } }), TODAY);
        expect(card.headline).toMatchObject({ state: 'Tidak ada kehamilan berjalan yang tercatat di klinik, diagnosis terakhir', big: 'Infertilitas primer 3 tahun, PCOS', old: false });
    });

    test('a diagnosis older than 183 days is marked old', () => {
        const card = buildCard(input({ diagnosis: { text: 'Mioma uteri', date: '2026-01-10' } }), TODAY);
        expect(card.headline.old).toBe(true);
    });

    test('haid terakhir and hari siklus only when recent', () => {
        const recent = buildCard(input({ anamnesa: { date: '2026-12-09', data: { hpht: '2026-12-07' } } }), TODAY);
        expect(recent.headline.pairs).toEqual([{ label: 'Haid terakhir', value: '7 Des 2026' }, { label: 'Hari siklus', value: 'Hari ke-12' }]);

        const stale = buildCard(input({ anamnesa: { date: '2026-09-01', data: { hpht: '2026-08-20' } } }), TODAY);
        expect(stale.headline.pairs).toEqual([]);
    });

    test('no diagnosis', () => {
        expect(buildCard(input(), TODAY).headline).toEqual({ state: 'Tidak ada kehamilan berjalan yang tercatat di klinik', big: null, old: false, pairs: [] });
    });
});

describe('a patient with no record at all', () => {
    const card = buildCard(input(), TODAY);

    test('the two warnings are always printed', () => {
        expect(card.warnings.map((l) => [l.label, l.value])).toEqual([
            ['Alergi obat', 'Belum tercatat'],
            ['Riwayat operasi', 'Tidak ada yang tercatat di klinik']
        ]);
        expect(line(card.warnings, 'operations')).toMatchObject({ empty: true, old: false });
    });

    test('only the blood group line is left, and there is no footer', () => {
        expect(card.fields.map((l) => [l.key, l.value, l.empty])).toEqual([['blood_group', 'Belum tercatat', true]]);
        expect(card.footer).toBeNull();
    });
});

describe('allergy source', () => {
    test('the anamnesa wins over the identity form', () => {
        const card = buildCard(input({ anamnesa: { date: '2026-12-12', data: { alergi_obat: 'Amoksisilin' } }, identityAllergy: 'Sulfa' }), TODAY);
        expect(line(card.warnings, 'drug_allergy')).toMatchObject({ value: 'Amoksisilin', source: 'Anamnesa 12 Des 2026' });
    });

    test('an empty anamnesa falls back to the identity form', () => {
        const card = buildCard(input({ anamnesa: { date: '2026-12-12', data: { alergi_obat: '-' } }, identityAllergy: 'Sulfa' }), TODAY);
        expect(line(card.warnings, 'drug_allergy')).toMatchObject({ value: 'Sulfa', source: 'Formulir identitas', empty: false });
    });

    test('an allergy recorded 3 years ago is not marked old', () => {
        const card = buildCard(input({ anamnesa: { date: '2023-11-01', data: { alergi_obat: 'Amoksisilin', golongan_darah: 'O' } } }), TODAY);
        expect(line(card.warnings, 'drug_allergy').old).toBe(false);
        expect(line(card.fields, 'blood_group').old).toBe(false);
    });
});

describe('operations', () => {
    const sc = (year, indication) => ({ status: 'ended', outcome: 'lahir_hidup', delivery_method: 'SC (Caesar)', ended_on: `${year}-05-02`, delivery_indication: indication });

    test('one earlier caesarean', () => {
        const card = buildCard(input({ pregnancies: [sc(2024, 'letak sungsang')] }), TODAY);
        expect(line(card.warnings, 'operations')).toMatchObject({ value: 'SC 1 kali, 2024, letak sungsang', empty: false, source: 'Riwayat kehamilan' });
    });

    test('two caesareans list both years and the newest indication', () => {
        const card = buildCard(input({ pregnancies: [sc(2021, 'CPD'), sc(2024, 'bekas SC')] }), TODAY);
        expect(line(card.warnings, 'operations').value).toBe('SC 2 kali, 2021 dan 2024, bekas SC');
    });

    test('a vaginal birth is not an operation', () => {
        const card = buildCard(input({ pregnancies: [{ status: 'ended', outcome: 'lahir_hidup', delivery_method: 'Normal', ended_on: '2024-05-02' }] }), TODAY);
        expect(line(card.warnings, 'operations').value).toBe('Tidak ada yang tercatat di klinik');
    });

    test('an operation from the schedule is joined and named as coming from the schedule', () => {
        const card = buildCard(input({
            pregnancies: [sc(2024, 'letak sungsang')],
            operations: [{ name: 'Laparoskopi kistektomi', date: '2026-08-14' }]
        }), TODAY);
        const ops = line(card.warnings, 'operations');
        expect(ops.value).toBe('SC 1 kali, 2024, letak sungsang; Laparoskopi kistektomi, 14 Agu 2026 (belum ditandai selesai)');
        expect(ops.source).toContain('Menurut jadwal operasi 14 Agu 2026');
    });

    test('a schedule operation alone', () => {
        const card = buildCard(input({ operations: [{ name: 'Laparoskopi kistektomi', date: '2026-08-14' }] }), TODAY);
        expect(line(card.warnings, 'operations')).toMatchObject({
            value: 'Laparoskopi kistektomi, 14 Agu 2026 (belum ditandai selesai)', source: 'Menurut jadwal operasi 14 Agu 2026'
        });
    });
});

describe('USG lines', () => {
    const pregnantWith = (usg, extra = {}) => buildCard(input({ ongoing: { hpht: null, hpl: '2027-02-15' }, pregnancies: [{ status: 'ongoing' }], usg, ...extra }), TODAY);

    test('words come from the form labels', () => {
        const card = pregnantWith(usgThird());
        expect(line(card.fields, 'fetus_count')).toMatchObject({ label: 'Jumlah janin', value: 'Tunggal', source: 'USG 12 Des 2026' });
        expect(line(card.fields, 'presentation')).toMatchObject({ label: 'Letak janin', value: 'Kepala' });
        expect(line(card.fields, 'placenta')).toMatchObject({ value: 'Posterior', wide: true });
        expect(line(card.fields, 'amniotic_fluid')).toMatchObject({ value: 'Cukup' });
    });

    test('twins are a warning, not a field', () => {
        const card = pregnantWith(usgThird({ fetus_count: 'multiple' }));
        expect(card.warnings.map((l) => [l.key, l.label, l.value])).toContainEqual(['twins', 'Jumlah janin', 'Kembar']);
        expect(line(card.fields, 'fetus_count')).toBeUndefined();
    });

    test('"single" with no measurement prints no fetus line', () => {
        const card = pregnantWith({ date: '2026-12-12', data: { current_trimester: 'third', trimester_3: { fetus_count: 'single' } } });
        expect(line(card.fields, 'fetus_count')).toBeUndefined();
        expect(line(card.warnings, 'twins')).toBeUndefined();
    });

    test('placenta previa is a warning', () => {
        const card = pregnantWith(usgThird({ placenta_previa: 'totalis' }));
        expect(line(card.warnings, 'placenta_previa')).toMatchObject({ label: 'Plasenta previa', value: 'totalis', source: 'USG 12 Des 2026' });
    });

    test.each([['-'], ['tidak'], ['Tidak ada'], ['']])('placenta previa %p is no warning', (text) => {
        const card = pregnantWith(usgThird({ placenta_previa: text }));
        expect(line(card.warnings, 'placenta_previa')).toBeUndefined();
    });

    test('an AFI number is printed in cm', () => {
        const card = pregnantWith(usgThird({ amniotic_fluid: 'afi', afi: '12' }));
        expect(line(card.fields, 'amniotic_fluid').value).toBe('AFI 12 cm');
    });

    test('the screening tab is read like a trimester', () => {
        const card = pregnantWith({ date: '2026-10-01', data: { current_trimester: 'screening', screening: { fetus_count: 'single', presentation: 'breech', bpd: '20' } } });
        expect(line(card.fields, 'presentation').value).toBe('Bokong');
    });

    test('a USG older than 183 days is marked old', () => {
        const card = pregnantWith({ ...usgThird(), date: '2026-05-20' });
        expect(line(card.fields, 'presentation').old).toBe(true);
    });

    test('a patient who is not pregnant gets no USG lines', () => {
        const card = buildCard(input({ usg: usgThird() }), TODAY);
        expect(line(card.fields, 'presentation')).toBeUndefined();
    });
});

describe('other fields', () => {
    const full = () => buildCard(input({
        ongoing: { hpht: null, hpl: '2027-02-15' }, pregnancies: [{ status: 'ongoing' }],
        visit: { date: '2026-12-12', doctor_name: 'dr. Dibya' },
        anamnesa: { date: '2026-07-03', data: { alergi_obat: 'Amoksisilin', golongan_darah: 'O', rhesus: 'positif', detail_riwayat_penyakit: 'Asma, terkontrol' } },
        usg: usgThird(),
        exam: { date: '2026-12-12', data: { tekanan_darah: '118/76', berat_badan: '64 kg' } },
        therapy: { date: '2026-12-12', text: 'Tablet tambah darah 1x1\nKalsium 1x1' }
    }), TODAY);

    test('order of the fields for a pregnant patient', () => {
        expect(full().fields.map((l) => l.key)).toEqual([
            'fetus_count', 'presentation', 'placenta', 'amniotic_fluid', 'blood_pressure', 'blood_group', 'weight', 'medicines', 'history'
        ]);
    });

    test('values and sources', () => {
        const f = full().fields;
        expect(line(f, 'blood_pressure')).toMatchObject({ label: 'Tensi terakhir', value: '118/76 mmHg', source: '12 Des 2026', old: false });
        expect(line(f, 'weight')).toMatchObject({ label: 'Berat terakhir', value: '64 kg' });
        expect(line(f, 'blood_group')).toMatchObject({ label: 'Golongan darah', value: 'O, rhesus positif', source: 'Anamnesa 3 Jul 2026' });
        expect(line(f, 'medicines')).toMatchObject({ label: 'Obat dari kunjungan terakhir', value: 'Tablet tambah darah 1x1, Kalsium 1x1', source: 'Terapi 12 Des 2026', wide: true });
        expect(line(f, 'history')).toMatchObject({ label: 'Riwayat penyakit', value: 'Asma, terkontrol', wide: true, old: false });
    });

    test('footer names the visit and the doctor', () => {
        expect(full().footer).toEqual({ visit_date: '2026-12-12', doctor: 'dr. Dibya' });
    });

    test('blood pressure from 200 days ago is old', () => {
        const card = buildCard(input({ exam: { date: '2026-06-01', data: { tensi: '110/70' } } }), TODAY);
        expect(line(card.fields, 'blood_pressure')).toMatchObject({ value: '110/70 mmHg', old: true });
    });

    test('English field names of the intake form are read too', () => {
        const card = buildCard(input({ anamnesa: { date: '2026-07-03', data: { blood_type: 'AB', rhesus_factor: 'negatif', riwayat_penyakit_dahulu: 'Hipertensi' } } }), TODAY);
        expect(line(card.fields, 'blood_group').value).toBe('AB, rhesus negatif');
        expect(line(card.fields, 'history').value).toBe('Hipertensi');
    });

    test('a "-" history and an unreadable blood pressure are left out', () => {
        const card = buildCard(input({
            anamnesa: { date: '2026-07-03', data: { detail_riwayat_penyakit: '-' } },
            exam: { date: '2026-12-12', data: { tekanan_darah: 'normal' } }
        }), TODAY);
        expect(card.fields.map((l) => l.key)).toEqual(['blood_group']);
    });

    test('not pregnant: medicines first', () => {
        const card = buildCard(input({
            therapy: { date: '2026-12-09', text: 'Letrozole 2,5 mg' },
            exam: { date: '2026-12-09', data: { tekanan_darah: '110/70' } }
        }), TODAY);
        expect(card.fields.map((l) => l.key)).toEqual(['medicines', 'blood_group', 'blood_pressure']);
    });

    test('very long medicine text is cut', () => {
        const card = buildCard(input({ therapy: { date: '2026-12-09', text: 'x'.repeat(900) } }), TODAY);
        const value = line(card.fields, 'medicines').value;
        expect(value.length).toBeLessThanOrEqual(301);
        expect(value.endsWith('…')).toBe(true);
    });

    test('values that are not text do not break the card', () => {
        const card = buildCard(input({
            anamnesa: { date: '2026-07-03', data: { alergi_obat: 42, golongan_darah: { a: 1 }, detail_riwayat_penyakit: ['x'] } },
            therapy: { date: '2026-12-09', text: null }, diagnosis: { text: 7, date: '2026-12-09' }
        }), TODAY);
        expect(line(card.warnings, 'drug_allergy').value).toBe('42');
        expect(line(card.fields, 'blood_group').value).toBe('Belum tercatat');
    });
});

describe('fixes after the branch review', () => {
    test('an operation marked done in the schedule is printed without a doubt mark', () => {
        const card = buildCard(input({ operations: [{ name: 'Miomektomi', date: '2026-08-14', done: true }] }), TODAY);
        expect(line(card.warnings, 'operations')).toMatchObject({
            value: 'Miomektomi, 14 Agu 2026', source: 'Jadwal operasi, selesai 14 Agu 2026', empty: false
        });
    });

    test('done and not-yet-closed operations together: only the open one carries the mark', () => {
        const card = buildCard(input({ operations: [
            { name: 'Miomektomi', date: '2025-03-02', done: true },
            { name: 'Laparoskopi', date: '2026-08-14', done: false }
        ] }), TODAY);
        const ops = line(card.warnings, 'operations');
        expect(ops.value).toBe('Miomektomi, 2 Mar 2025; Laparoskopi, 14 Agu 2026 (belum ditandai selesai)');
        expect(ops.source).toBe('Menurut jadwal operasi 14 Agu 2026');
    });

    test('an allergy written at an earlier visit carries the date of that visit', () => {
        const card = buildCard(input({
            anamnesa: { date: '2026-12-12', data: { alergi_obat: 'Penisilin' }, fieldDates: { alergi_obat: '2025-02-01' } }
        }), TODAY);
        expect(line(card.warnings, 'drug_allergy')).toMatchObject({ value: 'Penisilin', source: 'Anamnesa 1 Feb 2025', old: false });
    });

    test('blood group from the intake form is printed as told by the patient', () => {
        const card = buildCard(input({ intake: { blood_type: 'o', rhesus: 'positive', date: '2026-07-03' } }), TODAY);
        expect(line(card.fields, 'blood_group')).toMatchObject({
            value: 'O, rhesus positif', empty: false, source: 'Menurut pasien, formulir identitas 3 Jul 2026'
        });
    });

    test.each([['unknown'], [''], [null], ['X']])('intake blood group %p is not a blood group', (value) => {
        const card = buildCard(input({ intake: { blood_type: value, rhesus: 'unknown', date: '2026-07-03' } }), TODAY);
        expect(line(card.fields, 'blood_group')).toMatchObject({ value: 'Belum tercatat', empty: true });
    });

    test('an unknown rhesus is left out, an English one is translated', () => {
        expect(line(buildCard(input({ intake: { blood_type: 'AB', rhesus: 'unknown', date: '2026-07-03' } }), TODAY).fields, 'blood_group').value).toBe('AB');
        const card = buildCard(input({ anamnesa: { date: '2026-12-12', data: { golongan_darah: 'B', rhesus: 'negative' } } }), TODAY);
        expect(line(card.fields, 'blood_group')).toMatchObject({ value: 'B, rhesus negatif', source: 'Anamnesa 12 Des 2026' });
    });

    test('the anamnesa blood group wins over the intake form', () => {
        const card = buildCard(input({
            anamnesa: { date: '2026-12-12', data: { golongan_darah: 'A' } },
            intake: { blood_type: 'O', rhesus: 'positive', date: '2026-07-03' }
        }), TODAY);
        expect(line(card.fields, 'blood_group').value).toBe('A');
    });
});
