# Kesehatan Saya Stage 2 (Screening, KB, HPV Vaccine) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dated per-patient records of cervical screening, IUD/implant and HPV vaccine doses (staff and patient entries), three patient cards with next due dates, and one portal reminder per due date.

**Architecture:** One patient-level table `patient_health_events` read by a pure rules file. Staff write through `/api/health-events` from a card in all three anamnesa forms (saved on its own, like the pregnancy history card). Patients write through `/api/patient/health-events` and read the cards through the existing `GET /api/patient/gyn-cards`. A daily job sends reminders.

**Tech Stack:** Node/Express, MySQL (`mysql2` pool `require('../db')`), Jest, vanilla ES modules in `public/` and `staff/public/`.

**Spec:** `docs/superpowers/specs/2026-12-19-gyn-cards-stage2-design.md` (stage 1: `docs/superpowers/specs/2026-12-19-gyn-cards-stage1-design.md`, CLAUDE.md section 89).

## Global Constraints

- Patient id on patient routes comes only from the token (`req.patient.id`); every `medical_records` / event read filters by `patient_id`; `mr_id` is not unique per patient.
- Dates are calendar days in WIB as `YYYY-MM-DD`; never `toISOString()` and never `new Date('YYYY-MM-DD')` for day counts (CLAUDE.md section 14). Format with the stage 1 helpers (`formatDate`, month names in Indonesian).
- `HEALTH_SCHEDULE_APPROVED = false` (constant) hides every "berikutnya", "masa pakai sampai", overdue line and every reminder until dr. Dibya approves the intervals.
- An abnormal screening result (`tidak_normal`), `belum_keluar`, `tidak_tahu` and any `kolposkopi` never get a next date.
- A patient entry never overwrites, hides or deletes a staff row. Patients edit/delete only their own `source='patient'` rows.
- "Konfirmasi" and voiding a staff row: dokter/bidan only via `assertCanClose(req.user)` (server) and `window.isPregnancyCloserUser` (UI). Add/edit staff rows: permission `anamnesa.edit`; reads: `medical_records.view`.
- Every staff add, edit, confirm, void, dismiss writes `activityLogger.log(userId, userName, action, details)` with only patient id and event id in `details`.
- Patient cards follow `GYN_CARDS_LIVE` / `GYN_CARDS_PATIENTS` (stage 1 `availability`). Reminders need `GYN_REMINDERS_LIVE=true` (off at deploy).
- Bill items are matched by `item_name`, never `item_code`.
- No WhatsApp. Notification type `reminder` (already in the ENUM).
- Patient-facing text never names a diagnosis; `detail.note` is never sent to the patient.
- Never `CREATE TABLE` at runtime; tables only from the migration.
- Commits without any Co-Authored-By line (CLAUDE.md).

## Review Focus

1. A month-only patient date (stored as the 1st) next to a staff date 3 weeks later: they must count as one event and the staff one shown (compare month dates as the 15th).
2. An IUD removed then a new IUD fitted on the same day ("Lepas Pasang"): the card must show the new device, not "dilepas".
3. A patient voids/edits a staff row id through the patient route: 404, row unchanged.
4. A bill item named "Lepas Pasang IUD" must not also be suggested as "Pasang IUD"; "Injeksi KB 3 bulan" must not match anything.
5. The reminder job on a patient with three due items: one sent today, the other two still unsent (no reminder row) and sent on the next runs.

Each line has a test in the owning task (marked RF1-RF5).

---

## File Structure

| File | Responsibility |
|---|---|
| `staff/backend/migrations/20261219_patient_health_events.sql` | three tables |
| `staff/backend/constants/healthEvents.js` | kinds, labels, intervals, `HEALTH_SCHEDULE_APPROVED`, bill-name rules |
| `staff/backend/services/PatientHealthEventRules.js` | pure: validation, staff-wins, cards, due items, bill matching, HPV dose plan |
| `staff/backend/services/PatientHealthEvents.js` | DB: list, create, update, void, confirm, suggestions, dismiss, patient CRUD |
| `staff/backend/routes/health-events.js` | staff routes |
| `staff/backend/routes/patient-health-events.js` | patient routes |
| `staff/backend/services/HealthReminderJob.js` | daily reminders |
| `staff/public/scripts/sunday-clinic/components/shared/health-events-card.js` | staff card |
| `public/scripts/health-events-form.js` | patient "Tambah riwayat" form + save |
| Modify | `services/PatientGynCards.js`, `public/scripts/gyn-cards-view.js`, `public/scripts/kesehatan-saya.js`, `routes/medical-records.js`, three anamnesa components, `server.js`, `config/accessControlRegistry.js`, `security/patientRouteAccess.js`, `services/appointmentScheduler.js` |

---

### Task 1: Migration, constants and pure rules (validation, staff-wins, bill matching)

**Files:**
- Create: `staff/backend/migrations/20261219_patient_health_events.sql`, `staff/backend/constants/healthEvents.js`, `staff/backend/services/PatientHealthEventRules.js`
- Test: `staff/backend/tests/unit/PatientHealthEventRules.test.js`

**Interfaces:**
- Produces (constants): `KINDS = ['skrining_serviks','kb_pasang','kb_kontrol','kb_lepas','hpv_dosis']`; `METHOD_LABELS = {pap:'Pap smear', iva:'IVA', hpv_dna:'Tes HPV DNA', kolposkopi:'Kolposkopi'}`; `RESULT_LABELS = {normal:'Normal', tidak_normal:'Tidak normal', belum_keluar:'Hasil belum keluar', tidak_tahu:'Tidak tahu'}`; `DEVICE_LABELS = {iud_tembaga:'IUD tembaga', iud_hormonal_52:'IUD hormonal 52 mg', iud_hormonal_lain:'IUD hormonal (lainnya)', implan_1:'Implan 1 batang', implan_2:'Implan 2 batang'}`; `DEVICE_LIFE_YEARS = {iud_tembaga:10, iud_hormonal_52:8, implan_1:3, implan_2:5}`; `SCREENING_YEARS = {pap:3, iva:3, hpv_dna:5}`; `IUD_CHECK_MONTHS = 12`; `HPV_DOSE_MONTHS = {2:[0,6], 3:[0,2,6]}`; `SAME_EVENT_DAYS = 30`; `HEALTH_SCHEDULE_APPROVED = false`.
- Produces (rules): `validateEvent(input, {source:'staff'|'patient', today}) -> {ok:true, value:{kind, event_date, date_precision, detail, place}} | {ok:false, error:string}`; `effectiveDay(event) -> 'YYYY-MM-DD'` (month precision → the 15th); `countedEvents(events, kind) -> event[]` (newest first, after staff-wins merge); `defaultPlannedDoses(ageAtDose1:number|null) -> 2|3`; `billSuggestion(itemName) -> null | {kind, detail}` or `{kind:'kb_lepas', detail:{replaced:true}, also:{kind:'kb_pasang', device_family:'iud'|'implan'}}`.

- [ ] **Step 1: Migration.** `patient_health_events` exactly as spec section 5 (+ `date_precision ENUM('day','month') NOT NULL DEFAULT 'day'`, `kind` ENUM, `detail JSON NOT NULL`, `source ENUM('staff','patient')`, `mr_id VARCHAR(50) NULL`, `place VARCHAR(120) NULL`, `created_by`/`updated_by`/`voided_by VARCHAR(64)`, `void_reason VARCHAR(255)`, INDEX(`patient_id`,`kind`,`event_date`), INDEX(`patient_id`,`mr_id`)); `patient_health_reminders` (`id`, `patient_id VARCHAR(10)`, `reminder_key VARCHAR(40)`, `due_date DATE`, `sent_at DATETIME NULL`, `created_at`, UNIQUE(`patient_id`,`reminder_key`,`due_date`)); `patient_health_bill_dismissals` (`id`, `patient_id`, `item_table ENUM('main','additional')`, `item_id INT`, `dismissed_by VARCHAR(64)`, `dismissed_at DATETIME`, UNIQUE(`item_table`,`item_id`)). `CREATE TABLE IF NOT EXISTS`, InnoDB, utf8mb4.

- [ ] **Step 2: Failing tests.**

```js
test('validateEvent: staff screening ok, patient may give month only', () => {
  expect(validateEvent({kind:'skrining_serviks', event_date:'2026-03-12', detail:{method:'pap', result:'normal'}}, {source:'staff', today:'2026-12-19'}).ok).toBe(true);
  const m = validateEvent({kind:'skrining_serviks', event_month:'2025-08', detail:{method:'iva', result:'tidak_tahu'}, place:'Puskesmas'}, {source:'patient', today:'2026-12-19'});
  expect(m.value).toMatchObject({event_date:'2025-08-01', date_precision:'month', place:'Puskesmas'});
});
test('validateEvent refusals', () => {
  const t = {source:'patient', today:'2026-12-19'};
  expect(validateEvent({kind:'skrining_serviks', event_date:'2026-12-20', detail:{method:'pap', result:'normal'}}, t).error).toBe('Tanggal tidak boleh di masa depan.');
  expect(validateEvent({kind:'skrining_serviks', event_date:'2026-01-01', detail:{method:'kolposkopi', result:'normal'}}, t).ok).toBe(false); // patients cannot pick kolposkopi
  expect(validateEvent({kind:'skrining_serviks', event_date:'2026-01-01', detail:{method:'pap', result:'belum_keluar'}}, t).ok).toBe(false); // patient results: normal, tidak_normal, tidak_tahu
  expect(validateEvent({kind:'skrining_serviks', event_date:'2026-01-01', detail:{method:'pap', result:'tidak_tahu'}}, {source:'staff', today:'2026-12-19'}).ok).toBe(false);
  expect(validateEvent({kind:'kb_pasang', event_date:'2026-01-01', detail:{device:'iud_hormonal_lain'}}, t).ok).toBe(false); // life_years 1-10 required
  expect(validateEvent({kind:'kb_pasang', event_date:'2026-01-01', detail:{device:'iud_tembaga'}}, t).value.detail.life_years).toBe(10);
  expect(validateEvent({kind:'hpv_dosis', event_date:'2026-01-01', detail:{dose_no:4, planned_doses:3}}, t).ok).toBe(false);
  expect(validateEvent({kind:'hpv_dosis', event_date:'1899-01-01', detail:{dose_no:1, planned_doses:2}}, t).ok).toBe(false);
});
test('staff note is dropped from patient input', () => {
  expect(validateEvent({kind:'skrining_serviks', event_date:'2026-01-01', detail:{method:'pap', result:'normal', note:'x'}}, {source:'patient', today:'2026-12-19'}).value.detail.note).toBeUndefined();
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
  expect(billSuggestion('Injeksi Vaksin HPV')).toEqual({kind:'hpv_dosis', detail:{}});
  expect(billSuggestion('Injeksi KB 3 bulan')).toBeNull();
});
```

- [ ] **Step 3: Run** `JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false tests/unit/PatientHealthEventRules.test.js` from `staff/backend` → FAIL (module not found).
- [ ] **Step 4: Implement.** `validateEvent` errors (exact strings): `'Jenis catatan tidak dikenal.'`, `'Tanggal belum diisi.'`, `'Tanggal tidak boleh di masa depan.'`, `'Tanggal tidak valid.'` (before 1950-01-01), `'Pilihan tidak valid.'` for any other bad detail field. `event_month` (`YYYY-MM`) only from patients. `place` trimmed, max 120, patients only (staff → null). `iva` matches the whole word (`/\biva\b/i`); "lepas pasang" is checked before "pasang" and "lepas".
- [ ] **Step 5: Run** → PASS. **Step 6: Commit** `feat(health-events): table, constants and validation rules`.

### Task 2: Pure card builders and due items

**Files:**
- Modify: `staff/backend/services/PatientHealthEventRules.js`
- Test: `staff/backend/tests/unit/PatientHealthEventCards.test.js`

**Interfaces:**
- Consumes: Task 1.
- Produces: `screeningCard(events, {age, today, approved}) -> null | {latest:EventView|null, next:{date, state:'upcoming'|'overdue'}|null, advice:string|null, empty:boolean}`; `kbCard(events, {metodeKb, today, approved}) -> null | {device:EventView|null, removed:EventView|null, check:{date,state}|null, life:{date,state}|null, missing_date:boolean}`; `hpvCard(events, {age, today, approved}) -> null | {doses:EventView[], planned:2|3|null, next:{dose_no,date,state}|null, complete:boolean, empty:boolean}`; `dueItems({screening, kb, hpv}) -> [{key, due_date, text}]` (only `upcoming`/`overdue` dates). `EventView = {id, kind, date, date_precision, source, place, mr_id, method?, method_label?, result?, result_label?, device?, device_label?, dose_no?}` (no `note`).

- [ ] **Step 1: Failing tests** (today `'2026-12-19'`, `approved:true` unless stated):

```js
test('screening normal pap: next 3 years, upcoming; overdue after', () => {
  const s = screeningCard([ev('skrining_serviks','2024-03-12',{method:'pap',result:'normal'})], {age:35, today:'2026-12-19', approved:true});
  expect(s.next).toEqual({date:'2027-03-12', state:'upcoming'});
  expect(screeningCard([ev('skrining_serviks','2023-03-12',{method:'iva',result:'normal'})], {age:35, today:'2026-12-19', approved:true}).next.state).toBe('overdue');
  expect(screeningCard([ev('skrining_serviks','2024-03-12',{method:'hpv_dna',result:'normal'})], {age:35, today:'2026-12-19', approved:true}).next.date).toBe('2029-03-12');
});
test('no next date for abnormal, pending, unknown or kolposkopi', () => {
  const adv = (d) => screeningCard([ev('skrining_serviks','2026-01-05',d)], {age:35, today:'2026-12-19', approved:true});
  expect(adv({method:'pap',result:'tidak_normal'})).toMatchObject({next:null, advice:'Ikuti anjuran dokter'});
  expect(adv({method:'pap',result:'belum_keluar'})).toMatchObject({next:null, advice:'Hasil belum keluar'});
  expect(adv({method:'pap',result:'tidak_tahu'})).toMatchObject({next:null, advice:'Tanyakan hasilnya ke dokter'});
  expect(adv({method:'kolposkopi',result:'normal'})).toMatchObject({next:null, advice:'Ikuti anjuran dokter'});
});
test('not approved: dates only', () => {
  expect(screeningCard([ev('skrining_serviks','2024-03-12',{method:'pap',result:'normal'})], {age:35, today:'2026-12-19', approved:false}).next).toBeNull();
});
test('empty screening card only for age 30-65', () => {
  expect(screeningCard([], {age:30, today:'2026-12-19', approved:true})).toMatchObject({empty:true, latest:null});
  expect(screeningCard([], {age:29, today:'2026-12-19', approved:true})).toBeNull();
  expect(screeningCard([], {age:66, today:'2026-12-19', approved:true})).toBeNull();
  expect(screeningCard([], {age:null, today:'2026-12-19', approved:true})).toBeNull();
});
test('IUD: yearly check from the newer of insertion and last check; life from device', () => {
  const k = kbCard([ev('kb_pasang','2026-07-05',{device:'iud_tembaga',life_years:10}), ev('kb_kontrol','2026-10-01',{})], {metodeKb:null, today:'2026-12-19', approved:true});
  expect(k.check).toEqual({date:'2027-10-01', state:'upcoming'});
  expect(k.life).toEqual({date:'2036-07-05', state:'upcoming'});
});
test('implant: no yearly check', () => {
  expect(kbCard([ev('kb_pasang','2026-07-05',{device:'implan_1',life_years:3})], {today:'2026-12-19', approved:true}).check).toBeNull();
});
test('removed after insertion ends the schedule', () => {
  const k = kbCard([ev('kb_pasang','2020-01-01',{device:'iud_tembaga',life_years:10}), ev('kb_lepas','2026-05-01',{replaced:false})], {today:'2026-12-19', approved:true});
  expect(k).toMatchObject({check:null, life:null}); expect(k.removed.date).toBe('2026-05-01');
});
test('RF2: lepas pasang on the same day shows the new device', () => {
  const k = kbCard([ev('kb_pasang','2018-01-01',{device:'iud_tembaga',life_years:10}), ev('kb_lepas','2026-05-01',{replaced:true}), ev('kb_pasang','2026-05-01',{device:'iud_hormonal_52',life_years:8})], {today:'2026-12-19', approved:true});
  expect(k.removed).toBeNull(); expect(k.device.device).toBe('iud_hormonal_52'); expect(k.life.date).toBe('2034-05-01');
});
test('anamnesa says IUD but no event: missing date; events win over anamnesa', () => {
  expect(kbCard([], {metodeKb:'iud', today:'2026-12-19', approved:true})).toMatchObject({missing_date:true, device:null});
  expect(kbCard([], {metodeKb:'pil', today:'2026-12-19', approved:true})).toBeNull();
  expect(kbCard([ev('kb_lepas','2026-05-01',{replaced:false})], {metodeKb:'iud', today:'2026-12-19', approved:true}).missing_date).toBe(false);
});
test('HPV 3-dose plan counts from dose 1; complete after last; 2-dose plan', () => {
  const h = hpvCard([ev('hpv_dosis','2026-09-10',{dose_no:1,planned_doses:3}), ev('hpv_dosis','2026-12-01',{dose_no:2,planned_doses:3})], {age:20, today:'2026-12-19', approved:true});
  expect(h.next).toEqual({dose_no:3, date:'2027-03-10', state:'upcoming'});
  expect(hpvCard([ev('hpv_dosis','2025-12-07',{dose_no:1,planned_doses:2}), ev('hpv_dosis','2026-06-07',{dose_no:2,planned_doses:2})], {age:12, today:'2026-12-19', approved:true})).toMatchObject({complete:true, next:null});
  expect(hpvCard([], {age:20, today:'2026-12-19', approved:true})).toMatchObject({empty:true});
  expect(hpvCard([], {age:27, today:'2026-12-19', approved:true})).toBeNull();
});
test('dueItems keys and texts', () => {
  const items = dueItems({
    screening:{next:{date:'2027-01-10', state:'upcoming'}},
    kb:{device:{device:'iud_tembaga'}, check:{date:'2027-01-05', state:'upcoming'}, life:{date:'2036-01-01', state:'upcoming'}},
    hpv:{next:{dose_no:2, date:'2027-01-02', state:'upcoming'}}
  });
  expect(items).toEqual(expect.arrayContaining([
    {key:'skrining', due_date:'2027-01-10', text:'Jadwal skrining leher rahim Anda sudah dekat.'},
    {key:'kb_kontrol', due_date:'2027-01-05', text:'Jadwal kontrol IUD Anda sudah dekat.'},
    {key:'kb_masa_pakai', due_date:'2036-01-01', text:'IUD Anda mendekati batas masa pakai.'},
    {key:'hpv_dosis_2', due_date:'2027-01-02', text:'Dosis vaksin HPV berikutnya sudah dekat.'}
  ]));
});
```
(`ev(kind, date, detail, extra)` is a test helper building `{id, kind, source:'staff', event_date, date_precision:'day', detail, ...extra}`; implant life text: `'Implan Anda mendekati batas masa pakai.'`.)

- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** with calendar-month arithmetic on the parts (`addMonths('2024-02-29', 12) -> '2025-02-28'`, clamp to month end). Month-precision events compute from the 15th. Ages are whole years at `today` (stage 1 `ageOn`). **Step 4: Run** → PASS. **Step 5: Commit** `feat(health-events): card and due-date rules`.

### Task 3: Database service

**Files:**
- Create: `staff/backend/services/PatientHealthEvents.js`
- Test: `staff/backend/tests/unit/PatientHealthEvents.test.js` (fake `db.query` recording SQL + params)

**Interfaces:**
- Consumes: Tasks 1-2.
- Produces: `createPatientHealthEvents({db, now})` → `{ listForPatient(patientId) -> event[] (live, newest first, detail parsed), create(patientId, input, {source, actorId, mrId}) -> event, update(id, patientId, input, {source, actorId}) -> event, voidEvent(id, patientId, {source, actorId, reason}) -> void, confirm(id, patientId, input, {actorId, mrId}) -> event (new staff row), billSuggestions(patientId) -> [{item_table, item_id, mr_id, date, item_name, suggestion}], dismiss(patientId, itemTable, itemId, actorId) -> void }`; errors are `HealthEventError(status, message)` with statuses 400 (validation message), 404 `'Catatan tidak ditemukan.'`, 409 `'Catatan sudah dihapus.'`. Singleton `getPatientHealthEvents()`.

- [ ] **Step 1: Failing tests:** every SELECT/UPDATE carries `patient_id = ?` with the given patient; **RF3:** `update`/`voidEvent` with `source:'patient'` on a row whose `source` is `staff` → 404 and no UPDATE issued; `confirm` inserts a staff row (mr_id given) then voids the patient row with reason `'Dikonfirmasi klinik'` in one transaction (`getConnection`, `beginTransaction`, `commit`); `confirm` on a staff row → 404; `billSuggestions` reads main and additional items of bills with status `confirmed` or `paid` for this patient, date = `COALESCE(accounting_date, DATE(created_at))`, drops items with a live staff event of the suggested kind within ±1 day of that date, drops dismissed items, drops items whose `billSuggestion(item_name)` is null.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** `today` = WIB date from `now()`. **Step 4: Run** → PASS. **Step 5: Commit** `feat(health-events): database service`.

### Task 4: Staff routes, access registry, activity log

**Files:**
- Create: `staff/backend/routes/health-events.js`
- Modify: `staff/backend/server.js` (`app.use('/api/health-events', createHealthEventsRouter())` next to `/api/pregnancies`), `staff/backend/config/accessControlRegistry.js`
- Test: `staff/backend/tests/unit/HealthEventsRoutes.test.js`

**Interfaces:**
- Consumes: Task 3, `assertCanClose` from `services/PregnancyEpisodeService`, `activityLogger.log`.
- Produces routes (all `verifyStaffToken`, no-store): `GET /patient/:patientId` → `{success, data:{events, metode_kb, age}}`; `GET /patient/:patientId/bill-suggestions`; `POST /patient/:patientId` `{kind, event_date, detail, mr_id}` (201); `PUT /:id` `{patient_id, ...}` (staff rows only; a patient row → 404); `DELETE /:id?patient_id=&reason=` (dokter/bidan, staff rows only); `POST /:id/confirm` `{patient_id, mr_id, ...overrides}` (dokter/bidan); `POST /patient/:patientId/bill-suggestions/dismiss` `{item_table, item_id}`.
- Registry: `'health-events': CRUD('medical_records.view', 'anamnesa.edit', 'anamnesa.edit', 'anamnesa.edit')` plus explicit entries for each route like the `pregnancies:` ones; confirm and dismiss → `anamnesa.edit`.
- Activity actions: `'health_event_create'`, `'health_event_update'`, `'health_event_void'`, `'health_event_confirm'`, `'health_bill_suggestion_dismiss'`; details `JSON.stringify({patient_id, event_id})` (dismiss: `{patient_id, item_table, item_id}`).

- [ ] **Step 1: Failing tests:** invalid patient id → 400 `'ID pasien tidak valid'`; a bidan may void and confirm, an admin gets 403 with the text `'Hanya dokter atau bidan yang dapat mengonfirmasi atau menghapus catatan'` (the route catches the `assertCanClose` error and answers with this text instead of the pregnancy wording); service errors map to their status; each write calls the logger once with the action above; `AccessControlCatalogRegistry` and `AccessControlParity` suites still pass.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** the new test plus `tests/unit/AccessControlCatalogRegistry.test.js tests/unit/AccessControlParity.test.js` → PASS. **Step 5: Commit** `feat(health-events): staff routes`.

### Task 5: Patient routes and cards in GET /api/patient/gyn-cards

**Files:**
- Create: `staff/backend/routes/patient-health-events.js`
- Modify: `staff/backend/server.js` (`/api/patient/health-events`), `staff/backend/security/patientRouteAccess.js`, `staff/backend/services/PatientGynCards.js`
- Test: `staff/backend/tests/unit/PatientHealthEventsRoutes.test.js`, extend `tests/unit/PatientGynCards.test.js`, `tests/unit/patientRouteAccess.test.js`

**Interfaces:**
- Consumes: Tasks 2-3; stage 1 `availability(patientId)`.
- Produces: `POST /api/patient/health-events` (201 `{success, data:event}`), `PUT /api/patient/health-events/:id`, `DELETE /api/patient/health-events/:id`; patient id from `req.patient.id`; when `availability` is false → 403 `'Kartu kesehatan belum dibuka untuk akun Anda.'`; source always `patient`. Whitelist rules: `createRule('POST', /^\/api\/patient\/health-events$/)`, `createRule('PUT'|'DELETE', /^\/api\/patient\/health-events\/\d+$/)`.
- `getCards` result gains `screening`, `kb`, `hpv` (Task 2 shapes, `approved: HEALTH_SCHEDULE_APPROVED`), each null when not shown; `kb` gets `metodeKb` from the newest gyn anamnesa already loaded for the cycle card; events from `listForPatient`.

- [ ] **Step 1: Failing tests:** a body `patient_id` is ignored (insert uses the token's id); **RF3** a staff row id on PUT/DELETE → 404; not available → 403 with the text above and no insert; pregnant patient still `available:false` with no `screening`; `getCards` passes `approved:false` today (so no `next`).
- [ ] **Step 2-4:** Run FAIL, implement, run PASS (also `PatientGynCardsRoutes.test.js`). **Step 5: Commit** `feat(health-events): patient routes and cards data`.

### Task 6: Resume medis

**Files:**
- Modify: `staff/backend/routes/medical-records.js`
- Test: extend `staff/backend/tests/unit/ResumeMatchesForms.test.js`, new cases in `tests/unit/ResumeMedisHealthEvents.test.js`

**Interfaces:**
- Consumes: Task 1 labels.
- Produces: `generateMedicalResume(identitas, records, billingItems, healthEvents = [])`; the route loads `SELECT ... FROM patient_health_events WHERE patient_id = ? AND mr_id = ? AND voided_at IS NULL ORDER BY event_date, id` (patient id from the loaded record or identitas) and passes it.

- [ ] **Step 1: Failing tests:** with events the resume contains the block

```
Skrining, KB & Vaksin HPV:
- Pap smear 12 Maret 2026: Normal
- Pasang IUD tembaga 12 Maret 2026 (masa pakai 10 tahun)
- Vaksin HPV dosis 1 dari 3: 12 Maret 2026
```
(`kb_kontrol`: `- Kontrol IUD/implan <date>`; `kb_lepas`: `- Lepas IUD/implan <date>` or `- Lepas pasang IUD/implan <date>`), placed after the Riwayat KB lines, and nothing when there are no events; `note` printed as `  Catatan: <note>` only in the staff resume. `ResumeMatchesForms` reads `METHOD_LABELS`, `RESULT_LABELS`, `DEVICE_LABELS` from the staff card source (Task 7) and fails if the resume does not use them.
- [ ] **Step 2-4:** FAIL, implement, PASS. **Step 5: Commit** `feat(resume): print health events of the visit`.

### Task 7: Staff card in the three anamnesa forms

**Files:**
- Create: `staff/public/scripts/sunday-clinic/components/shared/health-events-card.js`
- Modify: `components/gyn_repro/anamnesa-gyn_repro.js`, `components/gyn_special/anamnesa-gyn_special.js`, `components/obstetri/anamnesa-obstetri.js` (placeholder `<div id="health-events-card"></div>` after the "Riwayat KB" block; mount in `afterRender` / the obstetri mount path with the same dynamic-import pattern as the pregnancy history card); staff version bump (`index-adminlte.html` all `vNNN`, `staff/public/sw.js` `STAFF_PWA_VERSION`, Private Clinic page versions as in CLAUDE.md section 36)
- Test: `staff/backend/tests/unit/HealthEventsCard.test.js` (source-level + pure render helpers exported for tests)

**Interfaces:**
- Consumes: Task 4 routes; `PregnancyHistoryCard.patientIdOf/mrIdOf` logic (copy the two small readers, do not import the card); `window.isPregnancyCloserUser`, `window.hasAccountPermission('anamnesa.edit')`.
- Produces: `HealthEventsCard.mount(state)`; exported pure `renderLists(data, {canEdit, canConfirm}) -> html`, `renderSuggestions(list) -> html`; the same label objects as Task 1 (the test compares them with `constants/healthEvents.js`).

- [ ] **Step 1: Failing tests:** three lists titled "Skrining leher rahim", "KB (IUD/implan)", "Vaksin HPV"; source text "Klinik, DRDxxxx" / "Menurut pasien, <place>"; patient rows show "Konfirmasi" only when `canConfirm`; staff rows show "Hapus" only when `canConfirm`, "Ubah" when `canEdit`; suggestions show `Dari tagihan DRDxxxx <date>: <item name>` with "Catat" and "Abaikan"; all values escaped; labels equal the backend constants; the three forms contain the placeholder and the import; the form never adds health-event fields to the anamnesa save payload.
- [ ] **Step 2-4:** FAIL, implement (form: kind select, date defaulting to the visit date and `max=today`, method/result, device + life years for `iud_hormonal_lain`, dose number + planned doses defaulting from `defaultPlannedDoses` of the patient's age; "Lepas Pasang" option creates both rows), PASS. **Step 5: Commit** `feat(health-events): staff card in anamnesa, staff vNNN`.

### Task 8: Patient cards, Beranda lines and "Tambah riwayat"

**Files:**
- Create: `public/scripts/health-events-form.js`
- Modify: `public/scripts/gyn-cards-view.js`, `public/scripts/kesehatan-saya.js`, `public/styles/gyn-cards.css`; patient version bump everywhere (`public/sw.js` and every `?v=` of the old value)
- Test: extend `tests/unit/GynCardsView.test.js`, new `tests/unit/HealthEventsForm.test.js`, extend `tests/unit/KesehatanSayaPage.test.js`

**Interfaces:**
- Consumes: Task 5 data and routes.
- Produces: `renderPage` draws three more cards after the USG cards (texts below); `homeLines` adds one line per card that has a `next`/`check`/`life` date or is overdue; `health-events-form.js` exports `formHtml(kind, {today})`, `readForm(root) -> input`, `saveEvent(input, {token, fetchImpl, id}) -> {ok, message}`, `deleteEvent(id, {token, fetchImpl})`.
- Texts (exact): titles `Skrining leher rahim`, `KB`, `Vaksin HPV`; `Skrining berikutnya ± <Bulan Tahun>`; `Sudah waktunya skrining`; `Belum ada catatan skrining leher rahim`; `<device_label> · dipasang <date>`; `Kontrol berikutnya ± …`; `Masa pakai sampai ± …`; `Sudah waktunya kontrol IUD`; `Masa pakai sudah habis`; `<IUD|Implan> dilepas <date>`; `Tanggal pemasangan belum tercatat`; `Dosis <n> · <date> (Klinik Privat|Menurut pasien)`; `Dosis <n> diperkirakan ± …`; `Dosis <n> sudah waktunya`; `Vaksinasi HPV lengkap`; `Belum ada catatan vaksin HPV` (plan's call: wording not in the spec); `Masa pakai sudah habis` is also the plan's call; advice lines from Task 2; button `Tambah riwayat`; overdue states add the Booking button; Beranda lines (exact): `Skrining leher rahim · ± Maret 2029`; KB uses the earlier of check and life: `KB · kontrol ± Juli 2027` or `KB · masa pakai sampai ± Juli 2036`; `Vaksin HPV · dosis 2 ± Juni 2026`; an overdue item uses its overdue text after the title (`Skrining leher rahim · Sudah waktunya skrining`). Month-precision dates show month + year. Patient rows show "Ubah" / "Hapus"; staff rows none.

- [ ] **Step 1: Failing tests** for each text above, escaping, no `note` ever rendered, no next/overdue lines when the data has none (unapproved), save posts to `/api/patient/health-events` with the token and reloads the cards, a 403 shows its message.
- [ ] **Step 2-4:** FAIL, implement, PASS. **Step 5: Commit** `feat(gyn-cards): screening, KB and HPV cards with patient entries`.

### Task 9: Reminder job

**Files:**
- Create: `staff/backend/services/HealthReminderJob.js`
- Modify: `staff/backend/services/appointmentScheduler.js` (`cron.schedule('30 7 * * *', runHealthReminders, { timezone: 'Asia/Jakarta' })`)
- Test: `staff/backend/tests/unit/HealthReminderJob.test.js`

**Interfaces:**
- Consumes: Tasks 2-3, stage 1 `availability`, `pushNotificationService.sendToPatient(patientId, title, body, data)`.
- Produces: `createHealthReminderJob({db, env, now, cards, events, push, logger}).run() -> {patients, sent, skipped_past, waiting}`; exported `runHealthReminders()`.

Note: spec section 9's first bullet ("or up to 30 days past") is superseded by the spec's own go-live call in the same section: a due date first seen in the past is never reminded.

Rules: does nothing unless `env.GYN_REMINDERS_LIVE === 'true'` and `HEALTH_SCHEDULE_APPROVED`; patients = distinct `patient_id` with live events (plus none else); skip when `availability` false or a `pregnancies` row with `status='ongoing'` exists; per patient compute `dueItems` with `approved:true`; for items with `due_date < today` and no reminder row → insert row with `sent_at NULL`; items with `today <= due_date <= today+30` and no row → send the earliest-due one only (insert `patient_notifications` type `reminder`, title `Pengingat kesehatan`, message = item text, link `/kesehatan-saya.html`; push same title/body, data `{type:'reminder', url:'/kesehatan-saya.html'}`; then insert the reminder row with `sent_at = NOW()`); push failure is logged, never thrown; logs counts only.

- [ ] **Step 1: Failing tests:** gate off → no query; **RF5** three due items → one notification, one row; second run next day → the next item; past due → row with `sent_at` null, no notification; pregnant → nothing; insert uses `INSERT IGNORE` on the unique key so two processes cannot double-send.
- [ ] **Step 2-4:** FAIL, implement, PASS. **Step 5: Commit** `feat(health-events): daily reminder job (off by default)`.

### Task 10: Scratch-DB verifier, browser check, docs

**Files:**
- Create: `staff/backend/scripts/verify-health-events-isolated.js` (pattern of `verify-gyn-cards-isolated.js`: scratch DB, run the migration twice, real queries for Tasks 3, 5, 9), `staff/backend/tests/browser/health-events.cjs` (local server, mocked API, 390x844: patient page cards, add a month-only entry, edit/delete own; staff card list + suggestions on a fixture page)
- Modify: `CLAUDE.md` (new section after 89: tables, routes, rules, gates, deploy order "migration before ff-merge", versions), `docs/superpowers/specs/2026-12-19-gyn-cards-stage2-design.md` status line

- [ ] **Step 1:** Run the full unit suite on base and head; only the known environment failures may remain (compare the failing list).
- [ ] **Step 2:** Run the browser check with `CHROME_PATH` and `NODE_PATH` (CLAUDE.md section 89 note); fix what fails.
- [ ] **Step 3:** Commit `test: health events verifier, browser check, CLAUDE.md`.
- [ ] **Step 4 (deploy, after review):** stage the staff release, run the migration on the VPS, ff-merge, reload the backend, run the verifier on the VPS scratch DB, check live: staff card loads for a pilot patient, a patient entry saves and survives a fresh session (CLAUDE.md rule 9.5). Keep `GYN_REMINDERS_LIVE` off.
