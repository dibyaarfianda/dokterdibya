'use strict';

const { createPatientGynCards } = require('../../services/PatientGynCards');

const NOW = () => new Date(2026, 11, 19, 9, 0, 0); // 19 Dec 2026 local

function makeDb({
    patient = { id: 'P1', birth_date: '1996-03-14' },
    pregnancies = [], visits = [], records = [], bookings = [], cycles = [], surgeries = []
} = {}) {
    const state = { sql: [], params: [], failOn: null };
    async function query(sql, params = []) {
        state.sql.push(sql);
        state.params.push(params);
        if (state.failOn && state.failOn.test(sql)) throw new Error('db down');
        if (/FROM patients/.test(sql)) return [patient && patient.id === params[0] ? [{ birth_date: patient.birth_date }] : []];
        if (/FROM pregnancies/.test(sql)) return [pregnancies.filter((p) => (p.patient_id || 'P1') === params[0]).map((p) => ({ status: p.status, ended_on: p.ended_on || null, outcome: p.outcome || null }))];
        if (/FROM fertility_cycles/.test(sql)) return [cycles.filter((c) => (c.patient_id || 'P1') === params[0]).map((c) => ({ period_start_date: c.period_start_date }))];
        if (/FROM sunday_appointments/.test(sql)) {
            const wanted = /'confirmed'/.test(sql) && /'pending'/.test(sql) && /'pending_confirmation'/.test(sql);
            return [bookings.filter((b) => wanted && (b.patient_id || 'P1') === params[0] && b.appointment_date >= params[1]).map((b) => ({ appointment_date: b.appointment_date }))];
        }
        if (/FROM surgery_schedules/.test(sql)) {
            const done = /s\.status = 'completed'/.test(sql);
            const dates = surgeries.filter((x) => done && x.status === 'completed' && (x.patient_id || 'P1') === params[0] && x.surgery_date <= params[3])
                .map((x) => x.surgery_date).sort();
            return [[{ surgery_date: dates.length ? dates[dates.length - 1] : null }]];
        }
        if (/FROM sunday_clinic_records/.test(sql)) {
            const mine = visits.filter((v) => (v.patient_id || 'P1') === params[0]);
            if (/SELECT 1 AS seen/.test(sql)) {
                return [mine.filter((v) => v.visit_date >= params[1]).slice(0, 1).map(() => ({ seen: 1 }))];
            }
            if (/SELECT 1 AS found/.test(sql)) {
                return [mine.filter((v) => (v.visit_location || 'klinik_private') === 'klinik_private' && v.visit_date >= params[1]).slice(0, 1).map(() => ({ found: 1 }))];
            }
            const rows = mine.filter((v) => ['finalized', 'amended'].includes(v.status));
            return [rows.sort((a, b) => (a.visit_date < b.visit_date ? 1 : -1)).map((v) => ({
                mr_id: v.mr_id, mr_category: v.mr_category, visit_location: v.visit_location || 'klinik_private', visit_date: v.visit_date
            }))];
        }
        if (/FROM medical_records/.test(sql)) {
            return [records.filter((r) => params[0].includes(r.mr_id) && (r.patient_id || 'P1') === params[1] && params[2].includes(r.record_type))
                .map((r) => ({ version: 1, id: 1, ...r, record_data: JSON.stringify(r.record_data) }))];
        }
        throw new Error('unexpected sql: ' + sql);
    }
    return { state, query };
}

const visit = (over) => ({ mr_id: 'DRD1', patient_id: 'P1', status: 'finalized', visit_location: 'klinik_private', mr_category: 'gyn_repro', visit_date: '2026-12-01', ...over });
const rec = (mr_id, record_type, record_data, over) => ({ mr_id, record_type, record_data, ...over });
const svc = (db, env = { GYN_CARDS_LIVE: 'true' }, events = { listForPatient: async () => [] }) => createPatientGynCards({ db, env, now: NOW, events });

describe('availability', () => {
    test('closed while the gate is not set', () => {
        expect(svc(makeDb(), {}).availability('P1')).toEqual({ available: false, reason: 'not_open_yet' });
        expect(svc(makeDb(), { GYN_CARDS_LIVE: 'TRUE' }).availability('P1')).toEqual({ available: false, reason: 'not_open_yet' });
    });

    test('a pilot list limits it to those patients', () => {
        const env = { GYN_CARDS_LIVE: 'true', GYN_CARDS_PATIENTS: 'P1, P2' };
        expect(svc(makeDb(), env).availability('P2')).toEqual({ available: true });
        expect(svc(makeDb(), env).availability('P3')).toEqual({ available: false, reason: 'not_in_pilot' });
    });

    test('an empty pilot list means everyone', () => {
        expect(svc(makeDb(), { GYN_CARDS_LIVE: 'true', GYN_CARDS_PATIENTS: ' ' }).availability('P9')).toEqual({ available: true });
    });
});

describe('getCards', () => {
    test('an ongoing pregnancy gives exactly { available: false } and reads nothing else', async () => {
        const db = makeDb({ pregnancies: [{ status: 'ongoing' }, { status: 'ended', ended_on: '2020-01-01' }], visits: [visit()] });
        expect(await svc(db).getCards('P1')).toEqual({ available: false });
        expect(db.state.sql.some((s) => /medical_records|fertility_cycles|sunday_appointments/.test(s))).toBe(false);
    });

    test('a patient with no data gets the four keys, only the cycle invitation', async () => {
        const out = await svc(makeDb()).getCards('P1');
        expect(Object.keys(out).sort()).toEqual(['age_group', 'available', 'cycle', 'hpv', 'kb', 'kontrol', 'screening', 'usg']);
        expect(out).toMatchObject({ available: true, age_group: '20_39', kontrol: null, usg: { latest: null, history: [] } });
        expect(out.cycle).toMatchObject({ source: null, last_period: null, can_log: 'page' });
    });

    test('happy path: kontrol, cycle from her own log, newest USG entry', async () => {
        const db = makeDb({
            visits: [visit({ mr_id: 'DRD2', visit_date: '2026-12-01' }), visit({ mr_id: 'DRD1', visit_date: '2026-06-01' })],
            records: [
                rec('DRD2', 'planning', { kontrol_interval: '2_minggu', kontrol_date: '2027-01-09' }),
                rec('DRD2', 'anamnesa', { hpht: '2026-11-20', siklus_mens: '30', metode_kb: 'pil' }),
                rec('DRD2', 'usg', { uterus_length: '8', uterus_width: '5', uterus_depth: '4', kesan: 'Uterus normal' }),
                rec('DRD1', 'usg', { mioma: 'ada', kesan: 'Mioma kecil' })
            ],
            cycles: [{ period_start_date: '2026-11-04' }, { period_start_date: '2026-12-02' }]
        });
        const out = await svc(db).getCards('P1');
        expect(out.available).toBe(true);
        expect(out.age_group).toBe('20_39');
        expect(out.kontrol).toEqual({ date: '2027-01-09', state: 'upcoming', days: 21, booking_date: null });
        expect(out.cycle).toMatchObject({ source: 'patient', last_period: '2026-12-02', cycle_day: 18, average_days: 28, next_period: '2026-12-30', predict: true });
        expect(out.usg.latest).toMatchObject({ mr_id: 'DRD2', date: '2026-12-01', location_label: 'Klinik Privat', kesan: 'Uterus normal' });
        expect(out.usg.history.map((e) => e.mr_id)).toEqual(['DRD1']);
    });

    test('the clinic anamnesa is the cycle source when it is newer, with its visit date', async () => {
        const db = makeDb({
            visits: [visit({ mr_id: 'DRD2', visit_date: '2026-12-10' })],
            records: [rec('DRD2', 'anamnesa', { anamnesa: { hpht: '2026-12-05', siklus_mens: '30' } })],
            cycles: [{ period_start_date: '2026-11-04' }]
        });
        const out = await svc(db).getCards('P1');
        expect(out.cycle).toMatchObject({ source: 'clinic', source_date: '2026-12-10', last_period: '2026-12-05', predict: true });
    });

    test('the clinic cycle source is the newest gyn visit that HAS an anamnesa, not the newest gyn visit', async () => {
        const db = makeDb({
            visits: [visit({ mr_id: 'DRD3', visit_date: '2026-12-12' }), visit({ mr_id: 'DRD2', visit_date: '2026-12-05' })],
            records: [
                rec('DRD3', 'usg', { usg: {} }),
                rec('DRD2', 'anamnesa', { anamnesa: { hpht: '2026-12-01', siklus_mens: '28', metode_kb: 'suntik_3bln' } })
            ],
            cycles: [{ period_start_date: '2026-11-03' }, { period_start_date: '2026-10-06' }]
        });
        const out = await svc(db).getCards('P1');
        expect(out.cycle).toMatchObject({ source: 'clinic', source_date: '2026-12-05', last_period: '2026-12-01', predict: false, next_period: null });
    });

    test('the end of the newest ended pregnancy hides the cycle card for 6 months', async () => {
        const db = makeDb({ pregnancies: [{ status: 'ended', ended_on: '2020-02-01' }, { status: 'ended', ended_on: '2026-10-20' }] });
        expect((await svc(db).getCards('P1')).cycle).toBeNull();
    });

    test('birth date gives the age group; no birth date is treated as 20-39', async () => {
        expect((await svc(makeDb({ patient: { id: 'P1', birth_date: '2012-05-01' } })).getCards('P1')).age_group).toBe('10_19');
        expect((await svc(makeDb({ patient: { id: 'P1', birth_date: '1970-01-01' } })).getCards('P1')).age_group).toBe('50_plus');
        expect((await svc(makeDb({ patient: null })).getCards('P1')).age_group).toBe('20_39');
    });

    test('an active booking turns the kontrol state to booked; past bookings do not count', async () => {
        const base = { visits: [visit()], records: [rec('DRD1', 'planning', { kontrol_date: '2027-01-09' })] };
        const out = await svc(makeDb({ ...base, bookings: [{ appointment_date: '2027-01-08' }, { appointment_date: '2026-12-01' }] })).getCards('P1');
        expect(out.kontrol).toMatchObject({ state: 'booked', booking_date: '2027-01-08' });
        const none = await svc(makeDb({ ...base, bookings: [{ appointment_date: '2026-12-01' }] })).getCards('P1');
        expect(none.kontrol.state).toBe('upcoming');
    });

    test('an overdue kontrol shows, unless a Klinik Privat record was created since', async () => {
        const planning = rec('DRD1', 'planning', { kontrol_date: '2026-12-10' });
        const overdue = await svc(makeDb({ visits: [visit({ visit_date: '2026-11-20' })], records: [planning] })).getCards('P1');
        expect(overdue.kontrol).toMatchObject({ state: 'overdue', days: 9 });
        const unfinished = visit({ mr_id: 'DRD9', status: 'draft', visit_date: '2026-12-12', mr_category: 'obstetri' });
        const since = await svc(makeDb({ visits: [visit({ visit_date: '2026-11-20' }), unfinished], records: [planning] })).getCards('P1');
        expect(since.kontrol).toBeNull();
        const otherPlace = visit({ mr_id: 'DRD9', status: 'draft', visit_date: '2026-12-12', visit_location: 'rsia_melinda' });
        const ignored = await svc(makeDb({ visits: [visit({ visit_date: '2026-11-20' }), otherPlace], records: [planning] })).getCards('P1');
        expect(ignored.kontrol.state).toBe('overdue');
    });

    test('the kontrol comes from the newest Klinik Privat visit of any category', async () => {
        const db = makeDb({
            visits: [visit({ mr_id: 'DRD5', mr_category: 'obstetri', visit_date: '2026-12-15' }), visit({ mr_id: 'DRD1', visit_date: '2026-12-01' })],
            records: [rec('DRD5', 'planning', { kontrol_date: '2027-02-01' }), rec('DRD1', 'planning', { kontrol_date: '2027-01-09' })]
        });
        expect((await svc(db).getCards('P1')).kontrol.date).toBe('2027-02-01');
    });

    test('no kontrol card from an obstetri visit dated on or before the end of her pregnancy', async () => {
        const planning = rec('DRD5', 'planning', { kontrol_date: '2027-01-09' });
        const ended = (date) => [{ status: 'ended', ended_on: date }];
        const before = await svc(makeDb({ pregnancies: ended('2026-12-10'), visits: [visit({ mr_id: 'DRD5', mr_category: 'obstetri', visit_date: '2026-12-05' })], records: [planning] })).getCards('P1');
        // The doctor's date from before the end is dropped; from day 7 the neutral kontrol after the pregnancy takes its place.
        expect(before.kontrol).toMatchObject({ reason: 'lanjutan', date: '2027-01-21' });
        const sameDay = await svc(makeDb({ pregnancies: ended('2026-12-05'), visits: [visit({ mr_id: 'DRD5', mr_category: 'obstetri', visit_date: '2026-12-05' })], records: [planning] })).getCards('P1');
        expect(sameDay.kontrol).toMatchObject({ reason: 'lanjutan', date: '2027-01-16' });
        const after = await svc(makeDb({ pregnancies: ended('2026-12-01'), visits: [visit({ mr_id: 'DRD5', mr_category: 'obstetri', visit_date: '2026-12-05' })], records: [planning] })).getCards('P1');
        expect(after.kontrol).toMatchObject({ date: '2027-01-09', state: 'upcoming' });
        const gyn = await svc(makeDb({ pregnancies: ended('2026-12-10'), visits: [visit({ mr_id: 'DRD5', mr_category: 'gyn_repro', visit_date: '2026-12-05' })], records: [planning] })).getCards('P1');
        expect(gyn.kontrol).toMatchObject({ date: '2027-01-09' });
    });

    test('a hospital visit is a USG entry labelled with its place and never a kontrol source', async () => {
        const db = makeDb({
            visits: [visit({ mr_id: 'DRD7', visit_location: 'rsia_melinda', visit_date: '2026-12-05' })],
            records: [
                rec('DRD7', 'usg', { uterus_length: '7', kesan: 'Normal' }),
                rec('DRD7', 'planning', { kontrol_date: '2027-01-09' })
            ]
        });
        const out = await svc(db).getCards('P1');
        expect(out.kontrol).toBeNull();
        expect(out.usg.latest).toMatchObject({ mr_id: 'DRD7', location_label: 'RSIA Melinda' });
    });

    test('an obstetri visit is not a USG source', async () => {
        const db = makeDb({
            visits: [visit({ mr_category: 'obstetri' })],
            records: [rec('DRD1', 'usg', { uterus_length: '7', kesan: 'Normal' })]
        });
        expect((await svc(db).getCards('P1')).usg).toEqual({ latest: null, history: [] });
    });

    test('of two versions of one record the higher version is used', async () => {
        const db = makeDb({
            visits: [visit()],
            records: [
                rec('DRD1', 'usg', { kesan: 'Lama' }, { version: 1, id: 10 }),
                rec('DRD1', 'usg', { kesan: 'Baru' }, { version: 3, id: 5 }),
                rec('DRD1', 'usg', { kesan: 'Tengah' }, { version: 2, id: 99 })
            ]
        });
        expect((await svc(db).getCards('P1')).usg.latest.kesan).toBe('Baru');
    });

    test('every medical_records query is filtered by patient_id and never leaks a shared mr_id', async () => {
        const db = makeDb({
            visits: [visit()],
            records: [
                rec('DRD1', 'usg', { kesan: 'Milik P1' }),
                rec('DRD1', 'usg', { kesan: 'Milik orang lain' }, { patient_id: 'P2', version: 9 }),
                rec('DRD1', 'planning', { kontrol_date: '2027-03-01' }, { patient_id: 'P2' })
            ]
        });
        const out = await svc(db).getCards('P1');
        expect(out.usg.latest.kesan).toBe('Milik P1');
        expect(out.kontrol).toBeNull();
        const queries = db.state.sql.map((sql, i) => [sql, db.state.params[i]]).filter(([sql]) => /FROM medical_records/.test(sql));
        expect(queries.length).toBeGreaterThan(0);
        for (const [sql, params] of queries) {
            expect(sql).toMatch(/patient_id = \?/);
            expect(params).toContain('P1');
        }
    });

    test('every other query is also filtered by the patient id', async () => {
        const db = makeDb({ visits: [visit()], records: [rec('DRD1', 'planning', { kontrol_date: '2026-12-10' })] });
        await svc(db).getCards('P1');
        db.state.sql.forEach((sql, i) => {
            if (/FROM medical_records/.test(sql)) return; // checked above: its first parameter is the mr_id list
            expect(sql).toMatch(/(patient_id|\bid) = \?/);
            expect(db.state.params[i][0]).toBe('P1');
        });
    });

    test('a database error is not swallowed', async () => {
        const db = makeDb({ visits: [visit()] });
        db.state.failOn = /FROM sunday_clinic_records/;
        await expect(svc(db).getCards('P1')).rejects.toThrow('db down');
    });
});

describe('getCards: stage 2 health cards', () => {
    const ev = (over) => ({ id: 1, source: 'staff', kind: 'skrining_serviks', event_date: '2024-05-10', date_precision: 'day', detail: { method: 'pap', result: 'normal' }, ...over });

    test('events come from listForPatient with the patient id; the schedule is approved so the next date shows', async () => {
        const listForPatient = jest.fn(async () => [ev()]);
        const out = await svc(makeDb(), undefined, { listForPatient }).getCards('P1');
        expect(listForPatient).toHaveBeenCalledWith('P1');
        expect(out.screening).toBeTruthy();
        // Approved by dr. Dibya on 20 Dec 2026: a normal Pap smear is repeated after 3 years.
        expect(out.screening.next).toEqual({ date: '2027-05-10', state: 'upcoming' });
    });

    test('kb gets metodeKb from the newest gyn anamnesa; null when there is none', async () => {
        const events = { listForPatient: async () => [] };
        const withKb = makeDb({
            visits: [visit()],
            records: [rec('DRD1', 'anamnesa', { metode_kb: 'iud' })]
        });
        const out = await svc(withKb, undefined, events).getCards('P1');
        expect(out.kb).toMatchObject({ family: 'iud', missing_date: true });
        const none = await svc(makeDb(), undefined, events).getCards('P1');
        expect(none.kb).toBeNull();
    });

    test('a pregnant patient has no screening key and the events are never read', async () => {
        const listForPatient = jest.fn(async () => []);
        const out = await svc(makeDb({ pregnancies: [{ status: 'ongoing' }] }), undefined, { listForPatient }).getCards('P1');
        expect(out).toEqual({ available: false });
        expect(listForPatient).not.toHaveBeenCalled();
    });
});

describe('kontrol after a pregnancy ended or an operation (20 Dec 2026)', () => {
    // NOW is 19 Dec 2026.
    const ended = (over) => ({ status: 'ended', ended_on: '2026-12-01', outcome: 'lahir_hidup', ...over });

    test('a live birth 18 days ago with no visit since: pasca salin, due on day 42', async () => {
        const out = await svc(makeDb({ pregnancies: [ended()] })).getCards('P1');
        expect(out.kontrol).toEqual({ date: '2027-01-12', state: 'upcoming', days: 24, booking_date: null, reason: 'pasca_salin' });
    });

    test('any other end is the neutral kind', async () => {
        for (const outcome of ['abortus', 'lahir_mati', 'ektopik', 'unknown', null]) {
            const out = await svc(makeDb({ pregnancies: [ended({ outcome })] })).getCards('P1');
            expect(out.kontrol.reason).toBe('lanjutan');
        }
    });

    test('a visit of any hospital from day 3 removes it; an earlier one does not', async () => {
        const at = (visit_date, visit_location) => svc(makeDb({
            pregnancies: [ended()], visits: [visit({ status: 'draft', visit_date, visit_location, mr_category: 'obstetri' })]
        })).getCards('P1');
        expect((await at('2026-12-04', 'rsia_melinda')).kontrol).toBeNull();
        expect((await at('2026-12-03', 'rsia_melinda')).kontrol).toMatchObject({ reason: 'pasca_salin' });
    });

    test('a completed operation is due on day 14; other statuses are not read', async () => {
        const out = await svc(makeDb({ surgeries: [{ status: 'completed', surgery_date: '2026-12-08' }] })).getCards('P1');
        expect(out.kontrol).toEqual({ date: '2026-12-22', state: 'upcoming', days: 3, booking_date: null, reason: 'pasca_operasi' });
        const planned = await svc(makeDb({ surgeries: [{ status: 'confirmed', surgery_date: '2026-12-08' }] })).getCards('P1');
        expect(planned.kontrol).toBeNull();
        const other = await svc(makeDb({ surgeries: [{ status: 'completed', surgery_date: '2026-12-08', patient_id: 'P2' }] })).getCards('P1');
        expect(other.kontrol).toBeNull();
    });

    test('birth and caesarean on the same day: the operation wins; the later event wins otherwise', async () => {
        const same = await svc(makeDb({ pregnancies: [ended()], surgeries: [{ status: 'completed', surgery_date: '2026-12-01' }] })).getCards('P1');
        expect(same.kontrol).toMatchObject({ reason: 'pasca_operasi', state: 'overdue', days: 4 });
        const later = await svc(makeDb({ pregnancies: [ended({ ended_on: '2026-12-10' })], surgeries: [{ status: 'completed', surgery_date: '2026-11-01' }] })).getCards('P1');
        expect(later.kontrol).toMatchObject({ reason: 'pasca_salin', date: '2027-01-21' });
    });

    test('a doctor-set date on or after the event wins; an older one gives way', async () => {
        const withPlan = (kontrol_date) => svc(makeDb({
            surgeries: [{ status: 'completed', surgery_date: '2026-12-08' }],
            visits: [visit({ visit_date: '2026-11-20' })],
            records: [rec('DRD1', 'planning', { kontrol_interval: 'manual', kontrol_date })]
        })).getCards('P1');
        expect((await withPlan('2026-12-28')).kontrol).toEqual({ date: '2026-12-28', state: 'upcoming', days: 9, booking_date: null });
        expect((await withPlan('2026-12-05')).kontrol).toMatchObject({ reason: 'pasca_operasi', date: '2026-12-22' });
    });

    test('a booking marks it booked', async () => {
        const out = await svc(makeDb({ pregnancies: [ended()], bookings: [{ appointment_date: '2026-12-27' }] })).getCards('P1');
        expect(out.kontrol).toMatchObject({ reason: 'pasca_salin', state: 'booked', booking_date: '2026-12-27' });
    });
});
