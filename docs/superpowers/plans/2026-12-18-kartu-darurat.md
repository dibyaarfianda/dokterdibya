# Kartu Darurat Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A portal page that shows a patient's medical summary from existing Klinik Privat records, and a 6-hour QR link that lets a midwife or doctor on duty read the same card without a login.

**Architecture:** A pure rules module turns loaded record data into one card object; a service loads the data; a link service stores hashed tokens. One patient router and one public router serve it. The portal page and the public page render the same card object with one shared view module.

**Tech Stack:** Node/Express, MySQL (`mysql2`), Jest, vanilla JS ES modules in `public/`, `qrcode` (already in `staff/backend/package.json`).

**Spec:** `docs/superpowers/specs/2026-12-18-kartu-darurat-design.md`. Mockup: `docs/design/kartu-darurat-contoh.html`.

## Global Constraints

- Data comes only from `sunday_clinic_records` rows with `status IN ('finalized','amended')` and `COALESCE(visit_location,'klinik_private') = 'klinik_private'`. `medical_records` is always filtered by `patient_id` and `mr_id`.
- No write to `medical_records`, `pregnancies` or any ERM table. The only new table is `emergency_card_links`.
- Token: 32 random bytes, base64url. Only its SHA-256 hex is stored. Valid 6 hours. One active link per patient.
- The public response holds name, date of birth, patient id and the card. Never phone, address, NIK, billing, saldo or resume text.
- Wrong, expired, revoked token, gate off, patient outside the pilot list: the public route answers the same 404 body.
- Copy (exact): "Kartu darurat.", "Ringkasan medis untuk bidan/dokter jaga", "Baca dulu", "Tunjukkan ke bidan/dokter jaga", "Kode untuk bidan/dokter jaga.", "Simpan sebagai gambar", "Cabut akses sekarang", "Belum tercatat", "Tanyakan langsung ke pasien", "Tidak ada yang tercatat di klinik", "Data lama.".
- Gate: `EMERGENCY_CARD_LIVE=true`; pilot list `EMERGENCY_CARD_PATIENTS` (comma-separated ids, empty = everyone). Review accounts cannot create a link.
- Dates in WIB with local date parts, never `toISOString()` (CLAUDE.md §14). Words for USG values from `constants/usgLabels.js`.
- Every patient route is added to `security/patientRouteAccess.js`. Every patient response sends no-store headers.
- New page in `public/`: viewport `maximum-scale=1.0, user-scalable=no`; no dr. Dibya logo; no `vh` units.
- No new bytes in `public/scripts/patient-menu-shell.js` or `staff/public/index-adminlte.html`.
- Commits have no Co-Authored-By line.

## Two deviations from the spec (need dr. Dibya's yes with this plan)

1. **Link address.** Spec: `https://sisiwanita.id/kartu/<token>` and `GET /api/emergency-card/:token`. Plan: `https://sisiwanita.id/kartu.html#<token>` and `POST /api/emergency-card/open` with `{ token }`. Reason: `/kartu/<token>` needs an nginx rule on the VPS, and a token in a path is written to the access log. A fragment is never sent to the server.
2. **Operations from the surgery schedule.** Spec: "marked done". `surgery_schedules.status` only has `planned`, `confirmed`, `cancelled`. Plan: rows with status `confirmed` and `surgery_date` before today, shown with the source text "Menurut jadwal operasi <date>".

## Review Focus

1. A patient with no finalized Klinik Privat record: the card still opens, with identity, "Alergi obat: Belum tercatat", "Riwayat operasi: Tidak ada yang tercatat di klinik" and no footer. (Task 2)
2. Allergy stored as `-`, `  `, `Tidak ada`, `tidak`, `Tdk ada`: only the last three read as "Tidak ada"; `-` and blank are "Belum tercatat". (Task 2)
3. An ongoing pregnancy with HPHT in the future or more than 45 weeks ago: no usia kehamilan line is printed; the headline says "Sedang hamil" with HPL only. (Task 2)
4. A link opened one second after its 6 hours, or after "Cabut akses": 404, and the open count does not rise. (Task 1)
5. The patient creates a second link while the first is still valid: the first one answers 404 at once. (Task 1)

---

### Task 1: Link table and link service

**Files:**
- Create: `staff/backend/migrations/20261218_emergency_card_links.sql`
- Create: `staff/backend/services/EmergencyCardLinks.js`
- Test: `staff/backend/tests/unit/EmergencyCardLinks.test.js`

**Interfaces:**
- Produces: `createEmergencyCardLinks({ db, now = () => new Date(), randomBytes = crypto.randomBytes })` returning
  - `create(patientId) -> { token: string, expires_at: Date }` (revokes earlier active links of that patient first, same transaction)
  - `revoke(patientId) -> { revoked: number }`
  - `current(patientId) -> { expires_at: Date, open_count: number, last_opened_at: Date|null } | null`
  - `open(token) -> { patient_id: string } | null` (null for unknown, expired, revoked or malformed; on success raises `open_count`, sets `last_opened_at`)
  - `LINK_HOURS = 6`
- Table columns: `id`, `patient_id VARCHAR(32)`, `token_hash CHAR(64) UNIQUE`, `created_at`, `expires_at`, `revoked_at NULL`, `open_count INT DEFAULT 0`, `last_opened_at NULL`; index on `patient_id`.

- [ ] **Step 1: Write the failing tests** with a fake `db.query` (pattern of `tests/unit/PatientRefundRequestService.test.js`):
  - `create` stores `sha256(token)` hex, never the token; `expires_at` = now + 6 h; token matches `/^[A-Za-z0-9_-]{43}$/`.
  - `create` twice: the first UPDATE sets `revoked_at` on earlier rows where `revoked_at IS NULL`.
  - `open` with a token whose row has `expires_at` = now − 1 s returns null and runs no UPDATE.
  - `open` with a revoked row returns null; with `'abc'`, `''`, `null`, a 5000-character string returns null without a query.
  - `open` success returns `{ patient_id }` and runs one UPDATE raising `open_count`.
- [ ] **Step 2: Run** `cd staff/backend && npx jest tests/unit/EmergencyCardLinks.test.js --coverage=false`. Expected: FAIL, module not found.
- [ ] **Step 3: Write the migration** (`CREATE TABLE IF NOT EXISTS`, utf8mb4, same style as `20261212_patient_pre_anamnesa.sql`) and the service. `open` uses one `UPDATE ... WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?` and reads the patient only when `affectedRows === 1`.
- [ ] **Step 4: Run the test.** Expected: PASS.
- [ ] **Step 5: Commit** `Add emergency card link service`.

### Task 2: Card rules (pure)

**Files:**
- Create: `staff/backend/services/EmergencyCardRules.js`
- Test: `staff/backend/tests/unit/EmergencyCardRules.test.js`

**Interfaces:**
- Consumes: `computeObstetricTotals` from `services/PregnancyEpisodeRules.js`; labels from `constants/usgLabels.js`.
- Produces: `buildCard(input, today) -> Card`, where
  - `input = { patient: {id, full_name, birth_date}, ongoing: {hpht, hpl}|null, pregnancies: Row[], caesareanCount, visit: {date, doctor_name}|null, anamnesa: {data, date}|null, identityAllergy: string|null, usg: {data, date}|null, exam: {data, date}|null, diagnosis: {text, date}|null, therapy: {text, date}|null, operations: [{name, date}] }`
  - `Card = { patient: {id, name, birth_date, age_years}, headline: {state: string, big: string|null, old: boolean, pairs: [{label, value}]}, warnings: Line[], fields: Line[], footer: {visit_date, doctor}|null }`
  - `Line = { key, label, value, empty: boolean, source: string|null, old: boolean, wide: boolean }`
  - also exports `allergyLine(raw, date)`, `isOld(recordDate, today)`, `OLD_AFTER_DAYS = 183`.

- [ ] **Step 1: Write the failing tests:**
  - `allergyLine('Amoksisilin, ruam', '2026-12-12')` → value as written, `empty:false`, source `Anamnesa 12 Des 2026`.
  - `allergyLine('-')`, `('  ')`, `(null)` → value `Belum tercatat`, `empty:true`, source `Tanyakan langsung ke pasien`.
  - `allergyLine('Tidak ada', d)`, `('tidak', d)`, `('Tdk ada', d)` → value `Tidak ada`, source `Dicatat 12 Des 2026`, `empty:false`.
  - Pregnant, HPL 2027-02-15, today 2026-12-18 → headline `big: '31 minggu 4 hari'`, state `Sedang hamil, usia kehamilan hari ini`, pairs `HPL 15 Feb 2027` and `Gravida, para, abortus` `G2 P1 A0`.
  - Pregnant with HPHT 2027-01-01 (future) or 2025-11-01 (more than 45 weeks) → `big: null`, state `Sedang hamil`.
  - Not pregnant with a diagnosis → state `Tidak ada kehamilan berjalan yang tercatat di klinik, diagnosis terakhir`, `big` = the diagnosis text; `old:true` when its date is more than 183 days before today.
  - No record at all → warnings are exactly `Alergi obat: Belum tercatat` and `Riwayat operasi: Tidak ada yang tercatat di klinik`; `fields` holds only `Golongan darah: Belum tercatat`; `footer: null`.
  - One earlier caesarean (2024, indication "letak sungsang") → `Riwayat operasi` value `SC 1 kali, 2024, letak sungsang`. With an operation from the schedule too, both are in the value, joined by `; `, and the source says `Menurut jadwal operasi 14 Agu 2026`.
  - USG `multiple` → a third warning `Jumlah janin: Kembar`. USG `single` with no measurement → no `Jumlah janin` line.
  - Blood pressure from an exam dated 200 days ago → `old:true`. Allergy and blood group from an anamnesa 3 years old → `old:false`.
  - Order of `fields` keys for a pregnant patient: `fetus_count, presentation, placenta, amniotic_fluid, blood_pressure, blood_group, weight, medicines, history`. `placenta`, `medicines`, `history` have `wide:true`.
- [ ] **Step 2: Run** `npx jest tests/unit/EmergencyCardRules.test.js --coverage=false`. Expected: FAIL.
- [ ] **Step 3: Implement.** Blood group reads `golongan_darah` then `blood_type`, rhesus `rhesus` then `rhesus_factor`. Disease history reads `detail_riwayat_penyakit` then `riwayat_penyakit_dahulu`. Blood pressure reads `tekanan_darah` then `tensi`; weight `berat_badan` (reuse `parseBp` and `parseWeightKg` from `services/PregnancyTrackerDetailsRules.js`). The "none" test is `/^(tidak|tdk)( ada)?\.?$/i` on the trimmed text.
- [ ] **Step 4: Run the test.** Expected: PASS.
- [ ] **Step 5: Commit** `Add emergency card rules`.

### Task 3: Card service (loads the data)

**Files:**
- Create: `staff/backend/services/EmergencyCard.js`
- Test: `staff/backend/tests/unit/EmergencyCard.test.js`

**Interfaces:**
- Consumes: `buildCard` (Task 2); `loadCurrentPregnancies`, `datingOf` from `services/CurrentPregnancy.js`; `schedulePatientLinkSql` from `services/SurgeryScheduleLink.js`; `isCaesareanOperation` from `constants/caesareanOperation.js`.
- Produces: `createEmergencyCard({ db, env = process.env, now })` returning
  - `availability(patient) -> { available: boolean, reason?: 'not_open_yet'|'not_in_pilot' }`
  - `canShare(patient) -> boolean` (false for a review account)
  - `getCard(patientId) -> Card`
  - and `getEmergencyCard()` singleton, like `getPregnancyTrackerDetails()`.

- [ ] **Step 1: Write the failing tests** with a fake `db.query` that answers by SQL fragment:
  - every `sunday_clinic_records` query contains `status IN ('finalized','amended')` and the `klinik_private` condition; every `medical_records` query contains `patient_id = ?`.
  - a hospital visit newer than the Klinik Privat visit is not used (footer date is the Klinik Privat one).
  - the newest version of a record type wins (`version DESC, id DESC`).
  - `availability`: gate unset → `not_open_yet`; gate on and list `P1,P2` with patient `P3` → `not_in_pilot`; list empty → available.
  - schedule operations: only `status = 'confirmed'` and `surgery_date < today` are passed on; caesareans from the schedule are left out (they come from `pregnancies`).
- [ ] **Step 2: Run** `npx jest tests/unit/EmergencyCard.test.js --coverage=false`. Expected: FAIL.
- [ ] **Step 3: Implement.** Read the review-account flag the way `services/CheckupPrepayService.js` does (read that file first; do not guess the column). Read the newest anamnesa across the patient's Klinik Privat visits for allergy, blood group and history; USG and exam from the ongoing pregnancy's visits when pregnant, else from the newest visit; diagnosis and therapy (`planning.terapi`, else `planning.obat`) from the newest visit.
- [ ] **Step 4: Run the test.** Expected: PASS.
- [ ] **Step 5: Commit** `Add emergency card service`.

### Task 4: Routes

**Files:**
- Create: `staff/backend/routes/patient-emergency-card.js`, `staff/backend/routes/public-emergency-card.js`
- Modify: `staff/backend/server.js` (next to the `patient-pregnancy-tracker` mount, about line 800), `staff/backend/security/patientRouteAccess.js`
- Test: `staff/backend/tests/unit/EmergencyCardRoutes.test.js`; extend `tests/unit/patientRouteAccess.test.js`

**Interfaces:**
- Consumes: Tasks 1 and 3.
- Produces:
  - `GET /api/patient/emergency-card` → `{ success, available, reason?, can_share, card, link: {expires_at, open_count, last_opened_at}|null }`
  - `POST /api/patient/emergency-card/link` → `{ success, url, qr_svg, expires_at }` (`url` = `https://sisiwanita.id/kartu.html#<token>`; base from `PATIENT_PORTAL_URL` when set; `qr_svg` from `qrcode.toString(url, { type: 'svg', margin: 0 })`)
  - `DELETE /api/patient/emergency-card/link` → `{ success }`
  - `POST /api/emergency-card/open` body `{ token }` → `{ success, card, expires_at }` or 404 `{ success:false, message:'Kode tidak berlaku.' }`

- [ ] **Step 1: Write the failing tests** (supertest, injected services, pattern of the pregnancy tracker router test):
  - patient routes use `req.patient.id` only; a body `patient_id` is ignored.
  - gate off: GET answers `available:false` with no card; POST link answers 403.
  - review account: POST link answers 403 "Akun uji tidak dapat membuat kode."
  - public open: unknown token, gate off, and a patient outside the pilot list all return the same 404 body; a success response has no `phone`, `address`, `nik` key at any depth.
  - all four responses carry `Cache-Control: no-store`; the public one also `X-Robots-Tag: noindex`.
  - `patientRouteAccess`: GET, POST link and DELETE link are allowed for a patient; every route of `patient-emergency-card.js` is covered (same loop the file uses for `patient-checkup-prepay.js`).
- [ ] **Step 2: Run** `npx jest tests/unit/EmergencyCardRoutes.test.js tests/unit/patientRouteAccess.test.js --coverage=false`. Expected: FAIL.
- [ ] **Step 3: Implement.** Public router: `express-rate-limit` 30 requests per minute per IP, mounted at `/api/emergency-card` before the patient access blocker would matter (check how `/api/public/checkup-estimates` is reached without a token and follow it). The token is never logged.
- [ ] **Step 4: Run the tests, then the whole unit suite** `npm run test:ci` on this commit and on the base commit; the two failure lists must be equal. Expected: PASS for the new files, no new failure elsewhere.
- [ ] **Step 5: Commit** `Add emergency card routes`.

### Task 5: Portal page, public page, shared view

**Files:**
- Create: `public/kartu-darurat.html`, `public/kartu.html`, `public/scripts/emergency-card-view.js`, `public/scripts/kartu-darurat.js`, `public/scripts/kartu.js`, `public/styles/emergency-card.css`
- Test: `staff/backend/tests/unit/EmergencyCardPage.test.js`; `staff/backend/tests/browser/emergency-card.cjs`

**Interfaces:**
- Consumes: the four endpoints of Task 4.
- Produces: `renderCard(card, { publicView }) -> string` (HTML, every value escaped; numbers 1, 2, 3 … run over warnings then fields) and `cardToPng(card) -> Promise<Blob>` in `emergency-card-view.js`.

- [ ] **Step 1: Write the failing unit test** (loads the module with the pattern other `public/scripts` tests use):
  - `renderCard` escapes `<script>` in a value; prints "Baca dulu"; numbers lines 1..n with no gap; marks an `old` line with "Data lama."; prints "Belum tercatat" with the `empty` class.
  - `kartu-darurat.html` and `kartu.html` have the locked viewport, no `vh`, no dr. Dibya logo; `kartu.html` has `<meta name="robots" content="noindex">` and loads no session, socket, tracking or push script.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Build the pages.** `kartu-darurat.html` uses the native shell of `public/saldo-saya.html` (same head scripts and `patient-tool-shell` body). Tokens and sizes come from the mockup: paper `#ffffff`, ink `#111111`, label `#6e6e6e`, rule `#e3e3e3`, accent `#1f6f64`, signal `#8a2f2f`; Barlow Semi Condensed 500/600 for values, Inter for labels; 6px accent strip; all sizes in px and prefixed with `body.patient-tool-shell #emergency-card` so the shell theme cannot override them. States: loading, not available ("Kartu darurat belum dibuka untuk akun Anda."), error with "Coba lagi". The QR sheet shows `qr_svg`, the expiry time, the open count and "Cabut akses sekarang". `kartu.html` reads `location.hash`, posts it, then calls `history.replaceState` to remove the fragment; on 404 it shows "Kode tidak berlaku. Minta pasien membuat kode baru."
- [ ] **Step 4: "Simpan sebagai gambar".** `cardToPng` draws the card on a canvas from the card object (text lines only, 1080px wide, the print date "Disimpan 18 Des 2026 21.40" at the bottom, no QR) and the page saves it as `kartu-darurat-<yyyy-mm-dd>.png` (Web Share with a file when available, else a download link).
- [ ] **Step 5: Run the unit test.** Expected: PASS.
- [ ] **Step 6: Browser check** `emergency-card.cjs` (Playwright, local static server for `public/`, API answers mocked with the two sample cards of the mockup): at 390×844 no horizontal overflow, the QR sheet opens and closes, the public page renders from a fragment and the fragment is gone afterwards. Save screenshots to the scratchpad and compare with the mockup by eye.
- [ ] **Step 7: Commit** `Add emergency card pages`.

### Task 6: Entry points and versions

**Files:**
- Create: `public/scripts/patient-shell/home-emergency-card.js`
- Modify: `public/scripts/patient-shell/home-visits.js` (one dynamic import at the end of `loadHomeVisits`), the Dokumen sheet markup source (find it with `grep -rn "Resume Medis" public/scripts/patient-shell public/scripts/patient-tool-shell.js`), `public/sw.js` (`CACHE_VERSION` → `20261218darurat1`), `staff/backend/tests/fixtures` only if `PortalApiAddresses.test.js` asks for it.
- Test: `staff/backend/tests/unit/HomeEmergencyCard.test.js`

**Interfaces:**
- Consumes: `GET /api/patient/emergency-card`.
- Produces: `loadHomeEmergencyCard(doc, fetchJson)`; it adds one line "Kartu darurat" linking to `/kartu-darurat.html` under the visit panel only when `available` is true, and adds nothing on any error.

- [ ] **Step 1: Write the failing test:** available → one link is added, a second call adds no duplicate; not available or a rejected fetch → nothing is added; `patient-menu-shell.js` byte size is unchanged from the base commit.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement,** then replace the old patient version string everywhere it must change together (same `?v=` specifier for every import of a module, CLAUDE.md §60).
- [ ] **Step 4: Run** `npx jest tests/unit/HomeEmergencyCard.test.js tests/unit/PortalApiAddresses.test.js tests/unit/WebHardeningPlan.test.js tests/unit/PatientPortalNoDibyaLogo.test.js tests/unit/FrontendModularizationStage2Wave5*.test.js --coverage=false`. Expected: PASS.
- [ ] **Step 5: Commit** `Add emergency card entry points`.

### Task 7: Scratch-DB check, docs

**Files:**
- Create: `staff/backend/scripts/verify-emergency-card-isolated.js`
- Modify: `CLAUDE.md` (new section 87), the spec (the two deviations, once approved)

- [ ] **Step 1: Write the script** on the pattern of `scripts/verify-portal-health-isolated.js`: creates a scratch database, runs the migration twice, inserts one pregnant patient and one gyn patient with records, then checks: card content for both, a hospital visit is ignored, link create/open/expire/revoke, second link kills the first, only the hash is in the table. It prints a count of passed checks and drops the database.
- [ ] **Step 2: Run it** where MySQL is available. In a session without MySQL, say so in the report and leave the run for the VPS; do not report it as passed.
- [ ] **Step 3: Full unit suite** on base and head (`npm run test:ci`); the failure lists must be equal.
- [ ] **Step 4: Write CLAUDE.md section 87** (what it is, rules for empty and "none", gate names, link rules, deploy order: migration before the code, rollback = gate off).
- [ ] **Step 5: Commit and push** `Add emergency card verifier and notes`.

## Not in this plan

Deploy to the VPS, turning the gate on, and the live check as the test patient (save, close, open again in a fresh session). Those need the server and dr. Dibya's go-ahead.
