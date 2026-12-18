'use strict';

const { validateEvent, effectiveDay, countedEvents, defaultPlannedDoses, billSuggestion } = require('../../services/PatientHealthEventRules');

test('validateEvent: staff screening ok, patient may give month only', () => {
  expect(validateEvent({kind:'skrining_serviks', event_date:'2026-03-12', detail:{method:'pap', result:'normal'}}, {source:'staff', today:'2026-12-19'}).ok).toBe(true);
  const m = validateEvent({kind:'skrining_serviks', event_month:'2025-08', detail:{method:'iva', result:'tidak_tahu'}, place:'Puskesmas'}, {source:'patient', today:'2026-12-19'});
  expect(m.value).toMatchObject({event_date:'2025-08-01', date_precision:'month', place:'Puskesmas'});
});
test('validateEvent refusals', () => {
  const t = {source:'patient', today:'2026-12-19'};
  expect(validateEvent({kind:'skrining_serviks', event_date:'2026-12-20', detail:{method:'pap', result:'normal'}}, t).error).toBe('Tanggal tidak boleh di masa depan.');
  expect(validateEvent({kind:'skrining_serviks', event_date:'2026-01-01', detail:{method:'kolposkopi', result:'normal'}}, t).ok).toBe(false);
  expect(validateEvent({kind:'skrining_serviks', event_date:'2026-01-01', detail:{method:'pap', result:'belum_keluar'}}, t).ok).toBe(false);
  expect(validateEvent({kind:'skrining_serviks', event_date:'2026-01-01', detail:{method:'pap', result:'tidak_tahu'}}, {source:'staff', today:'2026-12-19'}).ok).toBe(false);
  expect(validateEvent({kind:'kb_pasang', event_date:'2026-01-01', detail:{device:'iud_hormonal_lain'}}, t).ok).toBe(false);
  expect(validateEvent({kind:'kb_pasang', event_date:'2026-01-01', detail:{device:'iud_tembaga'}}, t).value.detail.life_years).toBe(10);
  expect(validateEvent({kind:'hpv_dosis', event_date:'2026-01-01', detail:{dose_no:4, planned_doses:3}}, t).ok).toBe(false);
  expect(validateEvent({kind:'hpv_dosis', event_date:'1899-01-01', detail:{dose_no:1, planned_doses:2}}, t).ok).toBe(false);
});
test('validateEvent: other refusals and exact messages', () => {
  const s = {source:'staff', today:'2026-12-19'};
  expect(validateEvent({kind:'x', event_date:'2026-01-01', detail:{}}, s).error).toBe('Jenis catatan tidak dikenal.');
  expect(validateEvent({kind:'kb_kontrol', detail:{}}, s).error).toBe('Tanggal belum diisi.');
  expect(validateEvent({kind:'kb_kontrol', event_date:'1899-01-01', detail:{}}, s).error).toBe('Tanggal tidak valid.');
  expect(validateEvent({kind:'kb_kontrol', event_month:'2026-01', detail:{}}, s).error).toBe('Pilihan tidak valid.');
  expect(validateEvent({kind:'kb_pasang', event_date:'2026-01-01', detail:{device:'iud_hormonal_lain', life_years:5}, place:'x'}, s).value)
    .toEqual({kind:'kb_pasang', event_date:'2026-01-01', date_precision:'day', detail:{device:'iud_hormonal_lain', life_years:5}, place:null});
  expect(validateEvent({kind:'hpv_dosis', event_date:'2026-01-01', detail:{dose_no:2, planned_doses:4}}, s).ok).toBe(false);
  expect(validateEvent({kind:'skrining_serviks', event_month:'2027-01', detail:{method:'pap', result:'normal'}}, {source:'patient', today:'2026-12-19'}).error).toBe('Tanggal tidak boleh di masa depan.');
});
test('staff note is dropped from patient input, kept for staff', () => {
  const d = {method:'pap', result:'normal', note:'x'};
  expect(validateEvent({kind:'skrining_serviks', event_date:'2026-01-01', detail:d}, {source:'patient', today:'2026-12-19'}).value.detail.note).toBeUndefined();
  expect(validateEvent({kind:'skrining_serviks', event_date:'2026-01-01', detail:d}, {source:'staff', today:'2026-12-19'}).value.detail.note).toBe('x');
});
test('effectiveDay: month precision is the 15th', () => {
  expect(effectiveDay({event_date:'2026-03-01', date_precision:'month'})).toBe('2026-03-15');
  expect(effectiveDay({event_date:'2026-03-01', date_precision:'day'})).toBe('2026-03-01');
});
test('RF1: month-only patient date and staff date 3 weeks later are one event; staff wins', () => {
  const ev = [
    {id:1, kind:'skrining_serviks', source:'patient', event_date:'2026-03-01', date_precision:'month', detail:{method:'pap', result:'normal'}},
    {id:2, kind:'skrining_serviks', source:'staff', event_date:'2026-04-02', date_precision:'day', detail:{method:'pap', result:'normal'}}
  ];
  expect(countedEvents(ev, 'skrining_serviks').map(e => e.id)).toEqual([2]);
});
test('a patient event newer than every staff event by more than 30 days is kept', () => {
  const ev = [
    {id:1, kind:'skrining_serviks', source:'staff', event_date:'2022-01-10', date_precision:'day', detail:{method:'pap', result:'normal'}},
    {id:2, kind:'skrining_serviks', source:'patient', event_date:'2025-06-01', date_precision:'month', detail:{method:'iva', result:'normal'}}
  ];
  expect(countedEvents(ev, 'skrining_serviks').map(e => e.id)).toEqual([2, 1]);
});
test('countedEvents ignores other kinds and voided rows; ties by id', () => {
  const ev = [
    {id:1, kind:'kb_kontrol', source:'staff', event_date:'2026-01-01', date_precision:'day', detail:{}},
    {id:2, kind:'skrining_serviks', source:'staff', event_date:'2026-01-01', date_precision:'day', voided_at:'2026-02-01', detail:{}},
    {id:3, kind:'skrining_serviks', source:'staff', event_date:'2026-01-01', date_precision:'day', detail:{}},
    {id:4, kind:'skrining_serviks', source:'staff', event_date:'2026-01-01', date_precision:'day', detail:{}}
  ];
  expect(countedEvents(ev, 'skrining_serviks').map(e => e.id)).toEqual([4, 3]);
});
test('a voided staff row does not hide a patient row', () => {
  const ev = [
    {id:1, kind:'skrining_serviks', source:'staff', event_date:'2026-03-02', date_precision:'day', voided_at:'2026-04-01', detail:{}},
    {id:2, kind:'skrining_serviks', source:'patient', event_date:'2026-03-01', date_precision:'month', detail:{}}
  ];
  expect(countedEvents(ev, 'skrining_serviks').map(e => e.id)).toEqual([2]);
});
test('defaultPlannedDoses', () => {
  expect(defaultPlannedDoses(12)).toBe(2); expect(defaultPlannedDoses(14)).toBe(2);
  expect(defaultPlannedDoses(15)).toBe(3); expect(defaultPlannedDoses(null)).toBe(3);
});
test('RF4: billSuggestion', () => {
  expect(billSuggestion('Papsmear')).toEqual({kind:'skrining_serviks', detail:{method:'pap'}});
  expect(billSuggestion('IVA (Inspeksi Visual Asam Asetat)')).toEqual({kind:'skrining_serviks', detail:{method:'iva'}});
  expect(billSuggestion('Pembiusan Anestesi GA TIVA')).toBeNull();
  expect(billSuggestion('Pasang IUD')).toEqual({kind:'kb_pasang', detail:{device_family:'iud'}});
  expect(billSuggestion('Lepas Pasang IUD')).toEqual({kind:'kb_lepas', detail:{replaced:true}, also:{kind:'kb_pasang', detail:{device_family:'iud'}}});
  expect(billSuggestion('Lepas Implan')).toEqual({kind:'kb_lepas', detail:{replaced:false}});
  expect(billSuggestion('Pasang Implan')).toEqual({kind:'kb_pasang', detail:{device_family:'implan'}});
  expect(billSuggestion('Injeksi Vaksin HPV')).toEqual({kind:'hpv_dosis', detail:{}});
  expect(billSuggestion('Injeksi KB 3 bulan')).toBeNull();
});
test('hpv_dosis: patient dose 1 and staff dose 2 one month later are both kept', () => {
  const ev = [
    {id:1, kind:'hpv_dosis', source:'patient', event_date:'2026-03-01', date_precision:'month', detail:{dose_no:1, planned_doses:3}},
    {id:2, kind:'hpv_dosis', source:'staff', event_date:'2026-04-02', date_precision:'day', detail:{dose_no:2, planned_doses:3}}
  ];
  expect(countedEvents(ev, 'hpv_dosis').map(e => e.id)).toEqual([2, 1]);
});
test('hpv_dosis: same dose number within 30 days, staff wins', () => {
  const ev = [
    {id:1, kind:'hpv_dosis', source:'patient', event_date:'2026-03-01', date_precision:'month', detail:{dose_no:2, planned_doses:3}},
    {id:2, kind:'hpv_dosis', source:'staff', event_date:'2026-04-02', date_precision:'day', detail:{dose_no:2, planned_doses:3}}
  ];
  expect(countedEvents(ev, 'hpv_dosis').map(e => e.id)).toEqual([2]);
});
