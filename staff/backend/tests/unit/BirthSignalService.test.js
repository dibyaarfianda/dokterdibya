'use strict';

const { createBirthSignalService } = require('../../services/BirthSignalService');
const { schedulePatientLinkSql } = require('../../services/SurgeryScheduleLink');
const { PregnancyEpisodeError } = require('../../services/PregnancyEpisodeService');
const { ROLE_IDS } = require('../../constants/roles');

const NOW = () => new Date(2026, 11, 13, 10, 0, 0); // 13 Dec 2026 local
const BIDAN = { id: 'U2', role_id: ROLE_IDS.BIDAN };
const STALE = 'Data kehamilan sudah berubah. Muat ulang halaman.';

const preg = (over = {}) => ({
    id: 1, patient_id: 'P1', full_name: 'Ibu Melati', sequence: 1, status: 'ongoing',
    hpht: '2026-03-17', hpl: '2026-12-22', report_snoozed_until: null, ...over
});
const visit = (over = {}) => ({ id: 10, patient_id: 'P1', mr_id: 'DRD1', appointment_id: null, visit_date: '2026-12-06', ...over });
const medical = (over = {}) => ({ patient_id: 'P1', mr_id: 'DRD1', record_type: 'diagnosis', record_data: { diagnosis_utama: 'Post SC' }, ...over });
const form = (over = {}) => ({ patient_id: 'P1', appointment_id: 5, status: 'submitted', complaints: '["pasca_salin"]', answers: '{}', ...over });
const sc = (over = {}) => ({
    pregnancy_id: 1, surgery_date: '2026-12-01', location: 'rsia_melinda', status: 'planned', op_code: 'SC', op_name_id: 'Operasi Caesar', ...over
});

/** Fake db keyed on SQL. Rows come back in the order given; filters the service relies on are applied. */
function makeDb({ pregnancies = [], visits = [], records = [], forms = [], schedules = [], affectedRows = 1 } = {}) {
    const calls = [];
    const query = jest.fn(async (sql, params = []) => {
        calls.push({ sql, params });
        if (/^\s*UPDATE pregnancies/.test(sql)) return [{ affectedRows }];
        if (/FROM surgery_schedules|JOIN surgery_schedules/.test(sql)) return [schedules.filter(s => params[0].includes(s.pregnancy_id))];
        if (/FROM medical_records/.test(sql)) return [records.filter(r => params[0].includes(r.mr_id) && params[1].includes(r.patient_id))];
        if (/FROM patient_pre_anamnesa/.test(sql)) return [forms.filter(f => f.status === 'submitted' && params[0].includes(f.appointment_id))];
        if (/FROM sunday_clinic_records/.test(sql)) {
            if (/created_at >= \?/.test(sql)) return [visits.filter(v => params[0].includes(v.patient_id) && v.visit_date >= params[1])];
            return [visits.filter(v => v.patient_id === params[0])];
        }
        if (/FROM pregnancies/.test(sql)) {
            const rows = pregnancies.filter(p => p.status === 'ongoing' && (!/patient_id = \?/.test(sql) || p.patient_id === params[0]));
            return [/ORDER BY (?:p\.)?sequence DESC, (?:p\.)?id DESC/.test(sql) ? rows.sort((x, y) => y.sequence - x.sequence || y.id - x.id) : rows];
        }
        throw new Error('unexpected sql: ' + sql);
    });
    return { query, calls };
}
const svc = db => createBirthSignalService({ db, now: NOW });
const codes = r => r.signals.map(s => s.code);

async function expectErr(promise, status, message) {
    let err;
    try { await promise; } catch (e) { err = e; }
    expect(err).toBeInstanceOf(PregnancyEpisodeError);
    expect(err.status).toBe(status);
    if (message) expect(err.message).toBe(message);
}

describe('forVisit', () => {
    test('passed SC: signals, dating and prefill', async () => {
        const db = makeDb({ pregnancies: [preg()], visits: [visit()], schedules: [sc()] });
        expect(await svc(db).forVisit('P1', 'DRD1')).toEqual({
            pregnancy_id: 1,
            hpht: '2026-03-17',
            hpl: '2026-12-22',
            signals: [{ code: 'sc_passed', text: expect.stringMatching(/^Rencana SC 1 Desember 2026 di .+ sudah lewat\.$/) }],
            prefill: { ended_on: '2026-12-01', delivery_method: 'SC (Caesar)', delivery_place: expect.any(String) }
        });
    });
    test('null when the visit is not the newest record, at any location', async () => {
        const visits = [visit({ id: 12, mr_id: 'DRD9', visit_location: 'rsud_gambiran', visit_date: '2026-12-10' }), visit()];
        const db = makeDb({ pregnancies: [preg()], visits, schedules: [sc()] });
        expect(await svc(db).forVisit('P1', 'DRD1')).toBeNull();
        expect(codes(await svc(db).forVisit('P1', 'DRD9'))).toEqual(['sc_passed']);
        const read = db.calls.find(c => /FROM sunday_clinic_records/.test(c.sql));
        expect(read.sql).toMatch(/ORDER BY created_at DESC, id DESC/);
        expect(read.sql).not.toMatch(/visit_location|mr_category|pregnancy_id/);
    });
    test('the page sends the DRD in lower case: same answer, records read by the stored code', async () => {
        const db = makeDb({ pregnancies: [preg()], visits: [visit()], schedules: [sc()], records: [medical()] });
        expect(codes(await svc(db).forVisit('P1', 'drd1'))).toEqual(codes(await svc(db).forVisit('P1', 'DRD1')));
        expect(codes(await svc(db).forVisit('P1', ' drd1 '))).toEqual(['sc_passed', 'postnatal_text']);
        const reads = db.calls.filter(c => /FROM medical_records/.test(c.sql));
        expect(reads.every(c => c.params[0][0] === 'DRD1')).toBe(true);
    });
    test('null without an ongoing pregnancy and without any sign', async () => {
        expect(await svc(makeDb({ pregnancies: [preg({ status: 'ended' })], visits: [visit()], schedules: [sc()] })).forVisit('P1', 'DRD1')).toBeNull();
        expect(await svc(makeDb({ pregnancies: [preg()], visits: [visit()] })).forVisit('P1', 'DRD1')).toBeNull();
    });
    test('mr_id of another patient -> 404', async () => {
        const db = makeDb({ pregnancies: [preg()], visits: [visit(), visit({ patient_id: 'P2', mr_id: 'DRD2' })] });
        await expectErr(svc(db).forVisit('P1', 'DRD2'), 404);
        await expectErr(svc(db).forVisit('P1', 'DRD404'), 404);
    });
    test("uses only this visit's text and form", async () => {
        const visits = [
            visit({ id: 12, mr_id: 'DRD2', appointment_id: 6, visit_date: '2026-12-10' }),
            visit({ appointment_id: 5 })
        ];
        const records = [medical()];
        const db = makeDb({ pregnancies: [preg()], visits, records, forms: [form()] });
        expect(await svc(db).forVisit('P1', 'DRD2')).toBeNull();
        const own = makeDb({
            pregnancies: [preg()], visits,
            records: [...records, medical({ mr_id: 'DRD2', record_type: 'anamnesa', record_data: '{"keluhan_utama":"Masa nifas"}' })],
            forms: [form({ appointment_id: 6 })]
        });
        expect(codes(await svc(own).forVisit('P1', 'DRD2'))).toEqual(['postnatal_text', 'postnatal_form']);
    });
    test('a gyn_special visit without pregnancy_id still gives postnatal_text', async () => {
        const visits = [visit({ mr_category: 'gyn_special', pregnancy_id: null })];
        const r = await svc(makeDb({ pregnancies: [preg()], visits, records: [medical()] })).forVisit('P1', 'DRD1');
        expect(codes(r)).toEqual(['postnatal_text']);
        expect(r.prefill).toBeNull();
    });
    test('reads medical records on mr_id AND patient_id, newest version first; an older version is ignored', async () => {
        const records = [medical({ record_data: { diagnosis_utama: 'G2P1 hamil' } }), medical(), medical({ patient_id: 'P2' })];
        const db = makeDb({ pregnancies: [preg()], visits: [visit()], records });
        expect(await svc(db).forVisit('P1', 'DRD1')).toBeNull();
        const read = db.calls.find(c => /FROM medical_records/.test(c.sql));
        expect(read.params.slice(0, 2)).toEqual([['DRD1'], ['P1']]);
        expect(read.sql).toMatch(/ORDER BY version DESC, updated_at DESC, id DESC/);
    });
    test.each([
        ['nested section', { diagnosis: { diagnosis_utama: 'Post SC' } }],
        ['imported key', { diagnosis: 'Post SC' }],
        ['camelCase', { diagnosisUtama: 'Post SC' }]
    ])('diagnosis shape: %s', async (name, record_data) => {
        const db = makeDb({ pregnancies: [preg()], visits: [visit()], records: [medical({ record_data })] });
        expect(codes(await svc(db).forVisit('P1', 'DRD1'))).toEqual(['postnatal_text']);
    });
    test('unreadable JSON and a form of another patient give no sign', async () => {
        const db = makeDb({
            pregnancies: [preg()], visits: [visit({ appointment_id: 5 })],
            records: [medical({ record_data: '{broken' })], forms: [form({ patient_id: 'P2' })]
        });
        expect(await svc(db).forVisit('P1', 'DRD1')).toBeNull();
    });
    test('a schedule that is not an SC gives no sign', async () => {
        const db = makeDb({ pregnancies: [preg()], visits: [visit()], schedules: [sc({ op_code: 'HSC-D', op_name_id: 'Histeroskopi Diagnostik' })] });
        expect(await svc(db).forVisit('P1', 'DRD1')).toBeNull();
    });
});

describe('SC schedule query', () => {
    test('links by patient id, else an mr_id of that patient, excludes conflicts, with explicit collation, never by name', async () => {
        const db = makeDb({ pregnancies: [preg()], visits: [visit()], schedules: [sc()] });
        await svc(db).forVisit('P1', 'DRD1');
        const { sql, params } = db.calls.find(c => /surgery_schedules/.test(c.sql));
        expect(params).toEqual([[1]]);
        expect(sql).toContain(schedulePatientLinkSql('p.patient_id COLLATE utf8mb4_unicode_ci'));
        expect(sql).toContain('conflict.patient_id <> p.patient_id COLLATE utf8mb4_unicode_ci');
        expect(sql).toContain('s.patient_id = p.patient_id COLLATE utf8mb4_unicode_ci');
        expect(sql).not.toMatch(/patient_name|full_name/);
        // The patient match first: the conflict check then runs for her own schedules only.
        expect(sql.indexOf('linked.patient_id')).toBeLessThan(sql.indexOf('NOT EXISTS'));
    });
});

describe('scPassed', () => {
    test('true on a passed SC, on the given connection only', async () => {
        const pool = makeDb();
        const conn = makeDb({ schedules: [sc()] });
        expect(await svc(pool).scPassed(conn, preg())).toBe(true);
        expect(conn.query).toHaveBeenCalledTimes(1);
        expect(pool.query).not.toHaveBeenCalled();
    });
    test('false when rescheduled, snoozed, only past HPL, or without a row', async () => {
        const check = (schedules, row) => svc(makeDb()).scPassed(makeDb({ schedules }), row);
        expect(await check([sc(), sc({ surgery_date: '2026-12-20' })], preg())).toBe(false);
        expect(await check([sc()], preg({ report_snoozed_until: '2026-12-13' }))).toBe(false);
        expect(await check([], preg({ hpl: '2026-12-01' }))).toBe(false);
        expect(await check([sc()], null)).toBe(false);
    });
});

describe('watchList', () => {
    test('one row per pregnancy, reason = first signal text', async () => {
        const db = makeDb({ pregnancies: [preg()], schedules: [sc()], visits: [visit()], records: [medical()] });
        expect(await svc(db).watchList()).toEqual([{
            patient_id: 'P1', full_name: 'Ibu Melati', pregnancy_id: 1,
            reason: expect.stringMatching(/^Rencana SC 1 Desember 2026/), can_close: true
        }]);
    });
    test('postnatal_text has its own reason in the list; the visit page keeps its text', async () => {
        const db = makeDb({ pregnancies: [preg()], visits: [visit()], records: [medical()] });
        expect((await svc(db).watchList()).map(r => r.reason)).toEqual(['Ada kunjungan yang tercatat setelah persalinan.']);
        expect((await svc(db).forVisit('P1', 'DRD1')).signals[0].text).toBe('Kunjungan ini tercatat setelah persalinan.');
    });
    test('HPL waits 14 days', async () => {
        const list = hpl => svc(makeDb({ pregnancies: [preg({ hpht: null, hpl })] })).watchList();
        expect(await list('2026-11-29')).toEqual([]);
        expect(await list('2026-11-28')).toEqual([expect.objectContaining({ reason: 'HPL 28 November 2026 sudah lewat.' })]);
    });
    test('text and forms count for visits of the last 60 days only', async () => {
        const list = visit_date => svc(makeDb({
            pregnancies: [preg({ hpht: '2026-03-01', hpl: null })], visits: [visit({ visit_date, appointment_id: 5 })], forms: [form()]
        })).watchList();
        expect(await list('2026-10-14')).toEqual([expect.objectContaining({ reason: 'Pasien memilih kontrol setelah melahirkan.' })]);
        expect(await list('2026-10-13')).toEqual([]);
    });
    test("one patient's records never reach another; signs stay with their own pregnancy", async () => {
        const pregnancies = [preg(), preg({ id: 2, patient_id: 'P2', full_name: 'Ibu Mawar' })];
        const visits = [visit(), visit({ id: 11, patient_id: 'P2', mr_id: 'DRD1' })];
        const r = await svc(makeDb({ pregnancies, visits, records: [medical({ patient_id: 'P2' })] })).watchList();
        expect(r.map(x => x.patient_id)).toEqual(['P2']);
    });
    test('only the newest ongoing pregnancy of a patient counts, also when that one is snoozed', async () => {
        const pregnancies = [preg({ id: 1, sequence: 1, hpl: '2026-10-01', hpht: null }), preg({ id: 2, sequence: 2, report_snoozed_until: '2026-12-20' })];
        const schedules = [sc({ pregnancy_id: 1 }), sc({ pregnancy_id: 2 })];
        expect(await svc(makeDb({ pregnancies, schedules })).watchList()).toEqual([]);
    });
    test('at most 5 queries for 200 ongoing pregnancies', async () => {
        const ids = Array.from({ length: 200 }, (_, i) => i + 1);
        const db = makeDb({
            pregnancies: ids.map(id => preg({ id, patient_id: `P${id}` })),
            visits: ids.map(id => visit({ id, patient_id: `P${id}`, mr_id: `DRD${id}`, appointment_id: id })),
            records: ids.map(id => medical({ patient_id: `P${id}`, mr_id: `DRD${id}` })),
            forms: ids.map(id => form({ patient_id: `P${id}`, appointment_id: id })),
            schedules: ids.map(id => sc({ pregnancy_id: id }))
        });
        expect(await svc(db).watchList()).toHaveLength(200);
        expect(db.query.mock.calls.length).toBeLessThanOrEqual(5);
    });
    test('no ongoing pregnancy -> [] without an empty IN ()', async () => {
        const db = makeDb();
        expect(await svc(db).watchList()).toEqual([]);
        expect(db.query).toHaveBeenCalledTimes(1);
    });
});

describe('markStillOngoing', () => {
    test('snoozes 7 days, only while ongoing', async () => {
        const db = makeDb();
        expect(await svc(db).markStillOngoing('P1', 7, BIDAN)).toEqual({ snoozed_until: '2026-12-20' });
        expect(db.calls).toHaveLength(1);
        expect(db.calls[0].sql).toMatch(/SET report_snoozed_until = \?, updated_by = \?\s+WHERE id = \? AND patient_id = \? AND status = 'ongoing'/);
        expect(db.calls[0].params).toEqual(['2026-12-20', 'U2', 7, 'P1']);
    });
    test('changed pregnancy -> 409', async () => {
        await expectErr(svc(makeDb({ affectedRows: 0 })).markStillOngoing('P1', 7, BIDAN), 409, STALE);
    });
    test('role admin -> 403, nothing written', async () => {
        const db = makeDb();
        await expectErr(svc(db).markStillOngoing('P1', 7, { id: 'U9', role_id: ROLE_IDS.ADMIN, role: 'admin' }), 403);
        expect(db.query).not.toHaveBeenCalled();
    });
});
