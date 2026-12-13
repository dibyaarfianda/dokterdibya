'use strict';

const fs = require('fs');
const path = require('path');
const { createPreAnamnesaService, PreAnamnesaError } = require('../../services/PreAnamnesaService');
const { loadKnown } = require('../../services/PreAnamnesaKnown');

const NOW = new Date('2026-12-12T10:00:00+07:00');
const P1 = 'P2026001';

function fakeDb(seed = {}) {
    const state = {
        bookings: [], pre: [], records: [], medical: [], patients: [], pregnancies: [], log: [], nextId: 1,
        ...seed
    };
    const db = {
        state,
        async query(sqlText, params = []) {
            const sql = sqlText.replace(/\s+/g, ' ').trim();
            state.log.push(sql);
            if (/^SELECT id, patient_id, appointment_date, consultation_category, chief_complaint, status, booking_source FROM sunday_appointments WHERE id = \?/.test(sql)) {
                return [state.bookings.filter(b => b.id === params[0])];
            }
            if (/^UPDATE sunday_appointments SET chief_complaint = \? WHERE id = \? AND chief_complaint = \?/.test(sql)) {
                const row = state.bookings.find(b => b.id === params[1] && b.chief_complaint === params[2]);
                if (row) row.chief_complaint = params[0];
                return [{ affectedRows: row ? 1 : 0 }];
            }
            if (/^SELECT \* FROM patient_pre_anamnesa WHERE appointment_id = \? LIMIT 1/.test(sql)) {
                return [state.pre.filter(r => r.appointment_id === params[0]).slice(0, 1)];
            }
            if (/^SELECT id FROM sunday_clinic_records WHERE appointment_id = \? LIMIT 1/.test(sql)) {
                return [state.records.filter(r => r.appointment_id === params[0]).slice(0, 1)];
            }
            if (/^INSERT INTO patient_pre_anamnesa \(patient_id, appointment_id, category, complaints, answers, story, danger_flags, progress_done, progress_total, catalog_version\)/.test(sql)) {
                const [patient_id, appointment_id, category, complaints, answers, story, danger_flags, progress_done, progress_total, catalog_version] = params;
                const existing = state.pre.find(r => r.appointment_id === appointment_id);
                const data = { category, complaints, answers, story, danger_flags, progress_done, progress_total, catalog_version };
                if (existing) Object.assign(existing, data);
                else state.pre.push({ id: state.nextId++, patient_id, appointment_id, status: 'draft', submitted_at: null, reminder_sent_at: null, reviewed_by: null, reviewed_at: null, ...data });
                return [{ affectedRows: 1 }];
            }
            if (/^UPDATE patient_pre_anamnesa SET status = 'submitted', submitted_at = COALESCE\(submitted_at, NOW\(\)\)/.test(sql)) {
                const row = state.pre.find(r => r.appointment_id === params[params.length - 1]);
                row.status = 'submitted';
                if (!row.submitted_at) row.submitted_at = `2026-12-12 10:0${state.nextId++}:00`;
                return [{ affectedRows: 1 }];
            }
            if (/^UPDATE patient_pre_anamnesa SET reviewed_by = \?, reviewed_at = NOW\(\) WHERE id = \? AND reviewed_at IS NULL/.test(sql)) {
                const row = state.pre.find(r => r.id === params[1]);
                if (row && !row.reviewed_at) { row.reviewed_by = params[0]; row.reviewed_at = 'now'; return [{ affectedRows: 1 }]; }
                return [{ affectedRows: 0 }];
            }
            if (/^SELECT appointment_id, danger_flags FROM patient_pre_anamnesa WHERE status = 'submitted' AND appointment_id IN \(\?\)/.test(sql)) {
                return [state.pre.filter(r => r.status === 'submitted' && params[0].includes(r.appointment_id))];
            }
            if (/^INSERT INTO patient_pre_anamnesa \(patient_id, appointment_id, category, status, reminder_sent_at\)/.test(sql)) {
                const existing = state.pre.find(r => r.appointment_id === params[1]);
                if (existing) existing.reminder_sent_at = 'now';
                else state.pre.push({ id: state.nextId++, patient_id: params[0], appointment_id: params[1], category: params[2], status: 'draft', reminder_sent_at: 'now', submitted_at: null });
                return [{ affectedRows: 1 }];
            }
            if (/FROM sunday_appointments a WHERE a\.patient_id = \? AND a\.booking_source = 'portal'/.test(sql)) {
                const [pid, today] = params;
                const rows = state.bookings
                    .filter(b => b.patient_id === pid && b.booking_source === 'portal'
                        && (!/a\.status = 'confirmed'/.test(sql) || b.status === 'confirmed') && String(b.appointment_date) >= today)
                    .filter(b => !state.pre.some(p => p.appointment_id === b.id && p.status === 'submitted'))
                    .filter(b => !state.records.some(r => r.appointment_id === b.id))
                    .sort((a, b) => String(a.appointment_date).localeCompare(String(b.appointment_date)) || a.id - b.id)
                    .slice(0, 1).map(b => ({ appointment_id: b.id }));
                return [rows];
            }
            if (/FROM sunday_appointments a WHERE a\.appointment_date = DATE_ADD\(CURDATE\(\), INTERVAL 1 DAY\)/.test(sql)) {
                return [state.reminderRows || []];
            }
            if (/^SELECT record_data, created_at FROM medical_records WHERE patient_id = \? AND record_type = 'anamnesa'( AND \(mr_id IS NULL OR mr_id <> \?\))? ORDER BY created_at DESC LIMIT 1/.test(sql)) {
                return [state.medical.filter(m => m.patient_id === params[0] && (params.length < 2 || m.mr_id !== params[1])).slice(0, 1)];
            }
            if (/^SELECT allergy FROM patients WHERE id = \? LIMIT 1/.test(sql)) {
                return [state.patients.filter(p => p.id === params[0]).slice(0, 1)];
            }
            if (/^SELECT COUNT\(\*\) AS total FROM pregnancies WHERE patient_id = \?/.test(sql)) {
                return [[{ total: state.pregnancies.filter(p => p.patient_id === params[0]).length }]];
            }
            if (/FROM pregnancies WHERE patient_id IN \(\?\)/.test(sql)) {
                return [state.pregnancies.filter(p => params[0].includes(p.patient_id))];
            }
            if (/^SELECT id, pregnancy_id, note FROM pregnancy_outcomes WHERE voided_at IS NULL/.test(sql)) return [[]];
            throw new Error(`Unexpected SQL: ${sql}`);
        }
    };
    return db;
}

const LIVE = { PRE_ANAMNESA_LIVE: 'true' };
const booking = (over = {}) => ({
    id: 10, patient_id: P1, appointment_date: '2026-12-13', consultation_category: 'obstetri',
    chief_complaint: 'kontrol', status: 'confirmed', booking_source: 'portal', ...over
});
const service = (db, env = LIVE) => createPreAnamnesaService({ db, env, now: () => NOW });
const rejects = async (promise, code, status) => {
    let err;
    try { await promise; } catch (e) { err = e; }
    expect(err).toBeInstanceOf(PreAnamnesaError);
    expect(err.code).toBe(code);
    if (status) expect(err.status).toBe(status);
    return err;
};

describe('rollout gate', () => {
    test('off when PRE_ANAMNESA_LIVE is unset', async () => {
        const s = service(fakeDb(), {});
        expect((await s.availability(P1)).available).toBe(false);
    });
    test('pilot list limits the rollout', async () => {
        const s = service(fakeDb(), { PRE_ANAMNESA_LIVE: 'true', PRE_ANAMNESA_PATIENTS: 'P1,P2' });
        expect((await s.availability('P3')).available).toBe(false);
        expect((await s.availability('P1')).available).toBe(true);
    });
});

describe('booking rules', () => {
    test('another patient booking is NOT_FOUND', async () => {
        const s = service(fakeDb({ bookings: [booking({ patient_id: 'P9' })] }));
        await rejects(s.getForPatient(P1, 10), 'NOT_FOUND', 404);
        await rejects(s.getForPatient(P1, 999), 'NOT_FOUND', 404);
    });
    test('cancelled booking is inactive and cannot be saved', async () => {
        const s = service(fakeDb({ bookings: [booking({ status: 'cancelled' })] }));
        expect((await s.getForPatient(P1, 10)).active).toBe(false);
        await rejects(s.save(P1, 10, { complaints: ['kontrol_rutin'] }), 'INACTIVE', 409);
    });
    test('booking dated yesterday is inactive; today is active', async () => {
        const past = service(fakeDb({ bookings: [booking({ appointment_date: '2026-12-11' })] }));
        expect((await past.getForPatient(P1, 10)).active).toBe(false);
        const today = service(fakeDb({ bookings: [booking({ appointment_date: '2026-12-12' })] }));
        expect((await today.getForPatient(P1, 10)).active).toBe(true);
    });
    test('gate off: save and submit are NOT_AVAILABLE', async () => {
        const s = service(fakeDb({ bookings: [booking()] }), {});
        await rejects(s.save(P1, 10, {}), 'NOT_AVAILABLE', 403);
        await rejects(s.submit(P1, 10), 'NOT_AVAILABLE', 403);
    });
    test('clinic record present: locked, save and submit refused', async () => {
        const s = service(fakeDb({ bookings: [booking()], records: [{ id: 1, appointment_id: 10 }] }));
        expect((await s.getForPatient(P1, 10)).locked).toBe(true);
        await rejects(s.save(P1, 10, { complaints: ['kontrol_rutin'] }), 'LOCKED', 409);
        await rejects(s.submit(P1, 10), 'LOCKED', 409);
    });
    test('walk-in flag in the booking block', async () => {
        const s = service(fakeDb({ bookings: [booking({ booking_source: 'walk_in' })] }));
        expect((await s.getForPatient(P1, 10)).booking.is_walk_in).toBe(true);
    });
});

describe('save and submit', () => {
    test('submit with no complaint is INCOMPLETE naming complaints', async () => {
        const s = service(fakeDb({ bookings: [booking()] }));
        const err = await rejects(s.submit(P1, 10), 'INCOMPLETE', 400);
        expect(err.message).toBe('Masih ada pertanyaan yang belum dijawab.');
        expect(err.missing).toContain('complaints');
    });
    test('an unanswered shown question is named', async () => {
        const s = service(fakeDb({ bookings: [booking()] }));
        await s.save(P1, 10, { complaints: ['kontrol_rutin'], answers: {} });
        const err = await rejects(s.submit(P1, 10), 'INCOMPLETE', 400);
        expect(err.missing.length).toBeGreaterThan(0);
        expect(err.missing).not.toContain('complaints');
    });
    test('complete answers submit; second submit keeps the first submitted_at', async () => {
        const db = fakeDb({ bookings: [booking()] });
        const s = service(db);
        const first = await s.save(P1, 10, { complaints: ['kontrol_rutin'] });
        const answers = {};
        first.questions.forEach(q => {
            if (q.type === 'yesno') answers[q.key] = 'tidak';
            else if (q.type === 'choice' || q.type === 'multi') {
                const o = q.options.find(x => ['tidak_ada', 'tidak_tahu'].includes(x.value)) || q.options[0];
                answers[q.key] = q.type === 'multi' ? [o.value] : o.value;
            } else if (q.type === 'number') answers[q.key] = q.min === undefined ? 1 : q.min;
            else if (q.type === 'text') answers[q.key] = '-';
            else if (q.type === 'date_or_unknown') answers[q.key] = 'lupa';
            else if (q.type === 'pregnancy_list') answers[q.key] = [];
        });
        // dependent questions appear once their parents are answered; iterate until stable
        let state = await s.save(P1, 10, { complaints: ['kontrol_rutin'], answers });
        for (let i = 0; i < 4 && state.missing.length; i++) {
            state.questions.forEach(q => {
                if (answers[q.key] !== undefined) return;
                if (q.type === 'yesno') answers[q.key] = 'tidak';
                else if (q.type === 'choice' || q.type === 'multi') {
                    const o = q.options.find(x => ['tidak_ada', 'tidak_tahu'].includes(x.value)) || q.options[0];
                    answers[q.key] = q.type === 'multi' ? [o.value] : o.value;
                } else if (q.type === 'number') answers[q.key] = q.min === undefined ? 1 : q.min;
                else if (q.type === 'text') answers[q.key] = '-';
                else if (q.type === 'date_or_unknown') answers[q.key] = 'lupa';
                else if (q.type === 'pregnancy_list') answers[q.key] = [];
            });
            state = await s.save(P1, 10, { complaints: ['kontrol_rutin'], answers });
        }
        expect(state.missing).toEqual([]);
        expect(state.status).toBe('draft');
        const sub = await s.submit(P1, 10);
        expect(sub.status).toBe('submitted');
        const firstAt = db.state.pre[0].submitted_at;
        expect(firstAt).toBeTruthy();
        await s.submit(P1, 10);
        expect(db.state.pre[0].submitted_at).toBe(firstAt);
        // editing after submit keeps the status
        const edited = await s.save(P1, 10, { complaints: ['kontrol_rutin'], answers });
        expect(edited.status).toBe('submitted');
    });
    test('hpht after today is dropped, not thrown', async () => {
        const s = service(fakeDb({ bookings: [booking({ consultation_category: 'gyn_repro' })] }));
        const out = await s.save(P1, 10, { complaints: ['lainnya'], answers: { hpht: '2026-12-20' } });
        expect(out.answers.hpht).toBeUndefined();
        const ok = await s.save(P1, 10, { complaints: ['lainnya'], answers: { hpht: '2026-12-01' } });
        expect(ok.answers.hpht).toBe('2026-12-01');
    });
});

describe('booking complaint comes from the form when none was typed', () => {
    const known = { medical: [{ patient_id: P1, mr_id: 'DRD1', record_data: '{}', created_at: 'x' }] };
    const form = story => ({ complaints: ['cerita'], answers: { hpht: '2026-11-01' }, story });

    test("'-' is filled at submit, follows later edits, and is not shown back as typed", async () => {
        const db = fakeDb({ bookings: [booking({ chief_complaint: '-' })], ...known });
        const s = service(db);
        const draft = await s.save(P1, 10, form('Perut terasa kencang sejak pagi'));
        expect(draft.booking.chief_complaint).toBeNull();
        expect(db.state.bookings[0].chief_complaint).toBe('-');
        expect(draft.missing).toEqual([]);
        const sent = await s.submit(P1, 10);
        expect(db.state.bookings[0].chief_complaint).toBe('Perut terasa kencang sejak pagi');
        expect(sent.booking.chief_complaint).toBeNull();
        const edited = await s.save(P1, 10, form('Perut kencang dan pusing'));
        expect(db.state.bookings[0].chief_complaint).toBe('Perut kencang dan pusing');
        expect(edited.booking.chief_complaint).toBeNull();
    });

    test('a typed complaint is never replaced', async () => {
        const db = fakeDb({ bookings: [booking({ chief_complaint: 'Kontrol rutin' })], ...known });
        const s = service(db);
        await s.save(P1, 10, form('Perut terasa kencang sejak pagi'));
        const sent = await s.submit(P1, 10);
        expect(db.state.bookings[0].chief_complaint).toBe('Kontrol rutin');
        expect(sent.booking.chief_complaint).toBe('Kontrol rutin');
    });
});

describe('pendingFor', () => {
    test('portal booking tomorrow, nothing sent', async () => {
        const s = service(fakeDb({ bookings: [booking()] }));
        expect(await s.pendingFor(P1)).toEqual({ appointment_id: 10 });
    });
    test('not mandatory before the patient confirms attendance', async () => {
        for (const status of ['pending', 'pending_confirmation']) {
            expect(await service(fakeDb({ bookings: [booking({ status })] })).pendingFor(P1)).toBeNull();
        }
        expect(await service(fakeDb({ bookings: [booking({ status: 'confirmed' })] })).pendingFor(P1)).toEqual({ appointment_id: 10 });
    });
    test('submitted, clinic record, walk-in only: null', async () => {
        expect(await service(fakeDb({ bookings: [booking()], pre: [{ id: 1, appointment_id: 10, status: 'submitted' }] })).pendingFor(P1)).toBeNull();
        expect(await service(fakeDb({ bookings: [booking()], records: [{ appointment_id: 10 }] })).pendingFor(P1)).toBeNull();
        expect(await service(fakeDb({ bookings: [booking({ booking_source: 'walk_in' })] })).pendingFor(P1)).toBeNull();
    });
    test('gate off: null and no booking query', async () => {
        const db = fakeDb({ bookings: [booking()] });
        expect(await service(db, {}).pendingFor(P1)).toBeNull();
        expect(db.state.log.filter(l => /sunday_appointments/.test(l))).toHaveLength(0);
    });
    test('two bookings: the earlier date', async () => {
        const s = service(fakeDb({ bookings: [booking({ id: 11, appointment_date: '2026-12-20' }), booking({ id: 12, appointment_date: '2026-12-14' })] }));
        expect(await s.pendingFor(P1)).toEqual({ appointment_id: 12 });
    });
});

describe('loadKnown', () => {
    test('returning patient; old hpht never known; conversions', async () => {
        const db = fakeDb({
            medical: [{ patient_id: P1, created_at: new Date('2026-10-05T09:00:00+07:00'), record_data: JSON.stringify({ hpht: '2026-09-01', anamnesa: { lama_siklus: '28 hari', alergi_obat: '-', usia_menarche: '' } }) }]
        });
        const known = await loadKnown(db, P1);
        expect(known.is_returning).toBe(true);
        expect(known.values.hpht).toBeUndefined();
        expect(known.values.siklus_hari).toBe(28);
        expect(known.values.alergi_obat).toBe('-');
        expect(known.values.usia_menarche).toBeUndefined();
        expect(known.origins.siklus_hari).toBe('anamnesa 2026-10-05');
    });
    test('gyn keys', async () => {
        const db = fakeDb({ medical: [{ patient_id: P1, created_at: new Date('2026-10-05T09:00:00+07:00'), record_data: { siklus_mens: '30', metode_kb: 'iud' } }] });
        const known = await loadKnown(db, P1);
        expect(known.values.siklus_hari).toBe(30);
        expect(known.values.kb).toBe('iud');
    });
    test('excludeMrId skips this visit and uses the next older row; without it nothing changes', async () => {
        const db = fakeDb({ medical: [
            { patient_id: P1, mr_id: 'DRD2', created_at: new Date('2026-12-12T09:00:00+07:00'), record_data: { lama_siklus: '35 hari' } },
            { patient_id: P1, mr_id: 'DRD1', created_at: new Date('2026-10-05T09:00:00+07:00'), record_data: { lama_siklus: '28 hari' } }
        ] });
        expect((await loadKnown(db, P1)).values.siklus_hari).toBe(35);
        const known = await loadKnown(db, P1, { excludeMrId: 'DRD2' });
        expect(known.values.siklus_hari).toBe(28);
        expect(known.origins.siklus_hari).toBe('anamnesa 2026-10-05');
        const only = fakeDb({ medical: [{ patient_id: P1, mr_id: 'DRD2', created_at: new Date('2026-12-12T09:00:00+07:00'), record_data: {} }] });
        expect((await loadKnown(only, P1, { excludeMrId: 'DRD2' })).is_returning).toBe(false);
    });
    test('allergy falls back to patients.allergy with the identity origin', async () => {
        const db = fakeDb({ patients: [{ id: P1, allergy: 'Obat: Amoxicillin\nMakanan: Udang' }] });
        const known = await loadKnown(db, P1);
        expect(known.is_returning).toBe(false);
        expect(known.values.alergi_obat).toBe('Amoxicillin');
        expect(known.values.alergi_makanan).toBe('Udang');
        expect(known.values.alergi_lingkungan).toBeUndefined();
        expect(known.origins.alergi_obat).toBe('formulir identitas');
    });
    test('pregnancy rows and ongoing hpht', async () => {
        const db = fakeDb({ pregnancies: [{ id: 1, patient_id: P1, sequence: 1, source: 'clinic', status: 'ongoing', hpht: '2026-08-01', hpl: null }] });
        const known = await loadKnown(db, P1);
        expect(known.has_pregnancy_rows).toBe(true);
        expect(known.ongoing_hpht).toBe('2026-08-01');
    });
});

describe('proposalForRecord', () => {
    const submittedRow = (over = {}) => ({
        id: 5, patient_id: P1, appointment_id: 10, category: 'obstetri', status: 'submitted',
        complaints: JSON.stringify(['kontrol_rutin']), answers: JSON.stringify({}), story: '', submitted_at: '2026-12-12 10:00:00', reviewed_at: null, ...over
    });
    test('null for a draft', async () => {
        const s = service(fakeDb({ pre: [submittedRow({ status: 'draft' })] }));
        expect(await s.proposalForRecord({ appointmentId: 10, visitCategory: 'obstetri' })).toBeNull();
        expect(await s.proposalForRecord({ appointmentId: 77, visitCategory: 'obstetri' })).toBeNull();
    });
    test('forwards mrId so this visit anamnesa is not data_lama', async () => {
        const db = fakeDb({
            pre: [submittedRow()],
            medical: [{ patient_id: P1, mr_id: 'DRD2', created_at: new Date('2026-12-12T09:00:00+07:00'), record_data: { lama_siklus: '35 hari' } }]
        });
        const s = service(db);
        const withMr = await s.proposalForRecord({ appointmentId: 10, visitCategory: 'obstetri', mrId: 'DRD2' });
        expect(JSON.stringify(withMr.groups)).not.toMatch(/35 hari/);
        const without = await s.proposalForRecord({ appointmentId: 10, visitCategory: 'obstetri' });
        expect(JSON.stringify(without.groups)).toMatch(/35 hari/);
    });
    test('groups for a submitted row, without a booking row', async () => {
        const s = service(fakeDb({ pre: [submittedRow()] }));
        const p = await s.proposalForRecord({ appointmentId: 10, visitCategory: 'obstetri' });
        expect(p.id).toBe(5);
        expect(p.submitted_at).toBeTruthy();
        expect(Array.isArray(p.groups)).toBe(true);
        expect(p.groups.some(g => g.code === 'keluhan')).toBe(true);
    });
});

describe('staff helpers and reminders', () => {
    test('flagsForAppointments: one query, submitted only', async () => {
        const db = fakeDb({ pre: [
            { id: 1, appointment_id: 10, status: 'submitted', danger_flags: '["perdarahan_banyak"]' },
            { id: 2, appointment_id: 11, status: 'submitted', danger_flags: [] },
            { id: 3, appointment_id: 12, status: 'draft', danger_flags: '["x"]' }
        ] });
        const map = await service(db).flagsForAppointments([10, 11, 12]);
        expect(map.get(10)).toEqual({ submitted: true, danger: true });
        expect(map.get(11)).toEqual({ submitted: true, danger: false });
        expect(map.has(12)).toBe(false);
        expect(db.state.log).toHaveLength(1);
        expect(await service(db).flagsForAppointments([])).toEqual(new Map());
    });
    test('reminderTargets SQL is portal-only and respects the gate and pilot', async () => {
        const db = fakeDb({ reminderRows: [{ appointment_id: 10, patient_id: 'P1' }, { appointment_id: 11, patient_id: 'P3' }] });
        const out = await service(db, { PRE_ANAMNESA_LIVE: 'true', PRE_ANAMNESA_PATIENTS: 'P1' }).reminderTargets();
        expect(out).toEqual([{ appointment_id: 10, patient_id: 'P1' }]);
        expect(db.state.log[0]).toMatch(/booking_source = 'portal'/);
        const off = fakeDb({ reminderRows: [{ appointment_id: 10, patient_id: 'P1' }] });
        expect(await service(off, {}).reminderTargets()).toEqual([]);
        expect(off.state.log).toHaveLength(0);
    });
    test('markReminded upserts a draft row', async () => {
        const db = fakeDb({ bookings: [booking()] });
        expect(await service(db).markReminded(10)).toBe(true);
        expect(db.state.pre[0].reminder_sent_at).toBeTruthy();
        expect(db.state.pre[0].status).toBe('draft');
    });
});

describe('no runtime DDL', () => {
    test.each(['PreAnamnesaService.js', 'PreAnamnesaKnown.js'])('%s', file => {
        const text = fs.readFileSync(path.join(__dirname, '../../services', file), 'utf8');
        expect(text).not.toMatch(/ALTER TABLE|CREATE TABLE/i);
    });
});

describe('final review fixes', () => {
    const fullRow = (over = {}) => ({
        id: 5, patient_id: P1, appointment_id: 10, category: 'gyn_repro', status: 'submitted',
        complaints: JSON.stringify(['lainnya']), answers: JSON.stringify({ lainnya_detail: 'Nyeri perut', hpht: 'lupa' }),
        story: '', submitted_at: '2026-12-12 10:00:00', reviewed_at: null, ...over
    });
    const returning = [{ patient_id: P1, mr_id: 'DRD0', created_at: new Date('2026-10-01T09:00:00+07:00'), record_data: {} }];

    test('Important 3: present() exposes complete; an edit after Kirim keeps submitted but complete:false', async () => {
        const db = fakeDb({ bookings: [booking({ consultation_category: 'gyn_repro' })], pre: [fullRow()], medical: returning });
        const s = service(db);
        const sent = await s.getForPatient(P1, 10);
        expect(sent.status).toBe('submitted');
        expect(sent.complete).toBe(true);
        const edited = await s.save(P1, 10, { complaints: ['lainnya', 'haid_tidak_teratur'], answers: { lainnya_detail: 'Nyeri perut', hpht: 'lupa' } });
        expect(edited.status).toBe('submitted');
        expect(edited.complete).toBe(false);
        expect(edited.missing.length).toBeGreaterThan(0);
    });

    test('Important 3: proposalForRecord carries complete', async () => {
        const ok = service(fakeDb({ pre: [fullRow()], medical: returning }));
        expect((await ok.proposalForRecord({ appointmentId: 10, visitCategory: 'gyn_repro' })).complete).toBe(true);
        const gap = service(fakeDb({ pre: [fullRow({ answers: JSON.stringify({ lainnya_detail: 'Nyeri perut' }) })], medical: returning }));
        expect((await gap.proposalForRecord({ appointmentId: 10, visitCategory: 'gyn_repro' })).complete).toBe(false);
    });

    test('Minor 6: gate closed returns the minimal shape without any known query', async () => {
        const db = fakeDb({ bookings: [booking()] });
        const s = service(db, {});
        const out = await s.getForPatient(P1, 10);
        expect(out).toMatchObject({
            available: false, active: true, locked: false,
            booking: { id: 10, date: '2026-12-13', category: 'obstetri', is_walk_in: false },
            status: 'draft', complete: false, questions: [], missing: [], complaints: []
        });
        expect(db.state.log.filter(l => /medical_records|pregnancies|FROM patients|sunday_clinic_records/.test(l))).toEqual([]);
    });

    test('Minor 6: gate closed still answers 404 for another patient booking', async () => {
        const s = service(fakeDb({ bookings: [booking({ patient_id: 'P9' })] }), {});
        await rejects(s.getForPatient(P1, 10), 'NOT_FOUND', 404);
        const pilot = service(fakeDb({ bookings: [booking()] }), { PRE_ANAMNESA_LIVE: 'true', PRE_ANAMNESA_PATIENTS: 'P777' });
        expect((await pilot.getForPatient(P1, 10)).available).toBe(false);
    });
});

describe('birth_report', () => {
    const preg = (over = {}) => ({ id: 1, patient_id: P1, sequence: 1, source: 'clinic', status: 'ongoing', hpht: '2026-03-17', hpl: '2026-12-22', ...over });
    const report = async (complaints, pregnancies, env) => {
        const db = fakeDb({ bookings: [booking()], pregnancies });
        if (complaints) await service(db).save(P1, 10, { complaints, answers: {}, story: '' });
        return (await service(db, env).getForPatient(P1, 10)).birth_report;
    };

    test('an ongoing pregnancy of 20 weeks or more, and pasca_salin picked', async () => {
        expect(await report(['pasca_salin'], [preg()])).toEqual({ hpht: '2026-03-17' });
        expect(await report(['kontrol_rutin', 'pasca_salin'], [preg()])).toEqual({ hpht: '2026-03-17' });
        // 140 days before 2026-12-12 is 2026-07-25.
        expect(await report(['pasca_salin'], [preg({ hpht: '2026-07-25', hpl: '2027-05-01' })])).toEqual({ hpht: '2026-07-25' });
    });

    test('null without the complaint, below 20 weeks, closed, without a pregnancy, or with the gate off', async () => {
        expect(await report(['kontrol_rutin'], [preg()])).toBeNull();
        expect(await report(null, [preg()])).toBeNull();
        expect(await report(['pasca_salin'], [preg({ hpht: '2026-07-26', hpl: '2027-05-02' })])).toBeNull();
        expect(await report(['pasca_salin'], [preg({ status: 'ended', ended_on: '2026-12-01', outcome: 'lahir_hidup' })])).toBeNull();
        expect(await report(['pasca_salin'], [])).toBeNull();
        expect(await report(['pasca_salin'], [preg()], {})).toBeNull();
    });
});
