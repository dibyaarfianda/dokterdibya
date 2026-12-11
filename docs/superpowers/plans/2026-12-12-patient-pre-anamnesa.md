# Patient Pre-Visit Anamnesa ("Siapkan Kunjungan") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A patient with a Private Clinic booking answers complaint-driven anamnesa questions in the portal; staff accept the answers into the ERM anamnesa form of the visit category.

**Architecture:** A backend catalog holds all questions and the mapping to ERM keys. Pure rules turn catalog + known data into a question list (patient side) and a proposal (staff side). Answers live in their own table keyed by `appointment_id`; the module never writes `medical_records` or `pregnancies`. The patient page renders what the server sends. A shared staff panel fills the existing form inputs; the existing "Simpan" saves.

**Tech Stack:** Node/Express, MySQL (mysql2), Jest + supertest (`staff/backend/tests/unit`), vanilla JS (patient portal native shell, staff ES modules), node-cron.

**Spec:** `docs/superpowers/specs/2026-12-12-patient-pre-anamnesa-design.md` (read it fully before any task).

## Global Constraints

- No new field in the three ERM anamnesa forms; no change to resume medis, the 4 booking steps, `patient-intake.html`, or the Android app.
- No AI calls.
- The module never writes `medical_records` or `pregnancies`.
- The staff anamnesa form must render and save exactly as before when no pre-anamnesa exists.
- Patient-facing: deployed OFF. `PRE_ANAMNESA_LIVE=true` turns it on; `PRE_ANAMNESA_PATIENTS` (comma-separated patient ids, empty = everyone) limits it.
- Patient responses: `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate`, `Pragma: no-cache`, `Expires: 0`. Patient id only from `req.patient.id`. Every patient route whitelisted in `security/patientRouteAccess.js`.
- snake_case keys. Dates are WIB calendar days as `'YYYY-MM-DD'`; never `toISOString()` for date-only values; never `new Date('YYYY-MM-DD')` for day math.
- `patient_notifications.type` is `'system'`.
- No runtime `CREATE TABLE` / `ALTER TABLE` outside `migrations/`.
- Patient pages: viewport `width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover`; no dr. Dibya logos; no `vh` units; red counts never show 0.
- Byte budgets: do not add markup or helpers to `public/scripts/patient-menu-shell.js` (about 210 bytes left) or `staff/public/index-adminlte.html`; use modules. Import one module with the SAME `?v=` specifier everywhere.
- UI wording: "Private Clinic" in docs, "Klinik Privat" in Indonesian UI. Staff warning text colour `#8a5300`.
- Staff functions used in `onclick` must be exported to `window`; prefer `addEventListener`.
- Commit messages: no `Co-Authored-By` line (project CLAUDE.md). Commit and push after every task.
- Run tests from `staff/backend`: `node node_modules/jest/bin/jest.js --runInBand --coverage=false tests/unit/<File>.test.js`. If `node_modules` is missing in the worktree, junction it from the main checkout (do not `npm install`).

## Review Focus

1. **Booking that is not the patient's, cancelled, expired, no_show, or dated before today** → patient GET returns 404 (not hers) or `{ active:false }` ("Booking tidak aktif."); PUT/submit return 409. (Task 3, 4)
2. **Visit category differs from booking category** (staff changed it at "Periksa") → proposal is built for the visit category; answers with no field there appear under `extra_text`, nothing throws. (Task 2)
3. **Stored answers from an older catalog version** (a key or option no longer exists) → ignored in the question list and proposal, shown nowhere, no crash. (Task 2)
4. **Story or "Lainnya" text containing HTML** (`<img onerror=…>`) → rendered as text in the staff panel and the patient summary. (Task 6, 7)
5. **Save after lock** (staff pressed "Periksa" while the patient's page is open) → 409 `LOCKED`; page switches to read-only with "Jawaban Anda sudah dibaca klinik." (Task 3, 7)

---

## File Structure

| File | Responsibility |
|---|---|
| `staff/backend/migrations/20261212_patient_pre_anamnesa.sql` | table |
| `staff/backend/constants/preAnamnesaCatalog.js` | questions, options, danger marks, ERM mapping, sentence templates (data only) |
| `staff/backend/services/PreAnamnesaRules.js` | pure functions over the catalog |
| `staff/backend/services/PreAnamnesaKnown.js` | read what the system already knows about a patient |
| `staff/backend/services/PreAnamnesaService.js` | db access, gate, lock, proposal for staff, reminder targets |
| `staff/backend/routes/patient-pre-anamnesa.js` | patient API |
| `staff/public/scripts/sunday-clinic/components/shared/patient-answers-panel.js` | staff panel |
| `public/siapkan-kunjungan.html`, `public/scripts/siapkan-kunjungan.js`, `public/styles/siapkan-kunjungan.css` | patient page |
| `public/scripts/patient-shell/home-pre-anamnesa.js` | Beranda line + booking-success card |

---

### Task 1: Table and catalog

**Files:**
- Create: `staff/backend/migrations/20261212_patient_pre_anamnesa.sql`
- Create: `staff/backend/constants/preAnamnesaCatalog.js`
- Test: `staff/backend/tests/unit/PreAnamnesaCatalog.test.js`

**Interfaces:**
- Produces: `module.exports = { CATALOG_VERSION, CATEGORIES, BASELINE, COMPLAINTS, DANGER_ADVISORY, STORY_MAX }`
  - `CATALOG_VERSION = 1`, `STORY_MAX = 10000`, `CATEGORIES = ['obstetri','gyn_repro','gyn_special']`
  - `DANGER_ADVISORY = 'Keluhan ini sebaiknya tidak menunggu jadwal. Segera ke IGD rumah sakit terdekat atau hubungi klinik.'`
  - `BASELINE`: ordered array of `{ key, label, type, options?, min?, max?, categories:[...], group, erm: { obstetri?: {key, format}, gyn?: {key, format} } }`. `type` ∈ `date_or_unknown | number | choice | multi | text | yesno | pregnancy_list`. `group` ∈ `haid | riwayat | kb_alergi | penyakit`. `format` names a converter in Task 2 (`'int'`, `'suffix_tahun'`, `'suffix_hari'`, `'ya_tidak_cap'`, `'ya_tidak_lower'`, `'kb_label'`, `'kb_code'`, `'bool'`, `'text'`, `'date'`, `'join_labels'`).
  - `COMPLAINTS[category]`: array of `{ code, label, questions:[{ key, label, type, options?:[{value,label,danger?:true}], danger_any?:true }], sentence, erm_target }`. Question keys are unique per category (a question shared by two complaints uses the same key and is asked once). `erm_target` ∈ `'riwayat_kehamilan_saat_ini' | 'keluhan_utama' | 'catatan'`.

Canonical baseline keys (spec section 6), exactly: `hpht`, `usia_menarche`, `siklus_hari`, `siklus_teratur`, `durasi_haid`, `jumlah_haid`, `nyeri_haid`, `gravida`, `para`, `abortus`, `anak_hidup`, `kehamilan_sebelumnya`, `ektopik`, `ektopik_ke`, `cara_persalinan`, `kb`, `kb_gagal`, `kb_gagal_jenis`, `alergi_obat`, `alergi_makanan`, `alergi_lingkungan`, `penyakit`, `penyakit_lain`, `keluarga`, `keluarga_lain`, `riwayat_kista`, `riwayat_mioma`, `riwayat_endometriosis`, `riwayat_benjolan`, `penyakit_kandungan_lain`, `riwayat_perdarahan_hub`, `riwayat_keputihan`, `riwayat_pengobatan_gyn`, `skrining_iva`, `skrining_papsmear`, `skrining_kolposkopi`, `hasil_skrining`.

Option values copied from the ERM forms: `jumlah_haid` sedikit/normal/banyak; `nyeri_haid` tidak_ada/ringan/berat; `cara_persalinan` belum_pernah/normal/sesar/vakum; `kb` tidak_pernah/pil/suntik_1bln/suntik_3bln/implant/iud/kondom/steril (labels as in `anamnesa-gyn_repro.js:313-320`).

Complaints, follow-up questions and ⚠ marks: copy spec section 7 tables exactly (complaint codes in snake_case, e.g. `kontrol_rutin`, `perdarahan`, `lainnya`). `erm_target`: obstetri complaints → `riwayat_kehamilan_saat_ini`; gyn_special → `keluhan_utama`; gyn_repro → `catatan` for the promil questions (lama menikah, lama mencoba, pemeriksaan, pasangan), `keluhan_utama` for the rest.

Migration: `CREATE TABLE IF NOT EXISTS patient_pre_anamnesa` with the columns of spec 9.1. `patient_id VARCHAR(10) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NOT NULL`, `appointment_id INT NOT NULL`, `UNIQUE KEY uq_pre_anamnesa_appointment (appointment_id)`, `KEY idx_pre_anamnesa_patient (patient_id)`, `status ENUM('draft','submitted') NOT NULL DEFAULT 'draft'`, JSON columns nullable, `story TEXT NULL`, `reviewed_by VARCHAR(64) NULL`, engine/charset as `20261123_pregnancies.sql`. No foreign keys (appointments are archived with the same id).

- [ ] **Step 1: Write the failing test** `PreAnamnesaCatalog.test.js`:
  - every `BASELINE` key is unique and equals the canonical list above (same order not required);
  - every `erm.*.key` is one of the real form keys (list them in the test from spec section 6);
  - every category in `COMPLAINTS` has `kontrol_rutin` (obstetri only) and `lainnya`; question keys unique within a category;
  - obstetri `gerakan_janin` complaint has a question with `danger_any: true`; `perdarahan` has an option `banyak` with `danger: true`;
  - migration file contains `CREATE TABLE IF NOT EXISTS patient_pre_anamnesa` and `UNIQUE KEY uq_pre_anamnesa_appointment (appointment_id)`.
- [ ] **Step 2: Run it, expect FAIL** (module not found).
- [ ] **Step 3: Write the catalog and the migration.**
- [ ] **Step 4: Run it, expect PASS.**
- [ ] **Step 5: Commit** `feat(pre-anamnesa): table and question catalog`.

---

### Task 2: Pure rules

**Files:**
- Create: `staff/backend/services/PreAnamnesaRules.js`
- Test: `staff/backend/tests/unit/PreAnamnesaRules.test.js`

**Interfaces:**
- Consumes: Task 1 catalog.
- Produces:
  - `sanitize({ category, input }) -> { complaints: string[], answers: object, confirmed_known: string[], story: string }` — drops unknown complaint codes/keys/option values, clamps numbers to min/max, trims text to 500 chars, story to `STORY_MAX`, `kehamilan_sebelumnya` to 15 rows with only the fields of spec section 6.
  - `buildQuestions({ category, complaints, known }) -> { complaint_options:[{code,label}], questions:[{key,label,type,options,section:'complaint'|'baseline'}], known_items:[{key,label,display}] }` — baseline questions whose key is in `known.values` go to `known_items`; `gravida/para/abortus/anak_hidup/kehamilan_sebelumnya` are omitted entirely when `known.has_pregnancy_rows`; obstetri `hpht` is a known item when `known.ongoing_hpht` exists.
  - `dangerFlags({ category, complaints, answers }) -> string[]` (question keys).
  - `progress({ category, complaints, answers, confirmed_known, known }) -> { done:number, total:number }`.
  - `buildProposal({ visitCategory, bookingCategory, complaints, answers, confirmed_known, known, story }) -> { groups:[{ code, label, summary, fields:[{ erm_key, value, display, source:'patient'|'confirmed' }] }], history:[{ outcome, year, term, delivery_method, kuretase, babies:[{alive:true,weight_g,sex}], display }], extra_text:string[], story, danger:string[] }`
    - group codes `keluhan`, `haid`, `riwayat`, `kb_alergi`, `penyakit`.
    - `keluhan` group: `keluhan_utama` = complaint labels joined + "sejak …" (+ other follow-ups for gyn); obstetri follow-ups → `riwayat_kehamilan_saat_ini`; promil → `catatan`.
    - `history` values use the pregnancy card's vocabulary: `outcome` `lahir_hidup|abortus`, `delivery_method` one of `'Spt B (Spontan)','SC (Caesar)','Vakum','Forceps'`, `term` `aterm|preterm`, `sex` `L|P`, `kuretase` `Ya|Tidak`.
    - `confirmed_known` keys produce fields with `source:'confirmed'` and the known value.
    - never emits `record_datetime`, `usia_kehamilan`, `hpl`.

- [ ] **Step 1: Write the failing tests:**
  - `sanitize` drops an unknown key and an option value not in the catalog; story of 12000 chars is cut to 10000.
  - `buildQuestions` obstetri with `complaints:['perdarahan','nyeri_perut']` asks the shared "sejak kapan" key once.
  - `buildQuestions` with `known.values = { alergi_obat: '-', siklus_hari: 28 }` puts both in `known_items`, not `questions`.
  - `buildQuestions` with `known.has_pregnancy_rows = true` has no `gravida` question and no `kehamilan_sebelumnya`.
  - `buildProposal` conversions: `siklus_hari: 28` → obstetri `{erm_key:'lama_siklus', value:'28 hari'}`, gyn `{erm_key:'siklus_mens', value:'28'}`; `usia_menarche: 12` → `'12 tahun'` / `'12'`; `kb:'suntik_3bln'` → obstetri `metode_kb_terakhir:'Suntik 3 Bulan'`, gyn `metode_kb:'suntik_3bln'`; `kb_gagal:'ya'` → obstetri `'Ya'`, gyn `'ya'`; `ektopik:'ya'` → obstetri `riwayat_ektopik:'Pernah'`.
  - sentence: obstetri, complaint `perdarahan`, sejak "3 hari", banyak, nyeri ya → `riwayat_kehamilan_saat_ini` contains `'Perdarahan sejak 3 hari, jumlah banyak, disertai nyeri perut'`.
  - gyn_repro promil answers land in `catatan`, not `keluhan_utama`.
  - **Review Focus 2:** booking `obstetri`, visit `gyn_special` → no throw; obstetri-only complaint text appears in `extra_text`.
  - **Review Focus 3:** `answers` containing `{ old_removed_key: 'x' }` and a removed option value → ignored by `buildQuestions`, `progress` and `buildProposal`.
  - `dangerFlags` returns the key for `gerakan_janin` (any answer) and for perdarahan `banyak`; empty for `kontrol_rutin`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement the functions.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(pre-anamnesa): question list and ERM proposal rules`.

---

### Task 3: Known values and service

**Files:**
- Create: `staff/backend/services/PreAnamnesaKnown.js`, `staff/backend/services/PreAnamnesaService.js`
- Modify: `.env.example` (add `PRE_ANAMNESA_LIVE=false`, `PRE_ANAMNESA_PATIENTS=` near the `CLINIC_BILL_PAY_*` lines)
- Test: `staff/backend/tests/unit/PreAnamnesaService.test.js`

**Interfaces:**
- Consumes: Task 2 functions; `require('./CurrentPregnancy')` `loadCurrentPregnancies(db, [patientId])`, `datingOf(row)`.
- Produces:
  - `loadKnown(db, patientId) -> { values: object, has_pregnancy_rows: boolean, ongoing_hpht: string|null }`. Sources: newest `medical_records` row `WHERE patient_id = ? AND record_type = 'anamnesa' ORDER BY created_at DESC LIMIT 1` (read `record_data` top level and `record_data.anamnesa`), converted back to canonical keys (reverse of the Task 2 converters; a value that does not parse is treated as unknown; `'-'` and `''` count as unknown except for the three `alergi_*` keys where `'-'` is a known "tidak ada"); allergies fall back to `patients.allergy` lines `Obat: …` / `Makanan: …` / `Lingkungan: …`; `SELECT COUNT(*) FROM pregnancies WHERE patient_id = ?`; ongoing row via `loadCurrentPregnancies`.
  - `class PreAnamnesaError extends Error { code; status }`.
  - `createPreAnamnesaService({ db, env = process.env, now = () => new Date() })` returning:
    - `availability(patientId) -> { available, reason? }` (gate, same shape as `getBillPayAvailability`, `CheckupPrepayService.js:475-483`).
    - `getForPatient(patientId, appointmentId) -> { available, active, locked, booking:{ id, date, category, chief_complaint, is_walk_in }, status, complaints, answers, confirmed_known, story, danger_flags, progress, complaint_options, questions, known_items, danger_advisory }`
    - `save(patientId, appointmentId, input) -> same shape` (upsert; `status` unchanged)
    - `submit(patientId, appointmentId) -> same shape` (`status='submitted'`, `submitted_at` set once and kept on re-submit)
    - `proposalForRecord({ appointmentId, visitCategory }) -> proposal | null` (null unless a `submitted` row exists; adds `id`, `submitted_at`, `reviewed_at`)
    - `markReviewed(id, staffName) -> boolean` (sets `reviewed_by/reviewed_at` only when null)
    - `flagsForAppointments(appointmentIds) -> Map<number, { submitted:boolean, danger:boolean }>` (one query, submitted rows only)
    - `reminderTargets() -> [{ appointment_id, patient_id }]` and `markReminded(appointmentId)`.
  - Rules inside the service:
    - booking lookup: `SELECT id, patient_id, appointment_date, consultation_category, chief_complaint, status, booking_source FROM sunday_appointments WHERE id = ?`; missing or `patient_id` different → `PreAnamnesaError('NOT_FOUND', 404)`.
    - `active` = status in `('confirmed','pending','pending_confirmation')` AND `appointment_date >= today (WIB)`.
    - `locked` = a `sunday_clinic_records` row with that `appointment_id` exists.
    - `save`/`submit`: gate off → `('NOT_AVAILABLE', 403)`; not active → `('INACTIVE', 409)`; locked → `('LOCKED', 409)`. `submit` with no complaint and empty story → `('EMPTY', 400, 'Pilih keluhan atau tulis cerita Anda terlebih dahulu.')`.
    - `category` stored = the booking's `consultation_category` (default `obstetri`), `catalog_version` = `CATALOG_VERSION`, `danger_flags`, `progress_done/total` recomputed on every save.
    - `reminderTargets`: bookings with `appointment_date = DATE_ADD(CURDATE(), INTERVAL 1 DAY)`, `booking_source = 'portal'`, the three active statuses, no `patient_pre_anamnesa` row with `status='submitted'` or `reminder_sent_at IS NOT NULL`, filtered by the gate/pilot list.
    - `markReminded` upserts a draft row with `reminder_sent_at = NOW()`.

- [ ] **Step 1: Write the failing tests** (fake db that matches normalized SQL, as `CheckupPrepayService.test.js` `fakeDb()`):
  - gate: `PRE_ANAMNESA_LIVE` unset → `availability` `{available:false}`; `'true'` + pilot `'P1,P2'` → P3 not available, P1 available.
  - **Review Focus 1:** booking of another patient → `getForPatient` rejects with code `NOT_FOUND`; cancelled booking → `active:false`, `save` rejects `INACTIVE`; booking dated yesterday → `active:false`.
  - **Review Focus 5:** clinic record exists → `getForPatient` `locked:true`; `save` and `submit` reject `LOCKED`.
  - `save` then `submit` keeps the first `submitted_at` on a second submit.
  - `submit` with nothing → `EMPTY`.
  - `proposalForRecord` returns null for a draft row; returns groups for a submitted row; works when the `sunday_appointments` row no longer exists (archived) by reading category from the pre-anamnesa row.
  - `loadKnown`: anamnesa `{ lama_siklus: '28 hari', alergi_obat: '-', usia_menarche: '' }` → `values.siklus_hari === 28`, `values.alergi_obat === '-'`, no `usia_menarche`; gyn row `{ siklus_mens: '30', metode_kb: 'iud' }` → `siklus_hari 30`, `kb 'iud'`.
  - `reminderTargets` SQL contains `booking_source = 'portal'`.
  - no runtime DDL: both service files `not.toMatch(/ALTER TABLE|CREATE TABLE/i)`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(pre-anamnesa): service, known values, rollout gate`.

---

### Task 4: Patient API

**Files:**
- Create: `staff/backend/routes/patient-pre-anamnesa.js`
- Modify: `staff/backend/server.js` (next to line 786-787), `staff/backend/security/patientRouteAccess.js`
- Test: `staff/backend/tests/unit/PatientPreAnamnesaRoutes.test.js`; modify `tests/unit/patientRouteAccess.test.js`

**Interfaces:**
- Consumes: `createPreAnamnesaService`, `PreAnamnesaError`.
- Produces: `createPatientPreAnamnesaRouter({ service, verifyPatientToken, logger } = {})` mounted at `/api/patient/pre-anamnesa`:
  - `GET /:appointmentId` → `{ success:true, data }`
  - `PUT /:appointmentId` body `{ complaints, answers, confirmed_known, story }` → `{ success:true, data }`
  - `POST /:appointmentId/submit` → `{ success:true, data }`
  - `PreAnamnesaError` → its `status` with `{ success:false, code, message }`; non-numeric `appointmentId` → 404; other errors → 500 "Terjadi kesalahan. Silakan coba lagi."
  - Rules: `createRule('GET,PUT', /^\/api\/patient\/pre-anamnesa\/\d+$/)`-equivalent entries and `createRule('POST', /^\/api\/patient\/pre-anamnesa\/\d+\/submit$/)` (follow the file's `createRule` usage for multiple methods).

Follow `routes/patient-pregnancy-tracker.js` (factory, `noStore`, lazy default service).

- [ ] **Step 1: Write the failing tests** (pattern of `PatientPregnancyTrackerRoutes.test.js`): GET passes `req.patient.id` and the numeric id to the service and sends the no-store headers; `LOCKED` → 409 with `code:'LOCKED'`; `NOT_FOUND` → 404; `/abc` → 404. In `patientRouteAccess.test.js` add the every-route loop for `routes/patient-pre-anamnesa.js` (replace `:appointmentId` with `12`) and a deny case `DELETE /api/patient/pre-anamnesa/12`.
- [ ] **Step 2: Run both test files, expect FAIL.**
- [ ] **Step 3: Implement router, mount, rules.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(pre-anamnesa): patient API`.

---

### Task 5: Staff API

**Files:**
- Modify: `staff/backend/services/sunday-clinic/records.js` (`getRecordsByMrId`, lines 221-277), `staff/backend/routes/sunday-clinic/records.js`, `staff/backend/routes/sunday-appointments.js` (list handler, lines 1476-1579)
- Test: `staff/backend/tests/unit/PreAnamnesaStaffApi.test.js`

**Interfaces:**
- Consumes: `proposalForRecord`, `markReviewed`, `flagsForAppointments`.
- Produces:
  - `GET /api/sunday-clinic/records/:mrId` `data.preAnamnesa` = proposal or `null` (visit category = `record.mrCategory`; read the real property name in `records.js` first). A failure in the pre-anamnesa lookup is logged and yields `null`; the endpoint must still answer.
  - `POST /api/sunday-clinic/pre-anamnesa/:id/reviewed` → `{ success:true }`. Middleware: the same auth/permission chain as `POST /api/medical-records` (`routes/medical-records.js:59`); reviewer name from the same `req.user` field that route uses.
  - list rows gain `pre_anamnesa_submitted: boolean`, `pre_anamnesa_danger: boolean` (one batch call, beside the existing `sunday_clinic_records` batch query at line 1535; failure → both false).

- [ ] **Step 1: Write the failing tests:** records handler returns `preAnamnesa: null` when the service throws; returns the proposal otherwise and calls `proposalForRecord` with the record's appointment id and category; list rows carry both flags; reviewed route calls `markReviewed(12, <name>)`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS; also run the existing suites that cover these two files** (`grep -l "sunday-clinic/records\|sunday-appointments" tests/unit`) — expect no new failures.
- [ ] **Step 5: Commit** `feat(pre-anamnesa): staff record proposal, reviewed mark, queue flags`.

---

### Task 6: Staff panel, pregnancy card prefill, queue mark

**Files:**
- Create: `staff/public/scripts/sunday-clinic/components/shared/patient-answers-panel.js`
- Modify: `components/obstetri/anamnesa-obstetri.js` (render line 117, `afterRender`), `components/gyn_repro/anamnesa-gyn_repro.js` (line 45, 359-367; remove the dead "Keluhan dari Booking" block at 58-63 and its `chiefComplaint` read), `components/gyn_special/anamnesa-gyn_special.js` (line 40, 343-351; same removal), `components/shared/pregnancy-history-card.js` (`addExternal`), `utils/state-manager.js` (`loadRecord`, 176-179: store `preAnamnesaData: recordData.preAnamnesa || null`), `staff/public/scripts/klinik-private.js` (`renderAppointments`, line 363)
- Test: `staff/backend/tests/unit/PatientAnswersPanel.test.js`

**Interfaces:**
- Consumes: `state.preAnamnesaData` (Task 5 proposal), `state.appointmentData.chiefComplaint`.
- Produces (default export `PatientAnswersPanel`):
  - `PANEL_ID = 'patient-answers-panel'`, `placeholder() -> '<div id="patient-answers-panel"></div>'`
  - `mount(state, { category, pregnancyCard })` — `category` ∈ `'obstetri'|'gyn'`; renders nothing when there is neither a proposal nor a booking complaint; with only a complaint, renders the single line "Keluhan saat booking".
  - `FIELD_IDS = { obstetri: { erm_key: elementId | {radio:name} }, gyn: {...} }` using the ids in the three components (e.g. obstetri `riwayat_kehamilan_saat_ini → 'anamnesa-riwayat-kehamilan'`, `lama_siklus → 'anamnesa-lama-siklus'`, `metode_kb_terakhir → 'anamnesa-metode-kb'`, `riwayat_ektopik → {radio:'anamnesa-riwayat-ektopik'}`; gyn `siklus_mens → 'anamnesa-siklus-mens'`, `riwayat_kista → 'riwayat-kista'`, `skrining_iva → 'skrining-iva'`).
  - `planFill(fields, readValue) -> { fill:[field], conflicts:[{field, current}] , same:[field] }` — pure: empty current → fill; equal → same; different → conflict. An unchecked checkbox counts as empty.
  - `applyGroup(code)`, `applyAll()`, `replaceField(ermKey)`; after setting a value dispatch `input` and `change` events (the obstetri HPHT calculator listens), add class `sc-filled-by-patient` for 3 s.
  - History lines: button "Tambahkan ke riwayat" calls `pregnancyCard.addExternal({ values })`; hidden when the card is read-only (`category === 'gyn'`) or `canEdit()` is false.
  - First successful apply calls `POST /api/sunday-clinic/pre-anamnesa/:id/reviewed` once (use the component's existing API helper/token pattern; do not hardcode token keys).
  - All patient text goes through an `escapeHtml`.
- `pregnancy-history-card.js`: `addExternal(prefill = {})` passes `values: prefill.values` into `openEndForm` (which already accepts `opts.values`); no other behaviour change.
- `klinik-private.js`: beside `newPatientBadge`, `<span class="badge badge-light" title="Pasien sudah mengisi anamnesa">Anamnesa pasien ✓</span>`; when `pre_anamnesa_danger`, text `Anamnesa pasien ⚠` with `style="color:#8a5300"`.

Mounting: in each component put `${PatientAnswersPanel.placeholder()}` directly above `<div id="pregnancy-history-card"></div>` and mount in `afterRender` with the `?v=STAFF_CACHE_VERSION` dynamic import already used for the card. In obstetri pass the mounted card object.

Panel layout: spec 8.2 sketch. Danger answers first, colour `#8a5300`. Story collapsed to 4 lines with "Selengkapnya"; "Masukkan ke keluhan utama" appends the story to the textarea (never replaces).

- [ ] **Step 1: Write the failing tests** (vm style of `PregnancyHistoryCardUi.test.js`):
  - `planFill`: empty → fill; equal → same; different → conflict.
  - `mount` with `preAnamnesaData: null` and no complaint leaves the placeholder empty.
  - `mount` with only `chiefComplaint` renders "Keluhan saat booking" and no "Pakai".
  - **Review Focus 4:** story `<img src=x onerror=alert(1)>` → rendered HTML contains `&lt;img` and no `<img`.
  - `applyGroup('haid')` on an obstetri DOM stub fills `anamnesa-lama-siklus` when empty and leaves a non-empty different value untouched, listing it as a conflict.
  - source checks: each of the three components contains `patient-answers-panel`; the two gyn components no longer contain `Keluhan dari Booking`; `pregnancy-history-card.js` `addExternal` accepts a parameter.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS; run `PregnancyHistoryCardUi.test.js` and any suite reading the three anamnesa components — no new failures.**
- [ ] **Step 5: Commit** `feat(pre-anamnesa): staff answers panel and queue mark`.

---

### Task 7: Patient page

**Files:**
- Create: `public/siapkan-kunjungan.html`, `public/scripts/siapkan-kunjungan.js`, `public/styles/siapkan-kunjungan.css`
- Test: `staff/backend/tests/unit/PreAnamnesaPatientPage.test.js`

**Interfaces:**
- Consumes: Task 4 API; `window.PatientSession.getToken()/clearAuth()`; `window.PatientToolShell.init({ activeNav: 'jadwal', unlockOnReady: true })` (check the real nav key for Jadwal in `patient-tool-shell.js`).
- Produces: page at `/siapkan-kunjungan.html?booking=<id>`; pure helpers exposed for tests on `window.SiapkanKunjungan = { stepsFor(data), nextStep(steps, index, answers), summaryLines(data) }`.

Skeleton: copy `public/saldo-saya.html` (head, body classes, topbar, hero "Siapkan kunjungan.", `#loading-state`, `#content-wrapper`, bottom sheet/nav, toast). Use the current patient version string in every `?v=`.

Behaviour (spec 5.2, 5.3, 5.4):
- Steps in order: complaint chips + "Ceritakan dengan kata-kata sendiri" → follow-up questions → baseline questions → one "Masih sama?" screen (`known_items`, each with "Ubah") → story → summary + "Kirim".
- After the complaint step, PUT then re-read `questions` from the response (the server decides the list).
- One question per screen; chips/yes-no/number stepper/date/month-year inputs; "Lewati" on every question except the first; "Kembali"; thin progress bar from `progress`.
- Each answer → debounced PUT (600 ms); a failed PUT shows a toast "Belum tersimpan. Periksa koneksi Anda." and retries on the next change.
- When an answer adds a key to `danger_flags`, show the `danger_advisory` screen with one button "Saya mengerti", then continue.
- Story: auto-growing textarea, no counter, `maxlength="10000"`.
- States: `available:false` → "Fitur ini belum tersedia."; `active:false` → "Booking tidak aktif."; `locked` or 409 `LOCKED` → read-only summary with "Jawaban Anda sudah dibaca klinik."; submitted and not locked → summary with "Ubah jawaban"; after "Kirim" → "Terima kasih. Jawaban Anda sudah diterima klinik." + link to `/patient-menu.html`.
- 401 → `/patient-login.html?next=` + current URL. All dynamic text via `textContent` or an escape helper.

- [ ] **Step 1: Write the failing tests:** HTML has the locked viewport string, no `dibya` logo path, no `vh` in the CSS file; JS (loaded with `new Function`, `export`-free IIFE) — `stepsFor` returns `['complaint', …questions, 'known', 'story', 'summary']` and omits `'known'` when `known_items` is empty; `summaryLines` escapes `<b>`; source contains `Booking tidak aktif.` and `Jawaban Anda sudah dibaca klinik.`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement page, script, styles.**
- [ ] **Step 4: Run, expect PASS; run `WebHardeningPlan.test.js` and `PatientPortalNoDibyaLogo.test.js`, expect PASS.**
- [ ] **Step 5: Commit** `feat(pre-anamnesa): patient page`.

---

### Task 8: Entry points and reminder

**Files:**
- Create: `public/scripts/patient-shell/home-pre-anamnesa.js`
- Modify: `public/booking-klinik.html` (success handling, lines 1733-1757), `public/patient-menu.html` (one empty `<div id="home-pre-anamnesa"></div>` inside `#quick-status` after `#booking-status-desc`; a static import tag for the module with the page's `?v=`), `staff/backend/services/appointmentScheduler.js` (`initSchedulers`, line 626)
- Test: `staff/backend/tests/unit/PreAnamnesaEntryPoints.test.js`

**Interfaces:**
- Consumes: Task 4 GET; `pickHomeBooking` result (the booking id shown on Beranda); `/book` response `appointmentId`; `createPatientNotification` from `routes/patient-notifications`; `reminderTargets`, `markReminded`.
- Produces:
  - `home-pre-anamnesa.js` exports `preAnamnesaLine(data) -> { text, href } | null` (pure) and `mountHomePreAnamnesa(bookingId)`; text: not started → "Siapkan kunjungan"; draft → `Lanjutkan (${done} dari ${total})`; submitted and not locked → "Sudah diisi · Ubah"; `available:false`, `active:false` or locked → `null` (nothing rendered). It listens for the booking panel itself: read how `checkActiveBooking()` exposes the chosen booking and hook without adding code to `patient-menu-shell.js` (e.g. the module calls the same bookings endpoint and `pickHomeBooking`); if that is impossible within the byte budget, stop and report.
  - Booking success: after a successful `/book`, fetch `GET /api/patient/pre-anamnesa/<appointmentId>`; when `available`, show a card (after the prepay card when both exist) with the copy of spec 5.1 and buttons "Mulai" (→ page) and "Nanti saja" (→ `/patient-menu.html`); when a card is shown the 3 s auto-redirect is skipped (as with the prepay card). Fetch failure → current behaviour unchanged.
  - Scheduler: `cron.schedule('5 18 * * *', sendPreAnamnesaReminders, { timezone: 'Asia/Jakarta' })`; exported `sendPreAnamnesaReminders({ service, notify })`: for each target `notify({ patient_id, type:'system', title:'Siapkan kunjungan Anda besok', message:'', push_body:'Siapkan kunjungan Anda besok', link:'/siapkan-kunjungan.html?booking=<id>', icon:'fa fa-clipboard-list', popup_on_open:false, send_push:true })` then `markReminded`; one failing patient does not stop the loop.

- [ ] **Step 1: Write the failing tests:** `preAnamnesaLine` for the four states; `sendPreAnamnesaReminders` with two targets where the first `notify` rejects still notifies the second and marks only the second; notification has `type:'system'` and the link; `booking-klinik.html` source contains `siapkan-kunjungan.html?booking=`; `patient-menu-shell.js` byte size is unchanged from base (`git show HEAD:… | wc -c`).
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect PASS; run the Wave4/Wave5 modularization budget suites, expect PASS.**
- [ ] **Step 5: Commit** `feat(pre-anamnesa): booking card, Beranda line, day-before reminder`.

---

### Task 9: Versions, full verification, docs

**Files:**
- Modify: patient version string everywhere it appears (`grep -rl 20261212lab1 public/` → new `20261212siap1`, including `public/sw.js` `CACHE_VERSION`); staff version every `v547` reference in `index-adminlte.html`, `sw.js` and wherever else it appears → next free number (check the releases dir note in project memory before picking); add `/scripts/siapkan-kunjungan.js` to the `sw.js` precache list only if comparable page scripts are there.
- Modify: `CLAUDE.md` (new section 63, same style as section 62: what, where, API, rules, gate OFF, versions).

- [ ] **Step 1: Bump versions.**
- [ ] **Step 2: Run the full unit suite on base and on head** (`jest --runInBand --coverage=false --testPathPatterns=unit`, base = a copy of `origin/main`); compare the failing lists; no new failures.
- [ ] **Step 3: Browser check, staff side** (local staff UI harness): open an obstetri, a gyn_repro and a gyn_special record without pre-anamnesa → form identical to before; with a stubbed `preAnamnesa` → panel shows, "Pakai" fills, conflict line appears, "Simpan" payload unchanged in shape.
- [ ] **Step 4: Browser check, patient side** at 375×812 with the API stubbed: full flow for each category, resume after reload, danger advisory, 5.000-character story, locked state.
- [ ] **Step 5: Write CLAUDE.md section 63; commit** `docs+chore(pre-anamnesa): versions and CLAUDE.md section 63`.
- [ ] **Step 6: Report** what was verified and what was not (live API with the test patient is only possible after deploy). Deploy order for later: stage staff release → run migration → ff-merge → `pm2 reload` only for the backend → post verifier; `PRE_ANAMNESA_LIVE` stays unset.
