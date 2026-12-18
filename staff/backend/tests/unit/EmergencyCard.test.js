'use strict';

const { createEmergencyCard } = require('../../services/EmergencyCard');

const NOW = () => new Date(2026, 11, 18, 21, 40, 0); // 18 Dec 2026 local

function makeDb({ patient = { id: 'P1', full_name: 'Ny. Contoh', birth_date: '1996-03-14', allergy: null },
    pregnancies = [], visits = [], records = [], schedules = [], billingItems = [], intakes = [] } = {}) {
    const state = { sql: [], params: [] };
    async function query(sql, params = []) {
        state.sql.push(sql);
        state.params.push(params);
        // First: the schedule query also names sunday_clinic_records in its patient link.
        if (/FROM surgery_schedules/.test(sql)) {
            if (state.failSchedules) throw new Error('schedule down');
            const today = params[0];
            // Same conditions as the SQL must carry: done on or before today, or confirmed and already past.
            const wantsDone = /s\.status = 'completed' AND s\.surgery_date <= \?/.test(sql);
            const wantsPast = /s\.status = 'confirmed' AND s\.surgery_date < \?/.test(sql);
            return [schedules.filter((s) => (wantsDone && s.status === 'completed' && s.surgery_date <= today)
                || (wantsPast && s.status === 'confirmed' && s.surgery_date < today)).map((s) => ({ ...s }))];
        }
        if (/FROM sunday_clinic_billing_items/.test(sql)) {
            return [billingItems.filter((b) => b.mr_id === params[0] && (b.patient_id || 'P1') === params[1]).map((b) => ({ ...b }))];
        }
        if (/FROM patient_intake_submissions/.test(sql)) {
            if (state.failIntake) throw new Error('intake down');
            return [intakes.filter((i) => i.patient_id === params[0]).map((i) => ({ ...i, payload: JSON.stringify(i.payload) }))];
        }
        if (/FROM patients/.test(sql)) return [patient && patient.id === params[0] ? [{ ...patient }] : []];
        if (/FROM pregnancies/.test(sql)) return [pregnancies.map((p) => ({ ...p }))];
        if (/FROM sunday_clinic_records/.test(sql)) {
            // The fake applies the same conditions the SQL must carry, so a missing condition shows up as wrong data.
            const rows = visits.filter((v) => v.patient_id === params[0]
                && (!/status IN \('finalized','amended'\)/.test(sql) || ['finalized', 'amended'].includes(v.status))
                && (!/klinik_private/.test(sql) || (v.visit_location || 'klinik_private') === 'klinik_private'));
            return [rows.sort((a, b) => (a.visit_date < b.visit_date ? 1 : -1)).map((v) => ({ ...v }))];
        }
        if (/FROM medical_records/.test(sql)) {
            return [records.filter((r) => params[0].includes(r.mr_id) && (r.patient_id || 'P1') === params[1])
                .map((r) => ({ version: 1, id: 1, doctor_name: null, ...r, record_data: JSON.stringify(r.record_data) }))];
        }
        throw new Error('unexpected sql: ' + sql);
    }
    return { state, query };
}

const visit = (over) => ({ mr_id: 'DRD1', patient_id: 'P1', status: 'finalized', visit_location: 'klinik_private', mr_category: 'obstetri', pregnancy_id: null, visit_date: '2026-12-12', ...over });
const svc = (db, env = { EMERGENCY_CARD_LIVE: 'true' }, reviewAccounts) => createEmergencyCard({ db, env, now: NOW, reviewAccounts });
const line = (list, key) => list.find((l) => l.key === key);

describe('availability', () => {
    test('closed while the gate is not set', () => {
        expect(svc(makeDb(), {}).availability('P1')).toEqual({ available: false, reason: 'not_open_yet' });
        expect(svc(makeDb(), { EMERGENCY_CARD_LIVE: 'TRUE' }).availability('P1')).toEqual({ available: false, reason: 'not_open_yet' });
    });

    test('a pilot list limits it to those patients', () => {
        const env = { EMERGENCY_CARD_LIVE: 'true', EMERGENCY_CARD_PATIENTS: 'P1, P2' };
        expect(svc(makeDb(), env).availability('P2')).toEqual({ available: true });
        expect(svc(makeDb(), env).availability('P3')).toEqual({ available: false, reason: 'not_in_pilot' });
    });

    test('an empty pilot list means everyone', () => {
        expect(svc(makeDb(), { EMERGENCY_CARD_LIVE: 'true', EMERGENCY_CARD_PATIENTS: ' ' }).availability('P9')).toEqual({ available: true });
    });
});

describe('canShare', () => {
    test('a review account cannot create a link', async () => {
        const reviewAccounts = { isActiveReviewPatient: async (id) => id === 'P1' };
        expect(await svc(makeDb(), undefined, reviewAccounts).canShare('P1')).toBe(false);
        expect(await svc(makeDb(), undefined, reviewAccounts).canShare('P2')).toBe(true);
    });
});

describe('getCard', () => {
    test('an unknown patient has no card', async () => {
        expect(await svc(makeDb({ patient: null })).getCard('P1')).toBeNull();
    });

    test('a patient with no visit still gets a card', async () => {
        const card = await svc(makeDb()).getCard('P1');
        expect(card.patient).toMatchObject({ id: 'P1', name: 'Ny. Contoh', age_years: 30 });
        expect(card.warnings.map((l) => l.value)).toEqual(['Belum tercatat', 'Tidak ada yang tercatat di klinik']);
        expect(card.footer).toBeNull();
    });

    test('a Date birth date from the driver is read in local time', async () => {
        const db = makeDb({ patient: { id: 'P1', full_name: 'Ny. Contoh', birth_date: new Date(1996, 2, 14), allergy: null } });
        expect((await svc(db).getCard('P1')).patient.birth_date).toBe('1996-03-14');
    });

    test('only finalized Klinik Privat visits are read, always with the patient id', async () => {
        const db = makeDb({ visits: [visit()] });
        await svc(db).getCard('P1');
        const visitSql = db.state.sql.find((s) => /FROM sunday_clinic_records/.test(s));
        expect(visitSql).toMatch(/status IN \('finalized','amended'\)/);
        expect(visitSql).toMatch(/COALESCE\(visit_location, 'klinik_private'\) = 'klinik_private'/);
        const recordSql = db.state.sql.find((s) => /FROM medical_records/.test(s));
        expect(recordSql).toMatch(/patient_id = \?/);
    });

    test('a newer hospital visit and a draft visit are not used', async () => {
        const db = makeDb({
            visits: [
                visit({ mr_id: 'DRD1', visit_date: '2026-12-01' }),
                visit({ mr_id: 'DRD2', visit_date: '2026-12-10', visit_location: 'rsia_melinda' }),
                visit({ mr_id: 'DRD3', visit_date: '2026-12-15', status: 'draft' })
            ],
            records: [
                { mr_id: 'DRD1', record_type: 'planning', record_data: { terapi: 'Kalsium' }, doctor_name: 'dr. Dibya' },
                { mr_id: 'DRD2', record_type: 'planning', record_data: { terapi: 'Obat RS' } },
                { mr_id: 'DRD3', record_type: 'planning', record_data: { terapi: 'Obat draf' } }
            ]
        });
        const card = await svc(db).getCard('P1');
        expect(card.footer).toEqual({ visit_date: '2026-12-01', doctor: 'dr. Dibya' });
        expect(line(card.fields, 'medicines').value).toBe('Kalsium');
    });

    test('the newest version of a record wins', async () => {
        const db = makeDb({
            visits: [visit()],
            records: [
                { mr_id: 'DRD1', record_type: 'anamnesa', version: 1, id: 5, record_data: { alergi_obat: 'Lama' } },
                { mr_id: 'DRD1', record_type: 'anamnesa', version: 2, id: 9, record_data: { alergi_obat: 'Baru' } }
            ]
        });
        expect(line((await svc(db).getCard('P1')).warnings, 'drug_allergy').value).toBe('Baru');
    });

    test('a record of another patient with the same mr_id is not read', async () => {
        const db = makeDb({
            visits: [visit()],
            records: [{ mr_id: 'DRD1', patient_id: 'P2', record_type: 'anamnesa', record_data: { alergi_obat: 'Milik orang lain' } }]
        });
        expect(line((await svc(db).getCard('P1')).warnings, 'drug_allergy').value).toBe('Belum tercatat');
    });

    test('the anamnesa comes from the newest visit that has one; medicines only from the newest visit', async () => {
        const db = makeDb({
            visits: [visit({ mr_id: 'DRD2', visit_date: '2026-12-12' }), visit({ mr_id: 'DRD1', visit_date: '2026-07-03' })],
            records: [
                { mr_id: 'DRD1', record_type: 'anamnesa', record_data: { anamnesa: { alergi_obat: 'Amoksisilin' } } },
                { mr_id: 'DRD1', record_type: 'planning', record_data: { terapi: 'Obat lama' } }
            ]
        });
        const card = await svc(db).getCard('P1');
        expect(line(card.warnings, 'drug_allergy')).toMatchObject({ value: 'Amoksisilin', source: 'Anamnesa 3 Jul 2026' });
        expect(line(card.fields, 'medicines')).toBeUndefined();
    });

    test('the identity form allergy is used when no anamnesa has one', async () => {
        const db = makeDb({ patient: { id: 'P1', full_name: 'Ny. Contoh', birth_date: '1996-03-14', allergy: 'Makanan: udang\nObat: Sulfa' } });
        expect(line((await svc(db).getCard('P1')).warnings, 'drug_allergy')).toMatchObject({ value: 'Sulfa', source: 'Formulir identitas' });
    });

    test('pregnant: USG and vitals come from visits of the ongoing pregnancy', async () => {
        const db = makeDb({
            pregnancies: [{ id: 7, status: 'ongoing', hpht: '2026-05-11', hpl: '2027-02-15', sequence: 2 },
                { id: 3, status: 'ended', outcome: 'lahir_hidup', delivery_method: 'SC (Caesar)', ended_on: '2024-05-02', delivery_indication: 'letak sungsang', sequence: 1, babies: '[{"alive":true}]' }],
            visits: [visit({ mr_id: 'DRD9', visit_date: '2026-12-12', pregnancy_id: 7 }), visit({ mr_id: 'DRD2', visit_date: '2024-03-01', pregnancy_id: 3 })],
            records: [
                { mr_id: 'DRD9', record_type: 'usg', record_data: { current_trimester: 'third', trimester_3: { fetus_count: 'single', presentation: 'cephalic', efw: '1700' } } },
                { mr_id: 'DRD9', record_type: 'physical_exam', record_data: { tekanan_darah: '118/76', berat_badan: '64' } },
                { mr_id: 'DRD2', record_type: 'usg', record_data: { current_trimester: 'third', trimester_3: { fetus_count: 'single', presentation: 'breech', efw: '2500' } } }
            ]
        });
        const card = await svc(db).getCard('P1');
        expect(card.headline).toMatchObject({ big: '31 minggu 4 hari' });
        expect(card.headline.pairs).toContainEqual({ label: 'Gravida, para, abortus', value: 'G2 P1 A0' });
        expect(line(card.fields, 'presentation').value).toBe('Kepala');
        expect(line(card.fields, 'blood_pressure').value).toBe('118/76 mmHg');
        expect(line(card.warnings, 'operations').value).toBe('SC 1 kali, 2024, letak sungsang');
    });

    test('schedule operations: not-closed ones must be past; a caesarean already in the pregnancy history is not repeated', async () => {
        const db = makeDb({
            schedules: [
                { surgery_date: '2026-08-14', status: 'confirmed', op_code: 'LAP', op_name: 'Laparoscopy', op_name_id: 'Laparoskopi kistektomi', operation_type_other: null },
                { surgery_date: '2026-12-30', status: 'confirmed', op_code: 'KURET', op_name: 'Curettage', op_name_id: 'Kuret', operation_type_other: null },
                { surgery_date: '2026-09-01', status: 'planned', op_code: 'HT', op_name: 'Hysterectomy', op_name_id: 'Histerektomi', operation_type_other: null },
                { surgery_date: '2026-10-01', status: 'cancelled', op_code: 'HT', op_name: 'Hysterectomy', op_name_id: 'Histerektomi', operation_type_other: null },
                { surgery_date: '2024-05-02', status: 'confirmed', op_code: 'SC', op_name: 'Caesarean Section', op_name_id: 'Sectio Caesarea', operation_type_other: null }
            ],
            pregnancies: [{ id: 1, sequence: 1, status: 'ended', outcome: 'lahir_hidup', hpht: '2023-07-26', hpl: null, ended_on: '2024-05-02', delivery_method: 'SC (Caesar)', delivery_indication: null, babies: null }]
        });
        const card = await svc(db).getCard('P1');
        expect(line(card.warnings, 'operations')).toMatchObject({
            value: 'SC 1 kali, 2024; Laparoskopi kistektomi, 14 Agu 2026 (belum ditandai selesai)'
        });
        const sql = db.state.sql.find((s) => /FROM surgery_schedules/.test(s));
        expect(sql).toMatch(/s\.status = 'confirmed' AND s\.surgery_date < \?/);
        expect(db.state.params[db.state.sql.indexOf(sql)][0]).toBe('2026-12-18');
    });

    test('the system author of an automatic anamnesa is not shown as the doctor', async () => {
        const db = makeDb({
            visits: [visit()],
            records: [{ mr_id: 'DRD1', record_type: 'anamnesa', record_data: {}, doctor_name: 'sistem berdasarkan pilihan pasien' }]
        });
        expect((await svc(db).getCard('P1')).footer).toEqual({ visit_date: '2026-12-12', doctor: null });
    });

    test('broken record JSON does not break the card', async () => {
        const db = makeDb({ visits: [visit()] });
        const original = db.query;
        db.query = async (sql, params) => (/FROM medical_records/.test(sql)
            ? [[{ mr_id: 'DRD1', record_type: 'anamnesa', record_data: '{oops', version: 1, id: 1 }]]
            : original(sql, params));
        const card = await svc(db).getCard('P1');
        expect(line(card.warnings, 'drug_allergy').value).toBe('Belum tercatat');
    });
});

describe('fixes after the branch review', () => {
    const op = (over) => ({ surgery_date: '2026-08-14', status: 'completed', op_code: 'MIO', op_name: 'Myomectomy', op_name_id: 'Miomektomi', operation_type_other: null, ...over });

    test('an operation marked completed in the schedule is on the card', async () => {
        const card = await svc(makeDb({ schedules: [op()] })).getCard('P1');
        expect(line(card.warnings, 'operations')).toMatchObject({ value: 'Miomektomi, 14 Agu 2026', source: 'Jadwal operasi, selesai 14 Agu 2026' });
    });

    test('a completed operation dated today counts, a completed one dated tomorrow does not', async () => {
        const today = await svc(makeDb({ schedules: [op({ surgery_date: '2026-12-18' })] })).getCard('P1');
        expect(line(today.warnings, 'operations').value).toBe('Miomektomi, 18 Des 2026');
        const tomorrow = await svc(makeDb({ schedules: [op({ surgery_date: '2026-12-19' })] })).getCard('P1');
        expect(line(tomorrow.warnings, 'operations').value).toBe('Tidak ada yang tercatat di klinik');
    });

    test('a caesarean known only from the schedule is printed (pregnancy still open)', async () => {
        const db = makeDb({
            pregnancies: [{ id: 5, sequence: 1, status: 'ongoing', outcome: null, hpht: '2026-03-20', hpl: null, ended_on: null, delivery_method: null, delivery_indication: null, babies: null }],
            schedules: [op({ surgery_date: '2026-12-11', op_code: 'SC', op_name: 'Caesarean Section', op_name_id: 'Sectio Caesarea' })]
        });
        const card = await svc(db).getCard('P1');
        expect(line(card.warnings, 'operations')).toMatchObject({ value: 'Sectio Caesarea, 11 Des 2026', empty: false });
    });

    test('medicines of the last visit include what was prescribed through billing, then the typed text', async () => {
        const db = makeDb({
            visits: [visit({})],
            records: [{ mr_id: 'DRD1', record_type: 'planning', record_data: { terapi: 'Asam folat 1x1' } }],
            billingItems: [
                { mr_id: 'DRD1', item_name: 'Metildopa 250 mg', quantity: 30, item_data: JSON.stringify({ caraPakai: '3x1' }) },
                { mr_id: 'DRD1', item_name: 'Kalsium', quantity: 30, item_data: null },
                { mr_id: 'DRD1', patient_id: 'P9', item_name: 'OBAT PASIEN LAIN', quantity: 1, item_data: null }
            ]
        });
        const card = await svc(db).getCard('P1');
        expect(line(card.fields, 'medicines')).toMatchObject({ value: 'Metildopa 250 mg (3x1), Kalsium, Asam folat 1x1', source: 'Terapi 12 Des 2026' });
        const sql = db.state.sql.find((s) => /FROM sunday_clinic_billing_items/.test(s));
        expect(sql).toMatch(/b\.patient_id = \?/);
        expect(sql).toMatch(/item_type = 'obat'/);
    });

    test('a therapy saved as a list is read too', async () => {
        const db = makeDb({
            visits: [visit({})],
            records: [{ mr_id: 'DRD1', record_type: 'planning', record_data: { terapi: [{ item_name: 'Letrozole 2,5 mg' }, 'Asam folat'] } }]
        });
        expect(line((await svc(db).getCard('P1')).fields, 'medicines').value).toBe('Letrozole 2,5 mg, Asam folat');
    });

    test('an allergy left blank at the newest visit is taken from the earlier visit that has it', async () => {
        const db = makeDb({
            visits: [visit({}), visit({ mr_id: 'DRD0', visit_date: '2025-02-01' })],
            records: [
                { mr_id: 'DRD1', record_type: 'anamnesa', record_data: { alergi_obat: '-', keluhan_utama: 'kontrol' } },
                { mr_id: 'DRD0', record_type: 'anamnesa', record_data: { alergi_obat: 'Penisilin', detail_riwayat_penyakit: 'Asma' } }
            ]
        });
        const card = await svc(db).getCard('P1');
        expect(line(card.warnings, 'drug_allergy')).toMatchObject({ value: 'Penisilin', source: 'Anamnesa 1 Feb 2025' });
        expect(line(card.fields, 'history')).toMatchObject({ value: 'Asma', source: 'Anamnesa 1 Feb 2025' });
    });

    test('the newest written allergy wins over an older one', async () => {
        const db = makeDb({
            visits: [visit({}), visit({ mr_id: 'DRD0', visit_date: '2025-02-01' })],
            records: [
                { mr_id: 'DRD1', record_type: 'anamnesa', record_data: { alergi_obat: 'Tidak ada' } },
                { mr_id: 'DRD0', record_type: 'anamnesa', record_data: { alergi_obat: 'Penisilin' } }
            ]
        });
        expect(line((await svc(db).getCard('P1')).warnings, 'drug_allergy').value).toMatch(/^Tidak ada/);
    });

    test('blood group comes from the intake form when the anamnesa has none', async () => {
        const db = makeDb({ intakes: [{ patient_id: 'P1', payload: { blood_type: 'O', rhesus: 'positive' }, received_on: '2026-07-03' }] });
        expect(line((await svc(db).getCard('P1')).fields, 'blood_group')).toMatchObject({
            value: 'O, rhesus positif', source: 'Menurut pasien, formulir identitas 3 Jul 2026'
        });
    });

    test('a failing intake query leaves the blood group unrecorded and the card opens', async () => {
        const db = makeDb();
        db.state.failIntake = true;
        expect(line((await svc(db).getCard('P1')).fields, 'blood_group')).toMatchObject({ value: 'Belum tercatat', empty: true });
    });
});
