'use strict';

const { createPatientHealthEvents, HealthEventError } = require('../../services/PatientHealthEvents');

const NOW = () => new Date(2026, 11, 19, 9, 0, 0);

function makeDb({ events = [], main = [], additional = [], dismissed = [], birth = '1996-03-14' } = {}) {
    const state = { log: [], tx: [], events: events.map((e) => ({ voided_at: null, mr_id: null, place: null, date_precision: 'day', ...e })), nextId: 100 };
    function run(sql, params, tag) {
        state.log.push({ sql, params, tag });
        if (/^INSERT INTO patient_health_events/.test(sql.trim())) {
            const [patient_id, kind, event_date, date_precision, detail, source, mr_id, place, created_by] = params;
            const id = state.nextId++;
            state.events.push({ id, patient_id, kind, event_date, date_precision, detail, source, mr_id, place, created_by, voided_at: null });
            return [{ insertId: id }];
        }
        if (/^UPDATE patient_health_events/.test(sql.trim())) {
            if (/voided_at = NOW\(\)/.test(sql)) {
                const row = state.events.find((e) => e.id === params[2] && e.patient_id === params[3]);
                if (row) { row.voided_at = 'now'; row.voided_by = params[0]; row.void_reason = params[1]; }
            } else {
                const row = state.events.find((e) => e.id === params[6] && e.patient_id === params[7]);
                if (row) Object.assign(row, { kind: params[0], event_date: params[1], date_precision: params[2], detail: params[3], place: params[4] });
            }
            return [{ affectedRows: 1 }];
        }
        if (/FROM patient_health_events\s+WHERE id = \?/.test(sql)) {
            return [state.events.filter((e) => e.id === params[0] && e.patient_id === params[1])];
        }
        if (/FROM patient_health_events/.test(sql)) {
            return [state.events.filter((e) => e.patient_id === params[0] && !e.voided_at)];
        }
        if (/FROM sunday_clinic_additional_billings/.test(sql)) return [additional.filter((r) => r.patient_id === params[0])];
        if (/FROM sunday_clinic_billings/.test(sql)) return [main.filter((r) => r.patient_id === params[0])];
        if (/FROM patient_health_bill_dismissals/.test(sql)) return [dismissed];
        if (/sunday_clinic_additional_billing_items i/.test(sql)) return [additional.filter((r) => r.item_id === params[0] && r.patient_id === params[1]).slice(0, 1)];
        if (/sunday_clinic_billing_items i/.test(sql)) return [main.filter((r) => r.item_id === params[0] && r.patient_id === params[1]).slice(0, 1)];
        if (/INSERT IGNORE INTO patient_health_bill_dismissals/.test(sql)) return [{ affectedRows: 1 }];
        if (/FROM patients/.test(sql)) return [birth && params[0] === 'P1' ? [{ birth_date: birth }] : []];
        throw new Error(`unexpected sql: ${sql}`);
    }
    const db = {
        query: async (sql, params = []) => run(sql, params, 'db'),
        getConnection: async () => ({
            query: async (sql, params = []) => run(sql, params, 'tx'),
            beginTransaction: async () => state.tx.push('begin'),
            commit: async () => state.tx.push('commit'),
            rollback: async () => state.tx.push('rollback'),
            release: async () => state.tx.push('release')
        })
    };
    return { db, state };
}

const service = (opts) => {
    const m = makeDb(opts);
    return { ...m, svc: createPatientHealthEvents({ db: m.db, now: NOW }) };
};
const screening = { kind: 'skrining_serviks', event_date: '2026-12-01', detail: { method: 'pap', result: 'normal' } };
const hasWrite = (state) => state.log.some((l) => /^(UPDATE|INSERT)/.test(l.sql.trim()));

describe('PatientHealthEvents', () => {
    test('list: filters by patient_id, detail parsed, Date row becomes local YYYY-MM-DD', async () => {
        const { svc, state } = service({ events: [
            { id: 1, patient_id: 'P1', kind: 'skrining_serviks', event_date: new Date(2026, 11, 1), detail: '{"method":"pap","result":"normal"}', source: 'staff' },
            { id: 2, patient_id: 'P2', kind: 'kb_kontrol', event_date: '2026-11-01', detail: {}, source: 'staff' }
        ] });
        const rows = await svc.listForPatient('P1');
        expect(rows).toHaveLength(1);
        expect(rows[0].event_date).toBe('2026-12-01');
        expect(rows[0].detail).toEqual({ method: 'pap', result: 'normal' });
        expect(state.log[0].sql).toMatch(/patient_id = \?/);
        expect(state.log[0].params[0]).toBe('P1');
    });

    test('create staff stores mr_id and no place; patient stores place and no mr_id', async () => {
        const { svc } = service();
        const staff = await svc.create('P1', { ...screening, place: 'X' }, { source: 'staff', actorId: 7, mrId: 'DRD1' });
        expect(staff.mr_id).toBe('DRD1');
        expect(staff.place).toBeNull();
        expect(staff.created_by).toBe('7');
        const patient = await svc.create('P1', { ...screening, place: ' RS A ' }, { source: 'patient', actorId: 'P1', mrId: 'DRD1' });
        expect(patient.mr_id).toBeNull();
        expect(patient.place).toBe('RS A');
        expect(patient.detail).toEqual({ method: 'pap', result: 'normal' });
    });

    test('create refuses invalid input with 400 and writes nothing', async () => {
        const { svc, state } = service();
        await expect(svc.create('P1', { ...screening, event_date: '2027-01-01' }, { source: 'staff' }))
            .rejects.toMatchObject({ status: 400, message: 'Tanggal tidak boleh di masa depan.' });
        expect(hasWrite(state)).toBe(false);
    });

    test('RF3: patient update/void of a staff row -> 404, no UPDATE issued', async () => {
        const { svc, state } = service({ events: [{ id: 1, patient_id: 'P1', kind: 'skrining_serviks', event_date: '2026-12-01', detail: {}, source: 'staff' }] });
        await expect(svc.update(1, 'P1', screening, { source: 'patient', actorId: 'P1' })).rejects.toMatchObject({ status: 404, message: 'Catatan tidak ditemukan.' });
        await expect(svc.voidEvent(1, 'P1', { source: 'patient', actorId: 'P1' })).rejects.toMatchObject({ status: 404 });
        expect(hasWrite(state)).toBe(false);
    });

    test('other patient id -> 404; every read carries patient_id', async () => {
        const { svc, state } = service({ events: [{ id: 1, patient_id: 'P1', kind: 'kb_kontrol', event_date: '2026-12-01', detail: {}, source: 'patient' }] });
        await expect(svc.voidEvent(1, 'P2', { source: 'patient', actorId: 'P2' })).rejects.toBeInstanceOf(HealthEventError);
        expect(state.log.every((l) => /patient_id = \?/.test(l.sql))).toBe(true);
        expect(hasWrite(state)).toBe(false);
    });

    test('update replaces fields; voided row -> 409', async () => {
        const { svc, state } = service({ events: [{ id: 1, patient_id: 'P1', kind: 'skrining_serviks', event_date: '2026-11-01', detail: '{}', source: 'staff' }] });
        const updated = await svc.update(1, 'P1', { ...screening, detail: { method: 'iva', result: 'normal' } }, { source: 'staff', actorId: 7 });
        expect(updated.detail.method).toBe('iva');
        expect(updated.event_date).toBe('2026-12-01');
        const upd = state.log.find((l) => /^UPDATE/.test(l.sql.trim()));
        expect(upd.sql).toMatch(/patient_id = \?/);
        await svc.voidEvent(1, 'P1', { source: 'staff', actorId: 7, reason: 'x'.repeat(300) });
        const voided = state.log.filter((l) => /voided_at = NOW/.test(l.sql)).pop();
        expect(voided.params[1]).toHaveLength(255);
        await expect(svc.voidEvent(1, 'P1', { source: 'staff', actorId: 7 })).rejects.toMatchObject({ status: 409, message: 'Catatan sudah dihapus.' });
        await expect(svc.update(1, 'P1', screening, { source: 'staff', actorId: 7 })).rejects.toMatchObject({ status: 409 });
    });

    test('confirm: staff row inserted then patient row voided in one transaction', async () => {
        const { svc, state } = service({ events: [{ id: 5, patient_id: 'P1', kind: 'skrining_serviks', event_date: '2026-10-01', date_precision: 'month', detail: { method: 'pap', result: 'tidak_tahu' }, source: 'patient' }] });
        const row = await svc.confirm(5, 'P1', { event_date: '2026-10-07', detail: { result: 'normal' } }, { actorId: 7, mrId: 'DRD9' });
        expect(row).toMatchObject({ source: 'staff', mr_id: 'DRD9', event_date: '2026-10-07', date_precision: 'day' });
        expect(row.detail).toEqual({ method: 'pap', result: 'normal' });
        expect(state.tx).toEqual(['begin', 'commit', 'release']);
        const tx = state.log.filter((l) => l.tag === 'tx').map((l) => l.sql.trim().split(/\s+/).slice(0, 2).join(' '));
        expect(tx.indexOf('INSERT INTO')).toBeLessThan(tx.lastIndexOf('UPDATE patient_health_events'));
        const old = state.events.find((e) => e.id === 5);
        expect(old.voided_at).toBeTruthy();
        expect(old.void_reason).toBe('Dikonfirmasi klinik');
    });

    test('confirm of a month-only patient row without a date: 400, nothing written', async () => {
        const { svc, state } = service({ events: [{ id: 5, patient_id: 'P1', kind: 'skrining_serviks', event_date: '2026-10-01', date_precision: 'month', detail: { method: 'pap', result: 'normal' }, source: 'patient' }] });
        await expect(svc.confirm(5, 'P1', { detail: { result: 'normal' } }, { actorId: 7, mrId: 'DRD9' }))
            .rejects.toMatchObject({ status: 400, message: 'Isi tanggal pemeriksaan yang sebenarnya.' });
        expect(hasWrite(state)).toBe(false);
        expect(state.events.find((e) => e.id === 5).voided_at).toBeNull();
    });

    test('confirm on a staff row or an invalid result: 404 / rollback', async () => {
        const { svc, state } = service({ events: [
            { id: 1, patient_id: 'P1', kind: 'kb_kontrol', event_date: '2026-12-01', detail: {}, source: 'staff' },
            { id: 2, patient_id: 'P1', kind: 'skrining_serviks', event_date: '2026-12-01', detail: { method: 'pap', result: 'tidak_tahu' }, source: 'patient' }
        ] });
        await expect(svc.confirm(1, 'P1', {}, { actorId: 7, mrId: 'D' })).rejects.toMatchObject({ status: 404 });
        await expect(svc.confirm(2, 'P1', {}, { actorId: 7, mrId: 'D' })).rejects.toMatchObject({ status: 400 });
        expect(state.tx).toContain('rollback');
        expect(state.events.find((e) => e.id === 2).voided_at).toBeNull();
    });

    describe('billSuggestions', () => {
        const bill = (extra) => ({ patient_id: 'P1', mr_id: 'DRD1', bill_date: '2026-12-10', ...extra });
        test('keeps matches, drops dismissed, unmatched, and satisfied (±1 day) items', async () => {
            const { svc } = service({
                main: [
                    bill({ item_id: 1, item_name: 'Pap Smear' }),
                    bill({ item_id: 2, item_name: 'Injeksi KB 3 bulan' }),
                    bill({ item_id: 3, item_name: 'IVA Test' }),
                    bill({ item_id: 4, item_name: 'Pasang IUD', bill_date: new Date(2026, 11, 10) })
                ],
                additional: [bill({ item_id: 9, item_name: 'Lepas Pasang IUD' })],
                dismissed: [{ item_table: 'main', item_id: 3 }],
                events: [{ id: 1, patient_id: 'P1', kind: 'kb_pasang', event_date: '2026-12-11', detail: {}, source: 'staff' }]
            });
            const out = await svc.billSuggestions('P1');
            expect(out.map((o) => `${o.item_table}:${o.item_id}`).sort()).toEqual(['additional:9', 'main:1']);
            const lp = out.find((o) => o.item_id === 9);
            expect(lp.suggestion.kind).toBe('kb_lepas');
            expect(lp.suggestion.also.kind).toBe('kb_pasang');
            expect(out[0].date).toBe('2026-12-10');
        });
        test('lepas pasang is satisfied only by a staff kb_lepas, patient rows do not count', async () => {
            const base = { additional: [bill({ item_id: 9, item_name: 'Lepas Pasang IUD' })] };
            const withPasang = service({ ...base, events: [{ id: 1, patient_id: 'P1', kind: 'kb_pasang', event_date: '2026-12-10', detail: {}, source: 'staff' }] });
            expect(await withPasang.svc.billSuggestions('P1')).toHaveLength(1);
            const patientLepas = service({ ...base, events: [{ id: 1, patient_id: 'P1', kind: 'kb_lepas', event_date: '2026-12-10', detail: {}, source: 'patient' }] });
            expect(await patientLepas.svc.billSuggestions('P1')).toHaveLength(1);
            const staffLepas = service({ ...base, events: [{ id: 1, patient_id: 'P1', kind: 'kb_lepas', event_date: '2026-12-09', detail: {}, source: 'staff' }] });
            expect(await staffLepas.svc.billSuggestions('P1')).toHaveLength(0);
        });
        test('bill queries filter patient and confirmed/paid', async () => {
            const { svc, state } = service();
            await svc.billSuggestions('P1');
            const bills = state.log.filter((l) => /_billings b/.test(l.sql));
            expect(bills).toHaveLength(2);
            bills.forEach((l) => {
                expect(l.sql).toMatch(/b\.patient_id = \?/);
                expect(l.sql).toMatch(/IN \('confirmed', 'paid'\)/);
                expect(l.sql).toMatch(/COALESCE\(b\.accounting_date, DATE\(b\.created_at\)\)/);
                expect(l.params).toEqual(['P1']);
            });
        });
    });

    test('dismiss: item of another patient -> 404; own item -> INSERT IGNORE', async () => {
        const { svc, state } = service({ main: [{ patient_id: 'P1', item_id: 1, item_name: 'Pap Smear', mr_id: 'D' }] });
        await expect(svc.dismiss('P2', 'main', 1, 7)).rejects.toMatchObject({ status: 404 });
        await expect(svc.dismiss('P1', 'bogus', 1, 7)).rejects.toMatchObject({ status: 404 });
        expect(state.log.some((l) => /INSERT IGNORE/.test(l.sql))).toBe(false);
        await svc.dismiss('P1', 'main', 1, 7);
        const ins = state.log.find((l) => /INSERT IGNORE/.test(l.sql));
        expect(ins.params).toEqual(['P1', 'main', 1, '7']);
    });

    test('patientAge: whole years on WIB today; null when missing or invalid', async () => {
        expect((await service().svc.patientAge('P1'))).toBe(30);
        expect((await service().svc.patientAge('P9'))).toBeNull();
        expect((await service({ birth: 'bad' }).svc.patientAge('P1'))).toBeNull();
    });
});
