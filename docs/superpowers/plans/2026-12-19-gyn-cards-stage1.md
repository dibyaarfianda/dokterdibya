# Kartu Kesehatan Pasien Tidak Hamil, Stage 1: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A patient with no ongoing pregnancy sees up to three cards (Kontrol berikutnya, Siklus haid, Hasil USG ginekologi) on Beranda and on `/kesehatan-saya.html`, built only from data that already exists.

**Architecture:** One patient endpoint `GET /api/patient/gyn-cards` returns all cards. Pure rules in `PatientGynCardsRules.js`, database reads in `PatientGynCards.js`, one browser module draws the cards in both places. Gate by env, same pattern as Kartu Darurat.

**Tech Stack:** Node/Express, MySQL (`db.query`), Jest + supertest, plain ES modules in `public/`, Puppeteer script for the browser check.

**Spec:** `docs/superpowers/specs/2026-12-19-gyn-cards-stage1-design.md`. Read it first; this plan does not repeat its rules in prose.

## Global Constraints

- No new field in any staff form, no migration, no notification of any kind.
- Never edit `public/scripts/patient-menu-shell.js` except its one `?v=` string for `home-visits.js` (same byte length; budget under 176000 bytes).
- All dates are `'YYYY-MM-DD'` WIB calendar strings. Never `toISOString()`, never `new Date('YYYY-MM-DD')` for day counts. Use `daysBetween` from `staff/backend/services/PregnancyTrackerDetailsRules.js`.
- "6 months" = 183 days, "12 months" = 365 days.
- The patient id comes only from the token (`req.patient.id`). `medical_records` is always filtered by `patient_id` and `mr_id`; the highest `version`, then `id`, wins.
- Visit status counted: `finalized`, `amended`. Klinik Privat = `COALESCE(visit_location,'klinik_private') = 'klinik_private'`.
- Gate: `GYN_CARDS_LIVE === 'true'`; pilot `GYN_CARDS_PATIENTS` (comma-separated ids, empty = everyone).
- The echo, septa and dinding of a mass are never in the response.
- Pattern notes of the cycle card stay behind `APPROVED_STATIC_CONTENT = false`.
- New patient page: viewport `maximum-scale=1.0, user-scalable=no`, no dr. Dibya logo, card text sizes of CLAUDE.md section 62 (10px labels, 12px text, px not rem; inputs 16px).
- Patient asset version for this work: `20261219sehat1` (service worker `CACHE_VERSION` and every `?v=` of a touched or new file).
- Commit messages: no `Co-Authored-By` line (project rule). Run jest from `staff/backend`: `npx jest tests/unit/<File>.test.js --coverage=false`.

## Review Focus

1. A patient with an ongoing pregnancy, or outside the pilot, must get `{success:true, available:false}` and nothing else. Test in Task 4.
2. A clinic HPHT that is in the future, malformed, or `-` must be ignored, not crash or print "Hari ke--3". Test in Task 2.
3. A USG record of a visit whose `mr_id` is shared with another patient must never leak: both queries filter by `patient_id`. Test in Task 4.
4. A database error must answer 500 with a plain message, and Beranda must simply show no section. Tests in Tasks 5 and 7.
5. A USG record with only a photo list or only technique ticks (no finding) is not an entry. Test in Task 3.

---

### Task 1: Rules for age group and Kontrol berikutnya

**Files:**
- Create: `staff/backend/services/PatientGynCardsRules.js`
- Test: `staff/backend/tests/unit/PatientGynCardsRules.test.js`

**Interfaces:**
- Produces:
  - `ageOn(birthYmd, todayYmd) -> number|null`
  - `ageGroup(age) -> 'under_10'|'10_19'|'20_39'|'40_49'|'50_plus'` (`null` age gives `'20_39'`)
  - `kontrolCard({ planning, bookingDates, visitSince, today }) -> null | { date, state, days, booking_date }`
    - `planning`: `{ kontrol_interval, kontrol_date } | null`; `bookingDates`: active booking dates `>= today`; `visitSince`: boolean.
    - `state`: `'upcoming'|'booked'|'overdue'`; `days` = days until the date (upcoming, 0 = today) or days since it (overdue); `booking_date` = earliest booking, only for `'booked'`.

- [ ] **Step 1: Write the failing tests**

```js
const r = require('../../services/PatientGynCardsRules');
const T = '2026-12-19';
test('age and group', () => {
    expect(r.ageOn('2007-12-20', T)).toBe(18);
    expect(r.ageOn('2007-12-19', T)).toBe(19);
    expect(r.ageOn('', T)).toBeNull();
    expect([9, 10, 19, 20, 39, 40, 49, 50, null].map(r.ageGroup))
        .toEqual(['under_10', '10_19', '10_19', '20_39', '20_39', '40_49', '40_49', '50_plus', '20_39']);
});
test('kontrol states', () => {
    const k = (p, extra = {}) => r.kontrolCard({ planning: p, bookingDates: [], visitSince: false, today: T, ...extra });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2027-01-09' })).toEqual({ date: '2027-01-09', state: 'upcoming', days: 21, booking_date: null });
    expect(k({ kontrol_interval: 'tanggal', kontrol_date: T }).days).toBe(0);
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-12-01' })).toMatchObject({ state: 'overdue', days: 18 });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-09-20' })).toMatchObject({ state: 'overdue', days: 90 });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-09-19' })).toBeNull();          // 91 days
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-12-01' }, { visitSince: true })).toBeNull();
    expect(k({ kontrol_interval: 'tidak_perlu', kontrol_date: '2027-01-09' })).toBeNull();
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '' })).toBeNull();
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2027-02-31' })).toBeNull();
    expect(k(null)).toBeNull();
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2027-01-09' }, { bookingDates: ['2027-01-10', '2026-12-26'] }))
        .toEqual({ date: '2027-01-09', state: 'booked', days: 21, booking_date: '2026-12-26' });
    expect(k({ kontrol_interval: '1_bulan', kontrol_date: '2026-09-19' }, { bookingDates: ['2026-12-26'] })).toBeNull(); // a booking alone never creates the card
});
```

- [ ] **Step 2: Run, expect FAIL** (module not found).
- [ ] **Step 3: Implement the three functions.** Validate dates with a strict calendar check (the pattern of `parseStrictDate` in `staff/public/scripts/sunday-clinic/utils/kontrol-schedule.js`); export a helper `validYmd(value) -> string|null` for the later tasks.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(portal): gyn cards rules - age group and kontrol state`.

### Task 2: Rules for Siklus haid

**Files:**
- Modify: `staff/backend/services/PatientGynCardsRules.js`
- Test: `staff/backend/tests/unit/PatientGynCardsRules.test.js`

**Interfaces:**
- Produces `cycleCard({ age, logged, clinic, lastPregnancyEnd, today }) -> null | Cycle`
  - `age`: number or `null` (unknown); `logged`: array of period start dates the patient entered, any order;
    `clinic`: `{ hpht, siklus_mens, metode_kb, record_date } | null` from the newest gyn anamnesa; `lastPregnancyEnd`: ymd or `null`.
  - `Cycle = { source: 'patient'|'clinic'|null, source_date, last_period, cycle_day, next_period, average_days, predict, can_log: 'page'|'inline' }`

Rules in order (spec 7.2):
1. `age < 10` gives `null`.
2. `lastPregnancyEnd` less than 183 days before `today` and no logged date after it gives `null`.
3. Patient candidate = newest valid logged date `<= today`. Clinic candidate = `hpht` when valid, `<= today` and at most 183 days old. The later date wins; a tie goes to the patient.
4. No candidate: `age >= 50` gives `null`; otherwise an invitation: every field `null`, `predict: false`, plus `can_log`.
5. `age >= 50` and the last period more than 365 days old gives `null`.
6. `average_days` = rounded mean of the gaps between consecutive logged dates, keeping gaps of 1 to 59 days; `null` without a gap.
7. Cycle length for the estimate = `average_days`, else clinic `siklus_mens` when it is a whole number 15 to 60, else none.
8. `cycle_day` (= days since + 1) only while the last period is at most 60 days old.
9. `predict` is true only with a cycle length, a last period at most 60 days old, and clinic `metode_kb` not in `suntik_3bln`, `suntik_1bln`, `implant`. `next_period` = last period + length when `predict`, else `null`.
10. `can_log` = `'inline'` when `age` is known and under 20, else `'page'`.
11. `source_date` = the last period for `'patient'`, `clinic.record_date` for `'clinic'`.

- [ ] **Step 1: Write the failing tests.** One `test` per rule above, with these fixed cases (today `2026-12-19`):

```js
const c = (o) => r.cycleCard({ age: 30, logged: [], clinic: null, lastPregnancyEnd: null, today: T, ...o });
expect(c({ age: 9 })).toBeNull();
expect(c({ lastPregnancyEnd: '2026-08-01', clinic: { hpht: '2026-12-01', siklus_mens: '28', record_date: '2026-12-05' } })).toBeNull();
expect(c({ lastPregnancyEnd: '2026-08-01', logged: ['2026-12-03'] })).toMatchObject({ source: 'patient', last_period: '2026-12-03' });
expect(c({})).toEqual({ source: null, source_date: null, last_period: null, cycle_day: null, next_period: null, average_days: null, predict: false, can_log: 'page' });
expect(c({ age: 55 })).toBeNull();
expect(c({ age: 17 }).can_log).toBe('inline');
expect(c({ age: null }).can_log).toBe('page');
expect(c({ logged: ['2026-12-03', '2026-11-04', '2026-10-05'] }))   // gaps 29, 30
    .toEqual({ source: 'patient', source_date: '2026-12-03', last_period: '2026-12-03', cycle_day: 17, next_period: '2027-01-02', average_days: 30, predict: true, can_log: 'page' });
expect(c({ logged: ['2026-12-03'] })).toMatchObject({ cycle_day: 17, next_period: null, average_days: null, predict: false }); // never a default of 28
expect(c({ clinic: { hpht: '2026-12-10', siklus_mens: '28', metode_kb: 'iud', record_date: '2026-12-12' } }))
    .toMatchObject({ source: 'clinic', source_date: '2026-12-12', cycle_day: 10, next_period: '2027-01-07', predict: true });
expect(c({ clinic: { hpht: '2026-12-10', siklus_mens: '28', metode_kb: 'suntik_3bln', record_date: '2026-12-12' } })).toMatchObject({ predict: false, next_period: null });
expect(c({ logged: ['2026-11-01'], clinic: { hpht: '2026-12-10', siklus_mens: '', record_date: '2026-12-12' } }).source).toBe('clinic'); // newest date wins
expect(c({ logged: ['2026-09-01', '2026-08-02'] })).toMatchObject({ last_period: '2026-09-01', cycle_day: null, next_period: null, predict: false }); // older than 60 days
expect(c({ clinic: { hpht: '2026-05-01', siklus_mens: '28', record_date: '2026-05-02' } }).source).toBeNull();   // clinic HPHT older than 183 days
expect(c({ clinic: { hpht: '2027-01-01', siklus_mens: '28', record_date: '2026-12-12' } }).source).toBeNull();   // future
expect(c({ clinic: { hpht: '-', siklus_mens: '-', record_date: '2026-12-12' } }).source).toBeNull();
expect(c({ age: 52, logged: ['2025-11-01'] })).toBeNull();
expect(c({ logged: ['2026-12-03', '2026-08-01'] }).average_days).toBeNull();   // gap of 124 days is dropped
```

- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement `cycleCard`.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(portal): gyn cards rules - cycle card`.

### Task 3: Rules for Hasil USG ginekologi

**Files:**
- Modify: `staff/backend/services/PatientGynCardsRules.js`
- Test: `staff/backend/tests/unit/PatientGynCardsRules.test.js`, `staff/backend/tests/unit/PatientGynCardsWords.test.js`

**Interfaces:**
- Produces:
  - `usgEntry({ mr_id, date, location_label, usg }) -> Entry | null`
  - `usgCard(visits) -> { latest: Entry|null, history: Entry[] }` (`visits` newest first; `history` = entries after the latest)
  - `Entry = { mr_id, date, location_label, kesan, lines: [{ key, label, value, previous }] }`, `previous = { value, date, mr_id } | null`
- Line keys and labels, in this order, each only when filled: `rahim` "Rahim", `mioma` "Mioma", `adenomiosis` "Adenomiosis", `endometrium` "Endometrium", `ovarium_kanan` "Ovarium kanan", `ovarium_kiri` "Ovarium kiri", `massa` "Massa".
- Values use exactly the words and units that `formatGynUsg`-style code in `staff/backend/routes/medical-records.js` (about lines 540-600) prints for the resume: position words from `GYN_LABELS.uterus_posisi`, "Ada"/"Tidak ada", mioma types, sizes joined as the resume joins them with `cm`, endometrium thickness in `mm` plus the ticked descriptions, follicles in `mm`, "PCO" on the ovary line when `ovarium_pco`, mass type words and size. **Never** echo, septa or dinding.
- An entry exists only when at least one of these is filled (a `-` counts as empty): `kesan`, a uterus size, `mioma`, `adenomyosis`, `endometrium_thickness`, an ovary size, a mass size.
- `previous` is set only on the latest entry, for keys `mioma`, `endometrium`, `massa`, from the newest older entry that has that key, and only when its value differs.

- [ ] **Step 1: Write the failing tests** in `PatientGynCardsRules.test.js`:
  - a full fixture gives the seven lines in order and `kesan`;
  - a record with only `photos`, `transvaginal: true` and `saved_at` gives `null` (Review Focus 5);
  - a record with `massa_size_1`, `echo_anekoik: true`, `septa: 'tebal'`, `dinding: 'tidak_teratur'` gives a `massa` line whose value contains none of `Anekoik`, `Septa`, `Tebal`, `Dinding`, `Tidak teratur`, and `JSON.stringify(entry)` contains none of them either;
  - `usgCard` of three visits (newest has mioma 3.2 cm, middle has none, oldest 2.5 cm) sets `previous` on the latest `mioma` line to the oldest entry's value, date and `mr_id`; equal values give `previous: null`; older entries always have `previous: null`;
  - `usgCard([])` gives `{ latest: null, history: [] }`.
- [ ] **Step 2: Write `PatientGynCardsWords.test.js`:** build one full gyn USG fixture, call `generateMedicalResume` the way `tests/unit/ResumeMatchesForms.test.js` calls it for a gyn visit, and assert that every `line.value` of `usgEntry` for the same fixture appears in the resume text. This keeps the card's words tied to the resume's.
- [ ] **Step 3: Run both, expect FAIL.**
- [ ] **Step 4: Implement `usgEntry` and `usgCard`.**
- [ ] **Step 5: Run both, expect PASS.**
- [ ] **Step 6: Commit** `feat(portal): gyn cards rules - USG entries per visit`.

### Task 4: Service that reads the data

**Files:**
- Create: `staff/backend/services/PatientGynCards.js`
- Test: `staff/backend/tests/unit/PatientGynCards.test.js`

**Interfaces:**
- Consumes: Task 1-3 functions; `locationDisplay` from `constants/visitLocations.js` (`shortName`).
- Produces `createPatientGynCards({ db, env = process.env, now = () => new Date() })` and `getPatientGynCards()` (singleton, pattern of `services/EmergencyCard.js`), with:
  - `availability(patientId) -> { available: boolean, reason? }` (gate and pilot only; reasons `'not_open_yet'`, `'not_in_pilot'`)
  - `async getCards(patientId) -> { available: false } | { available: true, age_group, kontrol, cycle, usg }`

`getCards` reads, all filtered by `patient_id`:
1. `pregnancies`: an `ongoing` row gives `{ available: false }`. Otherwise the newest `ended_on` of rows with status `ended` is `lastPregnancyEnd`.
2. `patients.birth_date`.
3. Kontrol: the newest finalized/amended Klinik Privat visit, its `planning` record; `visitSince` = a Klinik Privat record of any status created after `kontrol_date`; active bookings from `sunday_appointments` (status confirmed, pending, pending_confirmation; date `>= today`; walk-ins included).
4. Cycle: `fertility_cycles.period_start_date`; the `anamnesa` record of the newest finalized/amended visit with `mr_category` in `gyn_repro`, `gyn_special` (any location), with that visit's date as `record_date`.
5. USG: the `usg` record of every finalized/amended visit with `mr_category` in `gyn_repro`, `gyn_special`, any location, newest first.

Select every date with `DATE_FORMAT(col, '%Y-%m-%d')`. Verify each column name against the migrations before writing a query (`pregnancies.ended_on`, `sunday_clinic_records.visit_location`, `mr_category`, `status`, `created_at`; `medical_records.record_type`, `record_data`, `version`).

- [ ] **Step 1: Write the failing tests** with a fake `db.query` that answers by matching the SQL text (pattern of `tests/unit/EmergencyCard.test.js`):
  - gate off, and patient outside the pilot, give `availability().available === false`;
  - an ongoing pregnancy gives exactly `{ available: false }` (Review Focus 1);
  - a happy path returns the four keys with the values Tasks 1-3 would produce;
  - every SQL string sent for `medical_records` contains `patient_id = ?` and gets the patient id in its parameters (Review Focus 3);
  - two versions of one USG record: the higher `version` is used;
  - a visit at `rsia_melinda` appears as a USG entry labelled "RSIA Melinda" and is ignored as a kontrol source.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement the service.**
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(portal): gyn cards service`.

### Task 5: Route, mount and guard rule

**Files:**
- Create: `staff/backend/routes/patient-gyn-cards.js`
- Modify: `staff/backend/server.js` (next to the emergency-card mount, about line 805), `staff/backend/security/patientRouteAccess.js` (next to the emergency-card rules, about line 102)
- Test: `staff/backend/tests/unit/PatientGynCardsRoutes.test.js`, `staff/backend/tests/unit/patientRouteAccess.test.js`

**Interfaces:**
- Consumes: `getPatientGynCards()` from Task 4.
- Produces: `createPatientGynCardsRouter({ cards, verifyPatientToken, logger })` mounted at `/api/patient/gyn-cards`; `GET /` answers `{ success: true, available: false }` or `{ success: true, available: true, age_group, kontrol, cycle, usg }`, with the three no-store headers of `routes/patient-emergency-card.js`.

- [ ] **Step 1: Write the failing tests** (pattern of `tests/unit/EmergencyCardRoutes.test.js`): 401 without a patient; gate off gives `{ success: true, available: false }` and `getCards` is not called; happy path body; `Cache-Control` contains `no-store`; `getCards` rejecting gives 500 `{ success: false, message: 'Gagal memuat kartu kesehatan' }` (Review Focus 4). Add `['GET', '/api/patient/gyn-cards']` to the allowed list and `['POST', '/api/patient/gyn-cards']` to the refused list in `patientRouteAccess.test.js`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement** the router, the mount and the rule `createRule('GET', /^\/api\/patient\/gyn-cards$/)`.
- [ ] **Step 4: Run both test files, expect PASS.**
- [ ] **Step 5: Commit** `feat(portal): GET /api/patient/gyn-cards`.

### Task 6: Browser view module

**Files:**
- Create: `public/scripts/gyn-cards-view.js`, `public/styles/gyn-cards.css`
- Test: `staff/backend/tests/unit/GynCardsView.test.js`

**Interfaces:**
- Consumes: the response of Task 5.
- Produces (ES module, no imports):
  - `export const APPROVED_STATIC_CONTENT = false;`
  - `export function homeLines(data) -> [{ id, title, desc, action: { label, href } }]` (0 to 3 items, ids `kontrol`, `cycle`, `usg`)
  - `export function renderPage(data, { linkAttrs }) -> string` (HTML of the full cards; every value passed through an HTML escape)
  - `export async function saveFirstPeriod(dateYmd, { token, fetchImpl }) -> { ok, message }` (posts `{ period_start_date }` to `/api/fertility-calendar`)
  - `export function formatDate(ymd) -> '9 Januari 2027'` and `formatDayDate(ymd) -> 'Sabtu, 9 Januari 2027'`, built from calendar parts.
- Copy fixed by the spec: "Kontrol berikutnya", "Hari ini", "N hari lagi", "Sudah booking: <date>", "Jadwal kontrol sudah lewat", "Booking" (to `/booking-klinik.html`), "Siklus haid", "Haid terakhir <date>", "Hari ke-N", "Perkiraan haid berikutnya ± <date>", "Rata-rata siklus N hari", "Menurut catatan klinik <date>", "Hari pertama haid terakhir", "Hasil USG terakhir", "Sebelumnya: <value> (<date>, <mr_id>)", "Lihat". Page link: `/kesehatan-saya.html`; Album USG link: `/album-usg.html` (verify the file name in `public/`).
- `can_log === 'page'` links to `/fertility-calendar.html`; `'inline'` renders a date input (max = today) and never any link to that page.

- [ ] **Step 1: Write the failing tests** (load the module the way `tests/unit/HomeEmergencyCard.test.js` loads an ES module): `homeLines` for each kontrol state; a `cycle` with `source: null` gives the invitation line; an `inline` cycle's page HTML has an `<input type="date"` and does not contain `fertility-calendar`; a `kesan` of `<script>x</script>` is escaped; the page HTML shows the latest entry before history entries and prints each entry's `mr_id`; with `APPROVED_STATIC_CONTENT` false the HTML has no element with class `gyn-note`; `usg.latest === null` gives no `usg` line.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement the module and the CSS.** CSS scoped under `.gyn-cards`, sizes per Global Constraints, no `vh` units.
- [ ] **Step 4: Run, expect PASS.**
- [ ] **Step 5: Commit** `feat(portal): gyn cards view module`.

### Task 7: Beranda section

**Files:**
- Create: `public/scripts/patient-shell/home-gyn-cards.js`
- Modify: `public/scripts/patient-shell/home-visits.js` (one more dynamic import beside the emergency-card one), `public/scripts/patient-menu-shell.js` (only the `?v=` of `home-visits.js`), `public/sw.js` (`CACHE_VERSION = '20261219sehat1'`)
- Test: `staff/backend/tests/unit/HomeGynCards.test.js`; existing `PatientHomeVisitCard.test.js`, `HomeEmergencyCard.test.js`, `FrontendModularizationStage2Wave5.test.js`

**Interfaces:**
- Consumes: `homeLines` from Task 6.
- Produces `export async function loadHomeGynCards(doc, fetchJson) -> boolean`: fetches `/api/patient/gyn-cards`; when `available` and `homeLines` is not empty, inserts `<section id="home-gyn-cards-section" class="section">` headed "Kesehatan saya" after `#home-emergency-card-section` when that exists, else after `#home-visit-section`; one `.status-panel.show` per line. Otherwise removes an existing section. Never throws.

- [ ] **Step 1: Write the failing tests** with the fake DOM of `HomeEmergencyCard.test.js`: section inserted with three panels; `available: false` inserts nothing and removes an old section; a rejecting `fetchJson` resolves `false` (Review Focus 4); a second call does not duplicate the section; `patient-menu-shell.js` is still under 176000 bytes and imports `home-visits.js?v=20261219sehat1`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement.** The emergency-card line is inserted asynchronously, so order the two sections after both loads settle (re-anchor on each call).
- [ ] **Step 4: Run the new test and the three existing ones, expect PASS.**
- [ ] **Step 5: Commit** `feat(portal): Kesehatan saya section on Beranda`.

### Task 8: Page `/kesehatan-saya.html`

**Files:**
- Create: `public/kesehatan-saya.html`, `public/scripts/kesehatan-saya.js`
- Test: `staff/backend/tests/unit/KesehatanSayaPage.test.js`; existing `WebHardeningPlan.test.js`, `PatientPortalNoDibyaLogo.test.js`, `PortalApiAddresses.test.js`

**Interfaces:**
- Consumes: `renderPage`, `saveFirstPeriod` from Task 6.
- Produces: the page on the native tool shell. Copy the head and shell markup of `public/kartu-darurat.html` (title "Kesehatan Saya - SISIwanita", hero "Kesehatan saya."). States: loading; `available: false` or no card gives "Belum ada data kesehatan untuk ditampilkan."; request failure gives "Data belum dapat dimuat. Coba lagi." with a retry button. After a successful inline save the page reloads its data from the server.

- [ ] **Step 1: Write the failing tests:** the HTML has the locked viewport, no `dibya` logo path, loads `gyn-cards-view.js`, `kesehatan-saya.js` and `gyn-cards.css` with `?v=20261219sehat1`, and is not listed in `NEVER_LOCKED` of `pre-anamnesa-lock.js`.
- [ ] **Step 2: Run, expect FAIL.**
- [ ] **Step 3: Implement the page and its script.**
- [ ] **Step 4: Run the new test and the three existing ones, expect PASS.**
- [ ] **Step 5: Commit** `feat(portal): Kesehatan Saya page`.

### Task 9: Verifier, browser check, docs, release

**Files:**
- Create: `staff/backend/scripts/verify-gyn-cards-isolated.js` (pattern of `verify-emergency-card-isolated.js`), `staff/backend/tests/browser/gyn-cards.cjs` (pattern of `tests/browser/emergency-card.cjs`)
- Modify: `CLAUDE.md` (new section 89, short: what, gate, endpoint, rules that surprise, versions)

- [ ] **Step 1: Write the scratch-database verifier.** Cases: pregnant patient (not available); patient with kontrol upcoming, booked, overdue 91 days; patient with two USG visits at two locations; `medical_records` unique key is `(mr_id, record_type)` (CLAUDE.md section 87), so one row per visit and type; under-20 patient; patient whose pregnancy ended 2 months ago.
- [ ] **Step 2: Write the browser script** (local static server, mocked API): Beranda section with three lines; the page with full cards; an under-20 patient saves a period, the mocked API then returns it, and the page shows "Haid terakhir". Screenshots to the output dir.
- [ ] **Step 3: Run the full unit suite on the base commit and on head** (`npx jest --testPathPatterns=unit --coverage=false`), compare the failing lists; no new failure.
- [ ] **Step 4: Write CLAUDE.md section 89 and commit** `docs: CLAUDE.md 89 gyn cards stage 1`.
- [ ] **Step 5: Open the PR, merge when green, deploy** with the bundle method of CLAUDE.md section 42 and `pm2 reload` of the backend. No migration. Gate stays off.
- [ ] **Step 6: On the VPS run the verifier**, then set `GYN_CARDS_LIVE=true` and `GYN_CARDS_PATIENTS=P2026669,P2026510` (back up `.env` first), `pm2 reload ... --update-env`.
- [ ] **Step 7: Live check as P2026669** (short JWT minted on the VPS): the endpoint answers; Beranda and the page load after the 60 s nginx lag. Record an inline period only if the test account is under 20; otherwise check the `page` link. Close the page and open it again in a fresh session to confirm saved data persists.
- [ ] **Step 8: Report to the user** what was verified and what was not, and ask before opening to all patients.
