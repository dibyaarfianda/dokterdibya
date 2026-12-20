'use strict';

const { screeningCard, kbCard, hpvCard, dueItems } = require('../../services/PatientHealthEventRules');

let seq = 0;
const ev = (kind, date, detail, extra) => ({
    id: ++seq, kind, source: 'staff', event_date: date, date_precision: 'day', detail, ...extra
});
const T = { today: '2026-12-19', approved: true };

test('screening normal pap: next 3 years, upcoming; overdue after', () => {
    const s = screeningCard([ev('skrining_serviks', '2024-03-12', { method: 'pap', result: 'normal' })], { age: 35, ...T });
    expect(s.next).toEqual({ date: '2027-03-12', state: 'upcoming' });
    expect(screeningCard([ev('skrining_serviks', '2023-03-12', { method: 'iva', result: 'normal' })], { age: 35, ...T }).next.state).toBe('overdue');
    expect(screeningCard([ev('skrining_serviks', '2024-03-12', { method: 'hpv_dna', result: 'normal' })], { age: 35, ...T }).next.date).toBe('2029-03-12');
});

test('no next date for abnormal, pending, unknown or kolposkopi', () => {
    const adv = (d) => screeningCard([ev('skrining_serviks', '2026-01-05', d)], { age: 35, ...T });
    expect(adv({ method: 'pap', result: 'tidak_normal' })).toMatchObject({ next: null, advice: 'Ikuti anjuran dokter' });
    expect(adv({ method: 'pap', result: 'belum_keluar' })).toMatchObject({ next: null, advice: 'Hasil belum keluar' });
    expect(adv({ method: 'pap', result: 'tidak_tahu' })).toMatchObject({ next: null, advice: 'Tanyakan hasilnya ke dokter' });
    expect(adv({ method: 'kolposkopi', result: 'normal' })).toMatchObject({ next: null, advice: 'Ikuti anjuran dokter' });
});

test('not approved: dates only', () => {
    const s = screeningCard([ev('skrining_serviks', '2024-03-12', { method: 'pap', result: 'normal' })], { age: 35, today: T.today, approved: false });
    expect(s.next).toBeNull();
    expect(s.latest.date).toBe('2024-03-12');
    const k = kbCard([ev('kb_pasang', '2026-07-05', { device: 'iud_tembaga', life_years: 10 })], { today: T.today, approved: false });
    expect(k).toMatchObject({ check: null, life: null });
    expect(k.device.device).toBe('iud_tembaga');
    const h = hpvCard([ev('hpv_dosis', '2026-09-10', { dose_no: 1, planned_doses: 3 })], { age: 20, today: T.today, approved: false });
    expect(h.next).toBeNull();
    expect(dueItems({ screening: s, kb: k, hpv: h })).toEqual([]);
});

test('empty screening card only for age 30-65', () => {
    expect(screeningCard([], { age: 30, ...T })).toMatchObject({ empty: true, latest: null });
    expect(screeningCard([], { age: 29, ...T })).toBeNull();
    expect(screeningCard([], { age: 66, ...T })).toBeNull();
    expect(screeningCard([], { age: null, ...T })).toBeNull();
});

test('RF1: month-only patient date next to a staff date 3 weeks later is one event, staff shown', () => {
    const events = [
        ev('skrining_serviks', '2026-03-01', { method: 'pap', result: 'normal' }, { source: 'patient', date_precision: 'month' }),
        ev('skrining_serviks', '2026-03-22', { method: 'pap', result: 'normal' })
    ];
    const s = screeningCard(events, { age: 35, ...T });
    expect(s.latest.source).toBe('staff');
    expect(s.latest.date).toBe('2026-03-22');
});

test('Date objects from the driver are read with local components', () => {
    const d = new Date(2024, 2, 12);
    const s = screeningCard([ev('skrining_serviks', d, { method: 'pap', result: 'normal' })], { age: 35, ...T });
    expect(s.latest.date).toBe('2024-03-12');
    expect(s.next.date).toBe('2027-03-12');
});

test('month arithmetic clamps to month end', () => {
    const s = screeningCard([ev('skrining_serviks', '2024-02-29', { method: 'iva', result: 'normal' })], { age: 35, ...T });
    expect(s.next.date).toBe('2027-02-28');
});

test('IUD: yearly check from the newer of insertion and last check; life from device', () => {
    const k = kbCard([ev('kb_pasang', '2026-07-05', { device: 'iud_tembaga', life_years: 10 }), ev('kb_kontrol', '2026-10-01', {})], { metodeKb: null, ...T });
    expect(k.check).toEqual({ date: '2027-10-01', state: 'upcoming' });
    expect(k.life).toEqual({ date: '2036-07-05', state: 'upcoming' });
});

test('implant: no yearly check', () => {
    expect(kbCard([ev('kb_pasang', '2026-07-05', { device: 'implan_1', life_years: 3 })], T).check).toBeNull();
});

test('removed after insertion ends the schedule', () => {
    const k = kbCard([ev('kb_pasang', '2020-01-01', { device: 'iud_tembaga', life_years: 10 }), ev('kb_lepas', '2026-05-01', { replaced: false })], T);
    expect(k).toMatchObject({ check: null, life: null });
    expect(k.removed.date).toBe('2026-05-01');
    expect(k.removed).toMatchObject({ device: 'iud_tembaga', device_label: 'IUD tembaga' });
    expect(k.family).toBe('iud');
    expect(k.missing_date).toBe(false);
});

test('RF2: lepas pasang on the same day shows the new device', () => {
    const k = kbCard([
        ev('kb_pasang', '2018-01-01', { device: 'iud_tembaga', life_years: 10 }),
        ev('kb_lepas', '2026-05-01', { replaced: true }),
        ev('kb_pasang', '2026-05-01', { device: 'iud_hormonal_52', life_years: 8 })
    ], T);
    expect(k.removed).toBeNull();
    expect(k.device.device).toBe('iud_hormonal_52');
    expect(k.life.date).toBe('2034-05-01');
});

test('anamnesa says IUD but no event: missing date; events win over anamnesa', () => {
    expect(kbCard([], { metodeKb: 'iud', ...T })).toMatchObject({ missing_date: true, device: null });
    expect(kbCard([], { metodeKb: 'kondom', ...T })).toBeNull();
    const lo = kbCard([ev('kb_lepas', '2026-05-01', { replaced: false })], { metodeKb: 'iud', ...T });
    expect(lo).toMatchObject({ missing_date: false, family: 'iud', device: null, check: null, life: null });
    expect(lo.removed.date).toBe('2026-05-01');
});

test('overdue IUD life and check', () => {
    const k = kbCard([ev('kb_pasang', '2016-01-01', { device: 'implan_1', life_years: 3 })], T);
    expect(k.life).toEqual({ date: '2019-01-01', state: 'overdue' });
});

test('HPV 3-dose plan counts from dose 1; complete after last; 2-dose plan', () => {
    const h = hpvCard([ev('hpv_dosis', '2026-09-10', { dose_no: 1, planned_doses: 3 }), ev('hpv_dosis', '2026-12-01', { dose_no: 2, planned_doses: 3 })], { age: 20, ...T });
    expect(h.next).toEqual({ dose_no: 3, date: '2027-03-10', state: 'upcoming' });
    expect(h.planned).toBe(3);
    expect(h.doses.map((d) => d.dose_no)).toEqual([1, 2]);
    expect(hpvCard([ev('hpv_dosis', '2025-12-07', { dose_no: 1, planned_doses: 2 }), ev('hpv_dosis', '2026-06-07', { dose_no: 2, planned_doses: 2 })], { age: 12, ...T })).toMatchObject({ complete: true, next: null });
    expect(hpvCard([], { age: 20, ...T })).toMatchObject({ empty: true });
    expect(hpvCard([], { age: 27, ...T })).toBeNull();
});

test('dueItems keys and texts', () => {
    const items = dueItems({
        screening: { next: { date: '2027-01-10', state: 'upcoming' } },
        kb: { device: { device: 'iud_tembaga' }, check: { date: '2027-01-05', state: 'upcoming' }, life: { date: '2036-01-01', state: 'upcoming' } },
        hpv: { next: { dose_no: 2, date: '2027-01-02', state: 'upcoming' } }
    });
    expect(items).toEqual(expect.arrayContaining([
        { key: 'skrining', due_date: '2027-01-10', text: 'Jadwal skrining leher rahim Anda sudah dekat.' },
        { key: 'kb_kontrol', due_date: '2027-01-05', text: 'Jadwal kontrol USG IUD Anda sudah dekat.' },
        { key: 'kb_masa_pakai', due_date: '2036-01-01', text: 'IUD Anda mendekati batas masa pakai.' },
        { key: 'hpv_dosis_2', due_date: '2027-01-02', text: 'Dosis vaksin HPV berikutnya sudah dekat.' }
    ]));
    const implant = dueItems({ kb: { device: { device: 'implan_2' }, check: null, life: { date: '2030-01-01', state: 'overdue' } } });
    expect(implant).toEqual([{ key: 'kb_masa_pakai', due_date: '2030-01-01', text: 'Implan Anda mendekati batas masa pakai.' }]);
});

test('a removal on the same day as an insertion never ends it (both insert orders)', () => {
    const pasang = () => ev('kb_pasang', '2026-05-01', { device: 'iud_tembaga', life_years: 10 });
    const lepas = () => ev('kb_lepas', '2026-05-01', { replaced: false });
    for (const list of [[lepas(), pasang()], [pasang(), lepas()]]) {
        const k = kbCard(list, T);
        expect(k.removed).toBeNull();
        expect(k.device.device).toBe('iud_tembaga');
        expect(k.life.date).toBe('2036-05-01');
    }
    const later = kbCard([pasang(), ev('kb_lepas', '2026-05-02', { replaced: false })], T);
    expect(later.device).toBeNull();
    expect(later.removed.date).toBe('2026-05-02');
});

test('HPV: a patient dose merges only with a staff row of the same dose number', () => {
    const p1 = ev('hpv_dosis', '2026-09-01', { dose_no: 1, planned_doses: 3 }, { source: 'patient', date_precision: 'month' });
    const s2 = ev('hpv_dosis', '2026-10-01', { dose_no: 2, planned_doses: 3 });
    const both = hpvCard([p1, s2], { age: 20, ...T });
    expect(both.doses.map((d) => [d.dose_no, d.source])).toEqual([[1, 'patient'], [2, 'staff']]);
    const p2 = ev('hpv_dosis', '2026-09-01', { dose_no: 2, planned_doses: 3 }, { source: 'patient', date_precision: 'month' });
    const merged = hpvCard([p2, s2], { age: 20, ...T });
    expect(merged.doses.map((d) => [d.dose_no, d.source])).toEqual([[2, 'staff']]);
});

test('eventView carries life_years and planned_doses only when set', () => {
    const k = kbCard([ev('kb_pasang', '2026-05-01', { device: 'iud_hormonal_lain', life_years: 6 })], T);
    expect(k.device.life_years).toBe(6);
    const h = hpvCard([ev('hpv_dosis', '2026-09-10', { dose_no: 1, planned_doses: 2 })], { age: 12, ...T });
    expect(h.doses[0].planned_doses).toBe(2);
    const s = screeningCard([ev('skrining_serviks', '2026-01-01', { method: 'pap', result: 'normal' })], { age: 40, ...T });
    expect(s.latest).not.toHaveProperty('life_years');
    expect(s.latest).not.toHaveProperty('planned_doses');
});

describe('KB decisions of 20 Dec 2026', () => {
    const rules = require('../../services/PatientHealthEventRules');
    const C = require('../../constants/healthEvents');
    const pasang = (detail) => [{ id: 1, kind: 'kb_pasang', event_date: '2026-01-10', date_precision: 'day', source: 'staff', detail }];

    test('every implant lasts 3 years, also a row saved with 5', () => {
        expect(C.DEVICE_LIFE_YEARS.implan_1).toBe(3);
        expect(C.DEVICE_LIFE_YEARS.implan_2).toBe(3);
        const kb = rules.kbCard(pasang({ device: 'implan_2', life_years: 5 }), { today: '2026-12-20', approved: true });
        expect(kb.life).toEqual({ date: '2029-01-10', state: 'upcoming' });
        expect(kb.check).toBeNull();
    });

    test('an IUD with its own life keeps it, and is checked every 12 months', () => {
        const kb = rules.kbCard(pasang({ device: 'iud_hormonal_lain', life_years: 6 }), { today: '2026-12-20', approved: true });
        expect(kb.life.date).toBe('2032-01-10');
        expect(kb.check).toEqual({ date: '2027-01-10', state: 'upcoming' });
    });

    test('the pill gets a card with the alarm, unless a device is recorded', () => {
        expect(rules.kbCard([], { metodeKb: 'pil', today: '2026-12-20' })).toEqual({
            device: null, removed: null, family: 'pil', check: null, life: null, missing_date: false, pill_alarm: true
        });
        const withDevice = rules.kbCard(pasang({ device: 'iud_tembaga', life_years: 10 }), { metodeKb: 'pil', today: '2026-12-20' });
        expect(withDevice.family).toBe('iud');
        expect(withDevice.pill_alarm).toBe(false);
        expect(rules.kbCard([], { metodeKb: 'kondom', today: '2026-12-20' })).toBeNull();
    });
});
