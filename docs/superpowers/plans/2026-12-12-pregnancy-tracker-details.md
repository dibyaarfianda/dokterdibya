# Pregnancy Tracker Detail Cards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add per-trimester detail cards (latest USG, EFW chart, next control, check timeline, visits, weight + BP with patient-entered pre-pregnancy weight, prenatal yoga, danger signs) to `public/pregnancy-tracker.html`, fed by a new patient endpoint.

**Architecture:** Pure parsing/picking rules (`PregnancyTrackerDetailsRules.js`) under a DB service (`PregnancyTrackerDetails.js`) behind a factory router mounted at `/api/patient/pregnancy-tracker`. A dependency-free frontend module renders the cards after the existing tracker and USG photo card; cards 4 and 9 sit behind one constant until dr. Dibya approves their text.

**Tech Stack:** Node/Express, mysql2 (`db.query` → `[rows]`), Jest + supertest (CommonJS), vanilla ES module frontend.

**Spec:** `docs/superpowers/specs/2026-12-12-pregnancy-tracker-details-design.md`

## Global Constraints

- Skrining kelainan kongenital = **21–26 minggu** in every patient-visible string; never 18.
- Trimester rule = tracker's: weeks < 14 → 1, 14–27 → 2, ≥ 28 → 3.
- Visits counted: same patient AND `status IN ('finalized','amended')` AND (`pregnancy_id = <ongoing id>` OR (`pregnancy_id IS NULL` AND `mr_category = 'obstetri'` AND visit date ≥ HPHT)). A visit linked to another pregnancy never counts.
- HPHT = `pregnancies.hpht`, else `hpl − 280` days. All day math in WIB calendar days from `YYYY-MM-DD` strings (no `new Date('YYYY-MM-DD')`, no `toISOString()` for dates).
- Patient id only from `req.patient.id`. Patient responses send `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate`, `Pragma: no-cache`, `Expires: 0`.
- Pre-pregnancy weight: 30–200 kg, one decimal; stored per ongoing pregnancy.
- Existing `/api/patients/pregnancy-tracker`, Beranda and the "Foto USG Terakhir" card are unchanged.
- No pregnancy-outcome wording anywhere. Copy in Indonesian.
- Every new `public/` asset reference carries a `?v=` and `public/sw.js` `CACHE_VERSION` is bumped.
- Run jest locally (from `staff/backend`): `cmd //c "mklink /J node_modules D:\DAF-PROJECT\DOKTERDIBYA\staff\backend\node_modules"` once, then `JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false --runInBand --forceExit <files>`; remove the junction at the end with `cmd //c "rmdir node_modules"` (never `rm -r`).

## Review Focus

1. USG row saved with all four trimester objects and `''` everywhere except the active one → must use `current_trimester`, never "first non-empty object" (owner: Task 2, test `pickUsg ignores filled inactive tabs`).
2. Medify flat USG (`berat_janin: "1.200 gram"`, `presentasi: "Kepala"`) and Indonesian thousands separators in EFW → parsed to 1200 g (Task 2, `parseEfwGrams handles dots and units`).
3. A previous pregnancy's unlinked visits dated before this HPHT must not appear (Task 3, `excludes unlinked visits before HPHT and visits of another pregnancy`).
4. Draft visits must not leak values (Task 3, `ignores draft visits`).
5. Pre-weight PUT with no ongoing pregnancy, non-numeric, comma decimal ("55,5") or out-of-range body (Task 3 + Task 4 tests).

---

### Task 1: Migration for pre-pregnancy weight

**Files:**
- Create: `staff/backend/migrations/20261212_pregnancy_pre_weight.sql`

**Interfaces:**
- Produces: columns `pregnancies.pre_pregnancy_weight_kg DECIMAL(5,1) NULL`, `pregnancies.pre_pregnancy_weight_at DATETIME NULL`.

- [ ] **Step 1:** Write the migration in the guarded, re-runnable style of `migrations/20261125_pregnancy_patient_report.sql` (own procedure name `pregnancy_pre_weight_add_column_if_missing`, `DROP PROCEDURE` at the end).
- [ ] **Step 2:** Check no test enforces a migration list that needs updating: `grep -rln "20261125_pregnancy_patient_report" staff/backend/tests`. If one lists migrations, add the new file there too.
- [ ] **Step 3: Commit** `git commit -m "feat(db): pregnancies pre-pregnancy weight columns"`

### Task 2: Pure rules

**Files:**
- Create: `staff/backend/services/PregnancyTrackerDetailsRules.js`
- Test: `staff/backend/tests/unit/PregnancyTrackerDetailsRules.test.js`

**Interfaces (all pure, CommonJS):**
- `trimesterOf(weeks: number) -> 1|2|3`
- `hphtOf(pregnancy: {hpht, hpl}) -> 'YYYY-MM-DD'|null`
- `daysBetween(fromYmd, toYmd) -> number` (calendar days)
- `gaLabel(days: number) -> string` e.g. `"23 mgg 4 hr"`; `null` when days < 0 or > 315
- `parseEfwGrams(value) -> number|null` (first number; `.` as thousands separator when followed by 3 digits, `,` as decimal; "kg" → ×1000; keep only 50–6000)
- `parseWeightKg(value) -> number|null` (30–200, comma or dot decimal, 1 decimal)
- `parseBp(value) -> "120/80"|null` (`/^\s*(\d{2,3})\s*\/\s*(\d{2,3})/`)
- `pickUsg(recordData, visitDateYmd) -> null | { date, trimester_key: 'first'|'second'|'screening'|'third'|'flat', heart_rate, count, crl, efw_g, efw_text, presentation, afi }`
  - nested: object by `current_trimester` (`first→trimester_1`, `second→trimester_2`, `screening→screening`, `third→trimester_3`); `date` = its `date` or `visitDateYmd`; empty strings → null; `count` = `embryo_count` or `fetus_count`.
  - flat (no `current_trimester`, has `berat_janin|presentasi|ketuban|hasil_usg`): `trimester_key 'flat'`, `efw_text = berat_janin`, `presentation` mapped from `presentasi`, `afi = ketuban` as text, `date = visitDateYmd`.
  - presentation display: `cephalic → "Kepala di bawah"`, `breech → "Bokong"`, `shoulder → "Lintang"`, Medify text passed through trimmed.
  - returns null when no value at all is present.
- `pickNextBooking(sundayRows, hospitalRows, todayYmd) -> null | { date, time_label, location_label, is_walk_in }` — earliest `date ≥ today`; Klinik Privat rows: status in `confirmed|pending|pending_confirmation`, `location_label 'Klinik Privat'`, `time_label` = given `session_label` (walk-in → `'Walk-in'`); RS rows: status not in `cancelled|completed|no_show`, `location_label` from `locationDisplay(hospital_location).shortName` (`constants/visitLocations.js`), `time_label` = `appointment_time` `HH:MM` or null. Same date: Klinik Privat first.

- [ ] **Step 1: Write the failing tests** — at least:
  - `pickUsg ignores filled inactive tabs`: `current_trimester:'second'`, `trimester_1` fully filled, `trimester_2 {date:'2026-12-02', efw:'610', heart_rate:'148', presentation:'cephalic', afi:'12', fetus_count:'1'}` → `{date:'2026-12-02', trimester_key:'second', efw_g:610, heart_rate:'148', presentation:'Kepala di bawah', afi:'12', count:'1'}`.
  - `pickUsg first trimester` → `crl`, `heart_rate`, `count` from `embryo_count`, `efw_g:null`.
  - `pickUsg flat Medify` (`berat_janin:'1.200 gram', presentasi:'Kepala'`) → `efw_g:1200, trimester_key:'flat', date:visitDate`.
  - `pickUsg all empty → null`.
  - `parseEfwGrams handles dots and units`: `'1.200 gram'→1200`, `'610'→610`, `'1,2 kg'→1200`, `'abc'→null`, `'7000'→null`.
  - `parseWeightKg`: `'55,5'→55.5`, `'62.54'→62.5`, `'20'→null`, `''→null`.
  - `parseBp`: `'110/70'→'110/70'`, `'110 / 70 mmHg'→'110/70'`, `'-'→null`.
  - `gaLabel(165)→'23 mgg 4 hr'`, `gaLabel(-1)→null`; `hphtOf({hpht:null,hpl:'2027-03-10'})→'2026-06-03'`; `trimesterOf(13)=1, (14)=2, (27)=2, (28)=3`.
  - `pickNextBooking`: past rows dropped, cancelled dropped, earliest across sources wins, same-day Klinik Privat first, walk-in label.
- [ ] **Step 2:** Run: `... jest.js tests/unit/PregnancyTrackerDetailsRules.test.js` → FAIL (module not found).
- [ ] **Step 3:** Implement the module with the signatures above.
- [ ] **Step 4:** Run the same command → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(tracker): pure rules for pregnancy tracker detail cards"`

### Task 3: Service

**Files:**
- Create: `staff/backend/services/PregnancyTrackerDetails.js`
- Test: `staff/backend/tests/unit/PregnancyTrackerDetails.test.js` (fake db like `PatientPregnancyReportService.test.js`: regex-matched SELECTs, records calls)

**Interfaces:**
- Consumes: Task 2 functions; `findOngoingPregnancy` (`services/PregnancyTrackerDates.js`, but select also `pre_pregnancy_weight_kg` — do this with the service's own query, do not change `findOngoingPregnancy`); `getSessionSettings`, `getSessionLabelFromSettings` (`services/booking-session-settings.js`).
- Produces: `createPregnancyTrackerDetails({ db, now = () => new Date(), sessionSettings = getSessionSettings }) -> { getDetails(patientId), setPreWeight(patientId, rawWeight) }`, plus `getPregnancyTrackerDetails()` singleton using `../db`. Errors: `PregnancyTrackerDetailsError(status, code, message)`.
- `getDetails` → `null` when no ongoing pregnancy, else:
  `{ trimester, ga_days, pre_pregnancy_weight_kg, latest_usg, growth: [{date, ga_days, efw_g}], next_booking, visits: [{mr_id, date, ga_label, efw_g}], vitals: [{date, weight_kg, bp}], usg_done: {first: bool, screening: bool, third: bool} }`
  - visits newest first; growth oldest first, only `efw_g` non-null and trimester_key ≠ 'first'; vitals newest first, rows with neither value dropped; `latest_usg` = newest visit whose `pickUsg` is non-null; `usg_done.first` = any USG with key `first`, `.screening` = key `screening`, `.third` = key `third`.
  - Visit date = `DATE(created_at)` as `YYYY-MM-DD` (select it via `DATE_FORMAT(created_at, '%Y-%m-%d')`).
  - Queries: one pregnancy query; one visits query (constraint above); one `medical_records` query `WHERE mr_id IN (?) AND record_type IN ('usg','physical_exam')`; `sunday_appointments` (patient, `appointment_date >= today`, active statuses); `appointments` (patient, `hospital_location IS NOT NULL`, `appointment_date >= today`). Booking or settings failures → `next_booking: null` (log warn), never fail the whole call.
- `setPreWeight(patientId, raw)` → `{ pre_pregnancy_weight_kg }`; invalid → 400 `'Berat sebelum hamil harus 30–200 kg.'`; no ongoing pregnancy → 404 `'Data kehamilan belum tersedia.'`; `UPDATE pregnancies SET pre_pregnancy_weight_kg = ?, pre_pregnancy_weight_at = NOW() WHERE id = ? AND patient_id = ? AND status = 'ongoing'`.

- [ ] **Step 1: Write the failing tests** — at least: `returns null without an ongoing pregnancy`; `visits query keeps patient, status and pregnancy constraints` (assert SQL text contains `status IN ('finalized','amended')`, `pregnancy_id IS NULL`, `mr_category = 'obstetri'` and params `[patientId, pregnancyId, patientId, hphtYmd]` in the order you write); `excludes unlinked visits before HPHT and visits of another pregnancy` (fake db filters by those params); `ignores draft visits`; `builds latest_usg, growth, visits, vitals, usg_done from records`; `next_booking null when booking query throws`; `setPreWeight stores 55.5 from "55,5"`; `setPreWeight rejects 25 and "abc" with 400`; `setPreWeight 404 without ongoing pregnancy`; `pre_pregnancy_weight_kg returned as number`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run Task 2 + Task 3 tests → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(tracker): pregnancy tracker details service"`

### Task 4: Router, mount, whitelist

**Files:**
- Create: `staff/backend/routes/patient-pregnancy-tracker.js`
- Modify: `staff/backend/server.js` (after line 785), `staff/backend/security/patientRouteAccess.js` (next to lines 97-98)
- Test: `staff/backend/tests/unit/PatientPregnancyTrackerRoutes.test.js`, `staff/backend/tests/unit/patientRouteAccess.test.js`

**Interfaces:**
- Produces: `createPatientPregnancyTrackerRouter({ service, verifyPatientToken, logger })`; `GET /details` → `{success:true, data}` (`data` may be null); `PUT /pre-weight` body `{weight_kg}` → `{success:true, data:{pre_pregnancy_weight_kg}}`; service errors → their status + message; others → 500 `'Gagal memuat data kehamilan'`. Mounted at `/api/patient/pregnancy-tracker`.
- Whitelist: `createRule('GET', /^\/api\/patient\/pregnancy-tracker\/details$/)`, `createRule('PUT', /^\/api\/patient\/pregnancy-tracker\/pre-weight$/)`.

- [ ] **Step 1: Write the failing tests** mirroring `PatientPregnancyReportRoutes.test.js`: both routes 401 without session; GET uses `req.patient.id` and sends the three no-store headers; PUT passes `req.body.weight_kg` and patient id; a 400 service error keeps its message; route-access test: both paths allowed for a patient, `/api/patient/pregnancy-tracker/other` not.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement router (pattern of `routes/patient-visits.js`), mount in `server.js`, add the two rules.
- [ ] **Step 4:** Run the two test files + `patientRouteAccess.test.js` → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(tracker): patient pregnancy tracker details routes"`

### Task 5: Frontend module

**Files:**
- Create: `public/scripts/pregnancy-tracker-details.js` (no imports; ES `export`s)
- Modify: `public/styles/pregnancy-tracker-view.css` (new `.pt-view .pt-d-*` rules)
- Test: `staff/backend/tests/unit/PregnancyTrackerDetailsUi.test.js` (load with the `replace(/^export /gm,'')` + `new Function` pattern of `PatientHomeVisitCard.test.js`)

**Interfaces:**
- Produces:
  - `APPROVED_STATIC_CONTENT = false`
  - `YOGA_VIDEOS = { 2: [{id:'k1dNL03Ic_8', start:147}], 3: [{id:'cqdX0vKw4yw', start:33}, {id:'k1dNL03Ic_8', start:147}] }`
  - `TIMELINE` and `DANGER_SIGNS` = the spec appendix texts verbatim (`DANGER_SIGNS[1|2|3]` arrays)
  - `loadTrackerDetails({ token }) -> Promise<details|null>` (GET `/api/patient/pregnancy-tracker/details?_t=` with `Authorization` + `Cache-Control: no-cache`; any failure → null)
  - `savePreWeight({ token, weightKg }) -> Promise<{ok, value?, message?}>` (PUT `/api/patient/pregnancy-tracker/pre-weight`)
  - `renderDetailCards(details, { linkAttrs }) -> string` (HTML, all values escaped; card order 1, 2, 3, 4*, 5, 6, yoga, 9*; * only when `APPROVED_STATIC_CONTENT`)
  - `bindPreWeightForm(root, { token, onSaved })` (submit handler on `[data-pt-preweight]`)
- Card rules (spec "Frontend"): T1 card 1 shows Detak jantung, Jumlah janin, CRL; T2/T3 TBJ, Detak jantung, Posisi bayi, Air ketuban (`<n> cm`), with the USG date; missing → "—"; no USG → card omitted. Card 2 in T1: exactly `Grafik berat janin mulai tampil di trimester 2`; T2/T3 without points: `Belum ada data berat janin`; else inline SVG polyline (x = ga_days 84–280, y = efw_g 0–4000), `role="img"` + `aria-label`, no reference band. Card 3: booking → date (`DD Mon YYYY`), time label, location + "Lihat" → `/riwayat-kunjungan.html`; none → `Belum ada jadwal kontrol` + "Booking" → `/booking-appointment.html`. Card 5: max 6 visits + "Semua kunjungan" → `/riwayat-kunjungan.html`; hidden when empty. Card 6: latest weight and BP; change `+X kg sejak sebelum hamil` (with pre weight) or `sejak kunjungan pertama kehamilan ini` (without); form `Isi berat sebelum hamil` (input `type="number" step="0.1" min="30" max="200" inputmode="decimal"`, label, button `Simpan`) when pre weight is null, link `Ubah` otherwise. Yoga (T2/T3): button per video with `https://img.youtube.com/vi/<id>/hqdefault.jpg`, opening `https://www.youtube.com/watch?v=<id>&t=<start>s` in a new tab (`window.open(url,'_blank','noopener')`). Timeline (when approved): screening row text `USG skrining kelainan kongenital` + `21–26 minggu`; ticks from `usg_done`.
- Touch targets ≥ 44 px; text contrast ≥ 4.5:1 (use `#8a5300` for amber text).

- [ ] **Step 1: Write the failing tests** — at least: T1 renders the fixed chart text and no TBJ tile; T2 renders TBJ `610 g` and `Kepala di bawah`; no `latest_usg` → no USG card; `APPROVED_STATIC_CONTENT=false` → no `Tanda bahaya`/`skrining` text; with it flipped (string-replace in the test) → contains `21–26 minggu` and never `18`-week text (`/18\s*(–|-)\s*2\d\s*minggu/`); yoga absent in T1, 1 button in T2, 2 in T3 with `t=33s`; pre-weight null → form present; set → `sejak sebelum hamil`; HTML in a value is escaped; `loadTrackerDetails` returns null on 500 and on network error.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement module + CSS (match the mockup look: white panel, 18 px radius, `#3f5f53` text green).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5: Commit** `git commit -m "feat(portal): pregnancy tracker detail cards module"`

### Task 6: Wire into the page, versions

**Files:**
- Modify: `public/pregnancy-tracker.html` (imports ~line 214, `loadPregnancyData` ~238, new `loadTrackerDetailsCards`)
- Modify: `public/sw.js` (`CACHE_VERSION` → `20261212hamil1`; precache list if it lists scripts: add `/scripts/pregnancy-tracker-details.js`)
- Test: extend `PregnancyTrackerDetailsUi.test.js` with page assertions

**Interfaces:**
- Consumes: Task 5 exports.

- [ ] **Step 1: Write the failing tests:** page imports `/scripts/pregnancy-tracker-details.js?v=20261212hamil1`; `pregnancy-tracker-view.js` and its CSS link get `?v=20261212hamil1`; details load only inside the `data.source === 'server'` branch; container is a new `<section id="tracker-details">` placed after `#tracker-content`'s section; `sw.js` has `CACHE_VERSION = '20261212hamil1'`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement: after `loadTrackerUsg(trackerData)`, call `loadTrackerDetailsCards()` → `loadTrackerDetails({token:getToken()})` → render into the section → `bindPreWeightForm(section, {token, onSaved: loadTrackerDetailsCards})` (toast `Berat sebelum hamil tersimpan`). Null → section empty.
- [ ] **Step 4:** Run all new test files + `PatientHomeVisitCard.test.js` `RiwayatKunjunganPage.test.js` `WebHardeningPlan.test.js` → PASS. Then run the full unit suite on this branch and on `origin/main` and compare the failing lists (CLAUDE.md §56 lesson): no new failures.
- [ ] **Step 5:** Browser check of the page via the local harness with a stubbed details response for T1, T2, T3 at 390 px width (memory `local_staff_ui_harness`); fix layout faults.
- [ ] **Step 6: Commit** `git commit -m "feat(portal): show pregnancy tracker detail cards; patient 20261212hamil1"`

### Task 7: Deploy and live verification

- [ ] **Step 1:** Merge to `main`, push.
- [ ] **Step 2:** On the VPS, run `20261212_pregnancy_pre_weight.sql` BEFORE the ff-merge; verify with `DESCRIBE pregnancies`.
- [ ] **Step 3:** Deploy by bundle + `git merge --ff-only` (CLAUDE.md §42 deploy note); `pm2 reload ecosystem.config.js --only dibyaklinik-backend`.
- [ ] **Step 4:** With a short JWT for Test Pasien P2026669: `GET /api/patient/pregnancy-tracker/details` → 200 (data or null), headers no-store; `PUT .../pre-weight` `{weight_kg:"55,5"}` then GET shows 55.5; then clear it back to NULL in the DB (test data).
- [ ] **Step 5:** Count real coverage (read-only SQL, with user OK): ongoing pregnancies with ≥ 1 qualifying visit having a USG / a weight. Report the numbers.
- [ ] **Step 6:** Update CLAUDE.md with a short section (endpoint, rules, switch, versions) and commit.
