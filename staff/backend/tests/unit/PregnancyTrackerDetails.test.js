'use strict';

const { createPregnancyTrackerDetails, PregnancyTrackerDetailsError } = require('../../services/PregnancyTrackerDetails');

const NOW = () => new Date(2026, 11, 12, 10, 0, 0); // 12 Dec 2026 local
const settings = async () => ({});

const PREG = { id: 7, hpht: '2026-06-01', hpl: '2027-03-08', pre_pregnancy_weight_kg: '55.5' };

function visit(over) {
    return { mr_id: 'DRD1', patient_id: 'P1', pregnancy_id: 7, mr_category: 'obstetri', status: 'finalized', visit_date: '2026-09-01', ...over };
}

function makeDb({ pregnancy = PREG, visits = [], records = [], sunday = [], hospital = [], failBooking = false } = {}) {
    const state = { sql: [], params: [], updates: [] };
    async function query(sql, params = []) {
        state.sql.push(sql);
        state.params.push(params);
        if (/FROM pregnancies\s+WHERE patient_id = \?/.test(sql)) return [pregnancy ? [{ ...pregnancy }] : []];
        if (/FROM sunday_clinic_records/.test(sql)) {
            const [patientId, pregId, , hpht] = params;
            const rows = visits.filter((v) => v.patient_id === patientId
                && ['finalized', 'amended'].includes(v.status)
                && (v.pregnancy_id === pregId
                    || (v.pregnancy_id == null && v.mr_category === 'obstetri' && v.visit_date >= hpht)));
            return [rows.map((v) => ({ mr_id: v.mr_id, visit_date: v.visit_date }))];
        }
        if (/FROM medical_records/.test(sql)) return [records.filter((r) => params[0].includes(r.mr_id) && (!/patient_id = \?/.test(sql) || r.patient_id === undefined || r.patient_id === params[1]))];
        if (/FROM sunday_appointments/.test(sql)) { if (failBooking) throw new Error('boom'); return [sunday]; }
        if (/FROM appointments/.test(sql)) return [hospital];
        if (/^UPDATE pregnancies SET/.test(sql)) { state.updates.push({ sql, params }); return [{ affectedRows: 1 }]; }
        throw new Error('unexpected sql: ' + sql);
    }
    return { state, query };
}

const svc = (db) => createPregnancyTrackerDetails({ db, now: NOW, sessionSettings: settings });
const usgRec = (mr, trimesterKey, tri) => ({ mr_id: mr, record_type: 'usg', version: 1, record_data: JSON.stringify({ current_trimester: trimesterKey, [tri]: { efw: '1200 g', heart_rate: '140' } }) });

describe('getDetails', () => {
    test('returns null without an ongoing pregnancy', async () => {
        expect(await svc(makeDb({ pregnancy: null })).getDetails('P1')).toBeNull();
    });

    test('visits query keeps patient, status and pregnancy constraints', async () => {
        const db = makeDb();
        await svc(db).getDetails('P1');
        const i = db.state.sql.findIndex((s) => /FROM sunday_clinic_records/.test(s));
        expect(db.state.sql[i]).toContain("status IN ('finalized','amended')");
        expect(db.state.sql[i]).toContain('pregnancy_id IS NULL');
        expect(db.state.sql[i]).toContain("mr_category = 'obstetri'");
        expect(db.state.params[i]).toEqual(['P1', 7, 'P1', '2026-06-01']);
    });

    test('excludes unlinked visits before HPHT and visits of another pregnancy', async () => {
        const db = makeDb({
            visits: [
                visit({ mr_id: 'A', visit_date: '2026-09-01' }),
                visit({ mr_id: 'B', pregnancy_id: null, visit_date: '2026-05-01' }),
                visit({ mr_id: 'C', pregnancy_id: null, visit_date: '2026-08-01' }),
                visit({ mr_id: 'D', pregnancy_id: 3, visit_date: '2026-09-02' })
            ]
        });
        const r = await svc(db).getDetails('P1');
        expect(r.visits.map((v) => v.mr_id).sort()).toEqual(['A', 'C']);
        expect(r.visits[0].mr_id).toBe('A'); // newest first
    });

    test('ignores draft visits', async () => {
        const r = await svc(makeDb({ visits: [visit({ mr_id: 'A', status: 'draft' })] })).getDetails('P1');
        expect(r.visits).toEqual([]);
    });

    test('pre_pregnancy_weight_kg returned as number', async () => {
        const r = await svc(makeDb()).getDetails('P1');
        expect(r.pre_pregnancy_weight_kg).toBe(55.5);
        const r2 = await svc(makeDb({ pregnancy: { ...PREG, pre_pregnancy_weight_kg: null } })).getDetails('P1');
        expect(r2.pre_pregnancy_weight_kg).toBeNull();
    });

    test('builds latest_usg, growth, visits, vitals, usg_done from records', async () => {
        const db = makeDb({
            visits: [
                visit({ mr_id: 'V1', visit_date: '2026-07-01' }),
                visit({ mr_id: 'V2', visit_date: '2026-09-01' }),
                visit({ mr_id: 'V3', visit_date: '2026-11-01' })
            ],
            records: [
                usgRec('V1', 'first', 'trimester_1'),
                usgRec('V2', 'screening', 'screening'),
                usgRec('V3', 'third', 'trimester_3'),
                { mr_id: 'V2', record_type: 'physical_exam', version: 1, record_data: JSON.stringify({ berat_badan: '60,5', tekanan_darah: '120/80' }) },
                { mr_id: 'V3', record_type: 'physical_exam', version: 1, record_data: JSON.stringify({ tensi: '110/70' }) },
                { mr_id: 'V1', record_type: 'physical_exam', version: 1, record_data: JSON.stringify({}) }
            ]
        });
        const r = await svc(db).getDetails('P1');
        expect(r.ga_days).toBe(194); // 2026-06-01 -> 2026-12-12
        expect(r.trimester).toBe(2); // 27 wk 5 d
        expect(r.latest_usg.trimester_key).toBe('third');
        expect(r.growth.map((g) => g.date)).toEqual(['2026-09-01', '2026-11-01']);
        expect(r.growth[0]).toEqual({ date: '2026-09-01', ga_days: 92, efw_g: 1200 });
        expect(r.visits.map((v) => v.mr_id)).toEqual(['V3', 'V2', 'V1']);
        expect(r.visits[0].ga_label).toBe('21 mgg 6 hr');
        expect(r.vitals).toEqual([
            { date: '2026-11-01', weight_kg: null, bp: '110/70' },
            { date: '2026-09-01', weight_kg: 60.5, bp: '120/80' }
        ]);
        expect(r.usg_done).toEqual({ first: true, screening: true, third: true });
    });

    test('a USG with only a count is not latest and not done', async () => {
        const countOnly = { mr_id: 'V2', record_type: 'usg', version: 1, record_data: JSON.stringify({ current_trimester: 'second', trimester_2: { fetus_count: 'single' } }) };
        const older = { mr_id: 'V1', record_type: 'usg', version: 1, record_data: JSON.stringify({ current_trimester: 'second', trimester_2: { efw: '800' } }) };
        const r = await svc(makeDb({ visits: [visit({ mr_id: 'V1', visit_date: '2026-09-01' }), visit({ mr_id: 'V2', visit_date: '2026-11-01' })], records: [countOnly, older] })).getDetails('P1');
        expect(r.latest_usg.efw_g).toBe(800);
        expect(r.latest_usg.count).toBeNull();
    });

    test('usg_done.screening from a real screening object', async () => {
        const rec = (obj) => ({ mr_id: 'V1', record_type: 'usg', version: 1, record_data: JSON.stringify({ current_trimester: 'screening', screening: obj }) });
        const yes = await svc(makeDb({ visits: [visit({ mr_id: 'V1' })], records: [rec({ date: '2026-12-01', gender: '', checks: ['jantung'] })] })).getDetails('P1');
        expect(yes.usg_done.screening).toBe(true);
        const no = await svc(makeDb({ visits: [visit({ mr_id: 'V1' })], records: [rec({ date: '', gender: '', checks: [], fetus_count: 'single' })] })).getDetails('P1');
        expect(no.usg_done.screening).toBe(false);
    });

    test('ignores medical records of another patient with the same mr_id', async () => {
        const other = usgRec('V1', 'third', 'trimester_3');
        other.patient_id = 'P2';
        const r = await svc(makeDb({ visits: [visit({ mr_id: 'V1' })], records: [other] })).getDetails('P1');
        expect(r.latest_usg).toBeNull();
        expect(r.usg_done.third).toBe(false);
    });

    test('next_booking null when booking query throws', async () => {
        const r = await svc(makeDb({ failBooking: true })).getDetails('P1');
        expect(r.next_booking).toBeNull();
    });

    test('next_booking picks the earliest active booking', async () => {
        const r = await svc(makeDb({
            sunday: [{ date: '2026-12-20', status: 'confirmed', session: null, booking_source: 'walk_in' }]
        })).getDetails('P1');
        expect(r.next_booking.date).toBe('2026-12-20');
        expect(r.next_booking.is_walk_in).toBe(true);
    });
});

describe('setPreWeight', () => {
    test('stores 55.5 from "55,5"', async () => {
        const db = makeDb();
        expect(await svc(db).setPreWeight('P1', '55,5')).toEqual({ pre_pregnancy_weight_kg: 55.5 });
        expect(db.state.updates[0].params).toEqual([55.5, 7, 'P1']);
        expect(db.state.updates[0].sql).toContain("status = 'ongoing'");
    });

    test('rejects 25 and "abc" with 400', async () => {
        for (const bad of [25, 'abc']) {
            let err;
            try { await svc(makeDb()).setPreWeight('P1', bad); } catch (e) { err = e; }
            expect(err).toBeInstanceOf(PregnancyTrackerDetailsError);
            expect(err.status).toBe(400);
            expect(err.message).toBe('Berat sebelum hamil harus 30–200 kg.');
        }
    });

    test('404 without ongoing pregnancy', async () => {
        let err;
        try { await svc(makeDb({ pregnancy: null })).setPreWeight('P1', 55); } catch (e) { err = e; }
        expect(err.status).toBe(404);
        expect(err.message).toBe('Data kehamilan belum tersedia.');
    });
});
