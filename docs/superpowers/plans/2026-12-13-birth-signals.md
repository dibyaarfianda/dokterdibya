# Birth Signals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Notice signs that a patient has delivered while her pregnancy is still `ongoing`, ask staff or the patient, and record the real birth date and delivery method.

**Architecture:** A pure rule module (`BirthSignals.js`) decides the signs. One service (`BirthSignalService.js`) loads the data and feeds the visit page, the watch list and the patient report guard. Closing still goes through the existing `markPatientDelivered` and `PatientPregnancyReportService`.

**Tech Stack:** Node/Express, mysql2 (`db.query` → `[rows]`), Jest (CommonJS), vanilla JS frontend (ES modules on the visit page, IIFE in the portal and Kelola Pasien), SweetAlert2 in the staff panel.

**Spec:** `docs/superpowers/specs/2026-12-13-birth-signals-design.md`

## Global Constraints

- No sign ever closes a pregnancy. Only dokter/bidan (`assertCanClose`) or the patient's own report does.
- All day math on WIB calendar days as `YYYY-MM-DD` strings, with `datingOf`, `dayNumber`, `toDateString`. Never `toISOString()` on a date.
- Signs need ≥ 140 days (20 weeks) since HPHT, both today and on the visit's date.
- `report_snoozed_until >= today` hides every sign everywhere. "Masih hamil" = today + 7 days (`snoozeUntil`).
- Look up visits by `patient_id`, at every `visit_location`; never through `pregnancy_id`. Join `medical_records` on `mr_id` AND `patient_id`.
- SC schedules are matched by patient id, or by an `mr_id` of that patient when the schedule has no patient id. Never by name.
- Patient responses never name an outcome. Logs hold ids and sign codes only. Tests and commits use made-up names.
- Copy in Indonesian, exactly as in the spec. No migration.
- No `Co-Authored-By` in commits.
- `index-adminlte.html` (< 315000 bytes) and `patient-menu-shell.js` (< 176000) have size tests: put nothing new in them except version strings.
- Jest, from `staff/backend`: once `cmd //c "mklink /J node_modules D:\DAF-PROJECT\DOKTERDIBYA\staff\backend\node_modules"`, then `JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false --runInBand --forceExit <files>`. At the end `cmd //c "rmdir node_modules"`, never `rm -r`. Below, "Run X" means this command with file X.

## Review Focus

1. A rescheduled operation (old date passed, new active date ahead) must not ask (Task 1, `sc_passed is silent when a later SC is active`).
2. "R/ TB post op", "Post Date", "Riwayat post SC" in a pregnant patient must not ask (Task 1, wording table).
3. A newly pregnant returning mother must still get her HPHT question and a new pregnancy (Task 5, `pasca_salin absent: HPHT still asked`).
4. Double click, or staff and patient closing at the same time: one closed row, the second gets 409 or attaches, never a second pregnancy (Task 2 and Task 4 tests).
5. An old cached Kelola Pasien page sends no body: 400 with a reload hint, nothing written (Task 2).

## File map

| File | Responsibility |
|---|---|
| Create `staff/backend/constants/caesareanOperation.js` | the one test "is this operation an SC" |
| Create `staff/backend/services/BirthSignals.js` | pure rules and texts |
| Create `staff/backend/services/BirthSignalService.js` | queries, visit answer, watch list, snooze |
| Modify `staff/backend/services/{MarkDelivered,PregnancyEpisodeService,PatientPregnancyReportService,PatientPregnancyReportRules,PreAnamnesaRules,PreAnamnesaRecorder,SurgeryService}.js` | see tasks |
| Modify `staff/backend/constants/preAnamnesaCatalog.js` | complaint `pasca_salin` |
| Modify `staff/backend/routes/{patients,pregnancies,patient-pregnancy-report}.js`, `config/accessControlRegistry.js` | endpoints |
| Create `staff/public/scripts/shared/birth-form.js` | IIFE, `window.BirthForm`; used by both staff pages |
| Create `staff/public/scripts/sunday-clinic/components/shared/birth-signal-line.js` | the line on the visit page |
| Modify `staff/public/scripts/legacy/patient-tools.js`, `sunday-clinic/main.js`, `components/obstetri/anamnesa-obstetri.js`, `shell/feature-loader.js` | wiring |
| Modify `public/scripts/{pregnancy-report-prompt,siapkan-kunjungan}.js`, `public/siapkan-kunjungan.html` | portal |

---

### Task 1: Sign rules

**Files:** Create `constants/caesareanOperation.js`, `services/BirthSignals.js`; modify `services/SurgeryService.js` (use the shared test); test `tests/unit/BirthSignals.test.js`.

**Interfaces — Produces:**
- `isCaesareanOperation(parts: Array<string|null>) → boolean` (the regex now inside `getPlannedScByMrId`, moved unchanged)
- `matchesPostnatalText(text) → boolean`
- `isPostnatalForm({ complaints: string[], answers: object }) → boolean`
- `computeBirthSignals({ pregnancy, today, schedules, visits, forms, hplGraceDays = 0 }) → [{ code, text }]`, order `sc_passed`, `past_hpl`, `postnatal_text`, `postnatal_form`.
  `schedules: [{ surgery_date, location, status }]` (SC only), `visits: [{ date, diagnosis, complaint }]`, `forms: [{ date, complaints, answers }]`. With `hplGraceDays = 14` the HPL code is `past_hpl_14`.
- `birthPrefill({ pregnancy, today, schedules }) → { ended_on, delivery_method, delivery_place } | null` from the newest passed SC (`'SC (Caesar)'`, place = label from `constants/visitLocations.js`).

- [ ] **Step 1: Write the failing tests**

```js
const preg = { status: 'ongoing', hpht: '2026-03-17', hpl: '2026-12-22', report_snoozed_until: null };
const sc = (d, status = 'planned') => ({ surgery_date: d, location: 'rsia_melinda', status });
const codes = o => computeBirthSignals({ pregnancy: preg, today: '2026-12-13', schedules: [], visits: [], forms: [], ...o }).map(s => s.code);

test.each(['Post SC', 'Post SC 21 hari', 'post-partum spt B', 'Postpartum Perineal', 'Kontrol pasca SC 2 bulan', 'Post spontan', 'Masa nifas', 'P2002 Post SC'])
    ('%s is postnatal', t => expect(matchesPostnatalText(t)).toBe(true));
test.each(['R/ TB post op', 'R/ ADO + PDA post koreksi', 'Post Kistektomi Bilateral', 'Post Date', 'Post kuretase 3x', 'Post Foley Balon', 'Riwayat post SC', 'R/ Post SC', 'bekas SC', 'postscript', '', null])
    ('%s is not', t => expect(matchesPostnatalText(t)).toBe(false));

test('passed SC', () => expect(codes({ schedules: [sc('2026-12-01')] })).toEqual(['sc_passed']));
test('SC today is not passed yet', () => expect(codes({ schedules: [sc('2026-12-13')] })).toEqual([]));
test('sc_passed is silent when a later SC is active', () => expect(codes({ schedules: [sc('2026-12-01'), sc('2026-12-20')] })).toEqual([]));
test.each(['cancelled', 'postponed'])('%s schedule never counts', s => expect(codes({ schedules: [sc('2026-12-01', s)] })).toEqual([]));
test('SC before 20 weeks belongs to another pregnancy', () => expect(codes({ schedules: [sc('2026-07-01')] })).toEqual([]));
test('HPL day itself is silent, the day after asks', () => {
    expect(codes({ today: '2026-12-22' })).toEqual([]);
    expect(codes({ today: '2026-12-23' })).toEqual(['past_hpl']);
});
test('watch list waits 14 full days', () => {
    expect(codes({ today: '2027-01-05', hplGraceDays: 14 })).toEqual([]);
    expect(codes({ today: '2027-01-06', hplGraceDays: 14 })).toEqual(['past_hpl_14']);
});
test('snooze hides all until the day after it', () => {
    const p = { ...preg, report_snoozed_until: '2026-12-13' };
    expect(codes({ pregnancy: p, schedules: [sc('2026-12-01')] })).toEqual([]);
    expect(codes({ pregnancy: p, today: '2026-12-14', schedules: [sc('2026-12-01')] })).toEqual(['sc_passed']);
});
test('undated or ended pregnancy has no sign', () => {
    expect(codes({ pregnancy: { status: 'ongoing' }, schedules: [sc('2026-12-01')] })).toEqual([]);
    expect(codes({ pregnancy: { ...preg, status: 'ended' }, schedules: [sc('2026-12-01')] })).toEqual([]);
});
test('visit text and forms, only at 20 weeks or later', () => {
    expect(codes({ visits: [{ date: '2026-12-06', diagnosis: 'Post SC', complaint: '' }] })).toEqual(['postnatal_text']);
    expect(codes({ visits: [{ date: '2026-05-01', diagnosis: 'Post SC', complaint: '' }] })).toEqual([]);
    expect(codes({ forms: [{ date: '2026-12-13', complaints: ['pasca_salin'], answers: {} }] })).toEqual(['postnatal_form']);
});
test('surgery form counts only for SC up to 6 weeks ago', () => {
    const f = waktu => isPostnatalForm({ complaints: ['pasca_operasi'], answers: { jenis_operasi: 'sesar', waktu_operasi: waktu } });
    expect(['kurang_1_minggu', '1_2_minggu', '3_6_minggu'].map(f)).toEqual([true, true, true]);
    expect(['lebih_6_minggu', 'tidak_tahu', undefined].map(f)).toEqual([false, false, false]);
});
test('texts and prefill', () => {
    const o = { pregnancy: preg, today: '2026-12-13', schedules: [sc('2026-12-01')], visits: [], forms: [] };
    expect(computeBirthSignals(o)[0].text).toBe('Rencana SC 1 Desember 2026 di RSIA Melinda sudah lewat.');
    expect(birthPrefill(o)).toEqual({ ended_on: '2026-12-01', delivery_method: 'SC (Caesar)', delivery_place: 'RSIA Melinda' });
});
```

- [ ] **Step 2:** Run `BirthSignals`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Texts: HPL `HPL 22 Desember 2026 sudah lewat.`; visit text `Kunjungan ini tercatat setelah persalinan.`; form `Pasien memilih kontrol setelah melahirkan.` Text pattern: `\b(?:post|pasca)[\s-]*(?:sc|partum|salin|persalinan|melahirkan|spontan)\b|\bnifas\b`, case-insensitive, testing every match; skip a match whose preceding text ends in `riwayat`, `r/` or `bekas`.
- [ ] **Step 4:** Run `BirthSignals`, `SundayClinicPlannedSc`, `SundayClinicCancelPlannedSc`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(pregnancy): rules for signs that a patient has delivered`.

### Task 2: "Sudah Lahir" takes the facts (server)

**Files:** Modify `services/MarkDelivered.js`, `services/PregnancyEpisodeService.js` (`endOngoing`), `routes/patients.js:1709`; test `MarkDeliveredPregnancy.test.js`, `PregnancyEpisodeService.test.js`.

**Interfaces — Produces:** `markPatientDelivered({ db, episodes, patientId, actor, today, birth })`, `birth = { ended_on, delivery_method, delivery_indication, delivery_place, babies }`. Route body = `birth`. `endOngoing` payload accepts `delivery_place` (trimmed, ≤ 120, null when empty) and writes the column only when the key is present.

- [ ] **Step 1: Write the failing tests** (update the existing calls to pass `birth`)

```js
const birth = { ended_on: '2026-11-18', delivery_method: 'SC (Caesar)', delivery_indication: 'Letak sungsang', delivery_place: 'RSIA Melinda', babies: [{ weight_g: 2965, sex: 'P', alive: true }] };
// with an ongoing pregnancy { id: 3, status: 'ongoing', hpht: '2026-03-01' }:
// 1. endOngoing receives { outcome: 'lahir_hidup', ...birth, linkTable, linkId }, and the card INSERT params hold '2026-11-18' (no CURDATE()).
// 2. a reused linked card is not updated (no UPDATE birth_congratulations).
// 3. birth undefined, {} , no ended_on, or no delivery_method -> { status: 400, body: { success: false,
//    message: 'Isi tanggal dan cara lahir. Muat ulang halaman bila formulir tidak muncul.' } } and getConnection never called.
// 4. ended_on after today -> 400 'Tanggal lahir tidak boleh di masa depan.'
// 5. ended_on at 19 weeks and at 46 weeks -> 400 'Tanggal lahir tidak sesuai dengan usia kehamilan ini. Periksa kembali tanggalnya.', rolled back.
// 6. no ongoing row: the week check is skipped, endOngoing is still called.
// PregnancyEpisodeService: endOngoing stores delivery_place; SC without indication still throws 400;
//    '#4 two mark-delivered calls within 3 days' still yields one pregnancy.
```

- [ ] **Step 2:** Run both suites. Expected: the new cases FAIL.
- [ ] **Step 3: Implement.** Load `hpht, hpl` in the locked pregnancies query; week check with `gaWeeksAt(datingOf(ongoing).hpht, ended_on)`, limits 20 and 45. The route passes `birth: req.body`.
- [ ] **Step 4:** Run both suites plus `PregnancyCloseRoles`, `BirthReportLinking`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(pregnancy): Sudah Lahir records the real birth date and delivery method`.

### Task 3: Signal service, staff endpoints, watch list

**Files:** Create `services/BirthSignalService.js`; modify `routes/pregnancies.js`, `config/accessControlRegistry.js`; test `BirthSignalService.test.js`, `PregnancyRoutes.test.js`, `AccessControlParity.test.js`.

**Interfaces**
- Consumes: Task 1.
- Produces `createBirthSignalService({ db, now }) →`
  - `forVisit(patientId, mrId) → null | { pregnancy_id, hpht, hpl, signals, prefill }`
  - `watchList() → [{ patient_id, full_name, pregnancy_id, reason, can_close: true }]`
  - `scPassed(conn, pregnancyRow) → boolean` (used by Task 4; runs on the given connection)
  - `markStillOngoing(patientId, pregnancyId, actor) → { snoozed_until }`

- [ ] **Step 1: Write the failing tests** (fake db keyed on SQL, as in `PatientPregnancyReportService.test.js`)

```js
// forVisit: null when mrId is not the patient's newest record (any location); null without an ongoing row;
//   mrId of another patient -> PregnancyEpisodeError 404; uses only this visit's text and form;
//   a visit in gyn_special with no pregnancy_id still gives postnatal_text.
// watchList: one row per pregnancy; reason = first signal text; uses hplGraceDays 14 and visits/forms of the last 60 days;
//   at most 5 queries for 200 ongoing pregnancies (assert db.query call count).
// markStillOngoing: sets report_snoozed_until '2026-12-20' for today '2026-12-13' only while status='ongoing',
//   else PregnancyEpisodeError 409 'Data kehamilan sudah berubah. Muat ulang halaman.'; role admin -> 403.
// routes: GET /patient/P1/birth-signal?mr_id=DRD1 -> { success, data }; missing mr_id -> 400;
//   POST /patient/P1/still-ongoing { pregnancy_id } -> 200; GET /needs-review returns watchList rows before listNeedsReview rows,
//   without a duplicate pregnancy_id; a failing watchList still returns listNeedsReview.
// registry: GET birth-signal = 'medical_records.view', POST still-ongoing = 'patients.edit'.
```

- [ ] **Step 2:** Run the suites. Expected: FAIL.
- [ ] **Step 3: Implement.** SC query: `surgery_schedules` left join `surgery_operation_types`, patient link as in `getPlannedScByMrId` (including its "conflict" exclusion), filtered by `isCaesareanOperation`. `surgery_schedules.patient_id`/`mr_id` need an explicit `COLLATE utf8mb4_unicode_ci`. Forms: `patient_pre_anamnesa` with `status='submitted'` joined through `sunday_clinic_records.appointment_id`.
- [ ] **Step 4:** Run the suites. Expected: PASS.
- [ ] **Step 5:** Commit `feat(pregnancy): birth signals for the visit page and the watch list`.

### Task 4: Patient report asks earlier

**Files:** Modify `services/PatientPregnancyReportService.js`, `services/PatientPregnancyReportRules.js`, `routes/patient-pregnancy-report.js`, `public/scripts/pregnancy-report-prompt.js`; test the matching three suites and `PregnancyReportPromptUi.test.js`.

**Interfaces**
- Consumes: `scPassed(conn, row)`.
- Produces: `status(patientId) → { ask, hpht, reason: 'sc' | 'hpl' | null }` (`'hpl'` wins when both hold); `GET /status` returns `reason`. `window.PregnancyReportPrompt.openFor({ hpht, answer, onDone, onLater })`: opens at the form of `answer`, shows "Nanti saja", never reloads the page, calls `onDone('closed' | 'snoozed')`.

- [ ] **Step 1: Write the failing tests**

```js
// service.status: SC yesterday, HPL ahead -> { ask: true, reason: 'sc' }; snoozed -> ask false; scPassed throwing -> falls back to the HPL rule.
// service.submit: accepted before HPL with scPassed; accepted with an active-booking form (draft or submitted) holding 'pasca_salin'
//   at >= 20 weeks; same form at 19 weeks, or on a past/cancelled booking -> 409; neither -> 409 as today;
//   a second submit after closing -> 409; body.reason or body.source changes nothing.
// UI: reason 'sc' -> subtitle starts 'Tanggal rencana operasi di catatan kami sudah lewat.'; 'hpl' or missing -> today's text;
//   openFor({answer:'lahir_sehat'}) renders the birth form, 'Kembali' reaches the other answers, 'Nanti saja' calls onLater,
//   success calls onDone('closed') and location.reload is not called.
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** Active booking = same patient, `confirmed|pending|pending_confirmation`, date ≥ today. The guard runs inside the existing transaction after the row lock.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(portal): ask about the birth from the day after the planned SC`.

### Task 5: "Kontrol setelah melahirkan" in Siapkan Kunjungan

**Files:** Modify `constants/preAnamnesaCatalog.js`, `services/PreAnamnesaRules.js`, `services/PreAnamnesaRecorder.js`, `services/PreAnamnesaService.js`, `public/scripts/siapkan-kunjungan.js`, `public/siapkan-kunjungan.html`, `staff/public/scripts/sunday-clinic/components/obstetri/anamnesa-obstetri.js`, `staff/public/scripts/sunday-clinic/main.js`; test the `PreAnamnesa*` suites.

**Interfaces — Produces:** complaint `{ code: 'pasca_salin', label: 'Kontrol setelah melahirkan' }` after `usg_skrining`, question `text('keluhan_pasca_salin', 'Apa keluhan Anda sekarang?')`, sentence `Kontrol setelah melahirkan, keluhan: {keluhan_pasca_salin}`. Form response adds `birth_report: { hpht } | null` (an ongoing pregnancy at ≥ 20 weeks and `pasca_salin` picked). Saved anamnesa carries `pasca_salin: true`.

- [ ] **Step 1: Write the failing tests**

```js
// catalog: the complaint exists in obstetri only, no option with danger.
// rules: with ['pasca_salin'] and no ongoing pregnancy, buildQuestions has no 'hpht';
//   'pasca_salin absent: HPHT still asked' -> ['kontrol_rutin'], is_returning true, no ongoing_hpht -> 'hpht' present.
// rules.buildProposal with pasca_salin gives no hpht field even when known.ongoing_hpht is set.
// recorder.buildAnamnesa with pasca_salin and dating -> hpht '', hpl '', usia_kehamilan '', pasca_salin true;
//   without it the result is unchanged (no pasca_salin key).
// service: birth_report as above; null when the pregnancy is closed or below 20 weeks.
// page: on "Lanjut" from the complaint step with birth_report set, PregnancyReportPrompt.openFor is called once per page view with
//   { answer: 'lahir_sehat' }; onDone re-reads the form from the server keeping the answers; onLater goes to the next step.
// staff form: prefillFromUsg returns before any request when anamnesa.pasca_salin === true; saveAnamnesa sends pasca_salin: true back.
```

- [ ] **Step 2:** Run all `PreAnamnesa` suites. Expected: new cases FAIL.
- [ ] **Step 3: Implement.** The page saves the draft (`save()`) before opening the report, because the server guard reads it. Add the `pregnancy-report-prompt.js` script tag before `siapkan-kunjungan.js`. If the prompt script is missing, go on to the next step.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(pre-anamnesa): complaint 'Kontrol setelah melahirkan' opens the birth report`.

### Task 6: Staff birth form and Kelola Pasien

**Files:** Create `staff/public/scripts/shared/birth-form.js`; modify `legacy/patient-tools.js`, `shell/feature-loader.js` (load the form before `patient-tools.js`); test `BirthFormUi.test.js`, `KelolaPasienPregnancies.test.js`, `PregnancyCloseRoles.test.js`.

**Interfaces — Produces** (`window.BirthForm`):
- `open({ patientName, hpht, prefill }) → Promise<birth | null>`
- `submit(patientId, birth) → Promise<result>` (POST `/api/patients/:id/mark-delivered`, throws with the server message)
- `stillPregnant(patientId, pregnancyId) → Promise<void>` (POST `still-ongoing`)

- [ ] **Step 1: Write the failing tests** (jsdom, stubbed `Swal.fire` that runs `didOpen`/`preConfirm`, as in `PregnancyHistoryCardUi.test.js`)

```js
// the date starts empty without prefill and has max = today; prefill fills date, 'SC (Caesar)' and place.
// preConfirm messages: 'Tanggal lahir wajib diisi', 'Cara lahir wajib diisi', 'Indikasi wajib diisi untuk persalinan SC/Vakum/Forceps'.
// returned babies: [{ weight_g: 2965, sex: 'P', alive: true }]; empty baby rows are dropped.
// a patient name with <img onerror> is escaped.
// markAsDelivered: closer role only; cancel sends nothing; success keeps today's row update; a failed save shows the server message and re-enables the button.
// review rows with can_close show 'Sudah Lahir' and 'Masih hamil' for a closer, neither for others; both reload the panel afterwards.
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** as an IIFE so both the legacy page and the visit page can load it. Fields in order: Tanggal lahir, Cara lahir, Indikasi (shown for SC/Vakum/Forceps), Tempat lahir (opsional), Bayi (opsional). Title `Data kelahiran`, confirm `Simpan`. `pregnancy-history-card.js` keeps its own general form; `markAsDelivered` drops its old confirm dialog.

  **Deviation from the spec, for the reviewer:** the spec says to move the existing end form. That form is an ES module covering losses, external history and edits; a small birth-only form is safer than rebuilding it for the legacy page. Same fields, same server rules.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(staff): birth form for Sudah Lahir and the watch list`.

### Task 7: The line on the visit page

**Files:** Create `sunday-clinic/components/shared/birth-signal-line.js`; modify `sunday-clinic/main.js`; test `BirthSignalLineUi.test.js`.

**Interfaces**
- Consumes: `GET …/birth-signal`, `window.BirthForm`, `window.isPregnancyCloserUser`.
- Produces: `refreshBirthSignalLine({ patientId, mrId, isCurrent })`, rendering into `<div id="birth-signal-line"></div>` placed by `render()` between the category badge and the section.

- [ ] **Step 1: Write the failing tests**

```js
// signals -> text 'Kehamilan masih tercatat berjalan. Sudah lahir?' plus every signal text; data null or an error -> empty.
// closer: buttons 'Isi data kelahiran' and 'Masih hamil'; other staff: 'Beri tahu dokter atau bidan.' and no button.
// 'Isi data kelahiran' passes hpht and prefill; a saved birth re-mounts PregnancyHistoryCard when present and empties the line.
// isCurrent() false when the answer arrives (staff opened another DRD) -> nothing is rendered.
// main.js calls it without await in render(), and again after every successful section save and after closing.
```

- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement.** Cache the last answer per `mrId` for section switches and refresh it in the background. Style: Bootstrap `alert`, text colour `#8a5300` (the `.text-warning` yellow is unreadable on white). Load `birth-form.js` on first use with the `STAFF_CACHE_VERSION` query.
- [ ] **Step 4:** Run, plus `SundayClinicWave5Modularity`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(private-clinic): ask to close a pregnancy when a visit shows signs of a birth`.

### Task 8: Verify and release

- [ ] **Step 1:** `git fetch`, merge `origin/main`. Bump the staff version (next unused after v564; check `/var/www/dokterdibya-staff-releases`) and the patient version everywhere the old string appears under `public/`.
- [ ] **Step 2:** Run the full unit suite on `origin/main` and on this branch. Expected: no test fails on the branch that passes on main.
- [ ] **Step 3:** On the VPS, run the `BirthSignalService` queries read-only against production. Expected: no collation error, under 300 ms, and a watch list that matches the 7 known pregnancies, less any closed since. `EXPLAIN` first; no name is printed in full.
- [ ] **Step 4:** Browser check of the visit line, the birth form and the portal prompt with stubbed data at 375 px and desktop width.
- [ ] **Step 5:** Request a code review of the whole branch; fix what it finds.
- [ ] **Step 6:** Deploy with the runbook (`deployment/STAFF_ASSET_RELEASES.md`): stage, pre-verifier, push main, ff-merge, `pm2 reload` as root, post-verifier.
- [ ] **Step 7:** Live check with the test patient only: temporary SC schedule dated yesterday and an ongoing pregnancy → portal asks; "Masih hamil" hides it; the visit line appears for dokter. Then remove the test rows and confirm they are gone.
- [ ] **Step 8:** Add a CLAUDE.md section with the rules and versions; commit and push.
