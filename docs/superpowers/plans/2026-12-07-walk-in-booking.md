# Booking Walk-in Private Clinic Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff can create a Private Clinic booking for a walk-in patient on any date from today, without a session or slot, and it appears in the patient portal labelled "Walk-in".

**Architecture:** A walk-in is a `sunday_appointments` row with `session` and `slot_number` NULL and `booking_source='walk_in'`. One small service owns the walk-in rules and constants; the central session-label helper returns "Walk-in" for a row without a session; every reader of session/slot is made NULL-safe. Periksa, billing, saldo and closing are not touched.

**Tech Stack:** Node/Express, MySQL (MariaDB), Jest, vanilla JS staff panel (`staff/public`) and patient portal (`public`).

**Spec:** `docs/superpowers/specs/2026-12-07-walk-in-booking-design.md`

## Global Constraints

- Label is exactly `Walk-in`. No screen, message or notification may show `Unknown`, `null` or `- -` for a walk-in.
- Walk-in row: `booking_source='walk_in'`, `session NULL`, `slot_number NULL`, `status='confirmed'`, `confirmed_at=NOW()`, `confirmation_token NULL`, `confirmation_popup_enabled_at NULL`, policy columns NULL, `chief_complaint` `'-'` when empty.
- Dates are WIB calendar days: use `formatDateLocal` (`staff/backend/utils/date.js`), never `toISOString()`.
- Valid categories: `obstetri`, `gyn_repro`, `gyn_special` (default `obstetri`).
- Permission for create: `online_queue.write` (registry default for POST on `/api/sunday-appointments`; do not put `confirm`, `sync` or `export` in the path).
- Never hardcode role names/ids or token keys (CLAUDE.md "Code Standards"). New `onclick` handlers are exported on `window`.
- Do not change `start-clinic-record`, billing, saldo or closing code.
- Commit messages: no `Co-Authored-By` line (CLAUDE.md).
- Run tests from `staff/backend`: `node node_modules/jest/bin/jest.js <file> --forceExit`.
- Versions at the end: staff `v528` → `v529` (replace every `v528` reference in `staff/public/index-adminlte.html` and `STAFF_PWA_VERSION` in `staff/public/sw.js`); patient `CACHE_VERSION` in `public/sw.js` → `20261207walkin1`.

## Review Focus

1. A patient with no phone number gets a walk-in → created, `patient_phone` NULL (Task 2 test).
2. Two staff press Simpan for the same patient and date at once → exactly one row (Task 2: check + insert in one transaction with `SELECT ... FOR UPDATE` on the `patients` row; test asserts the second call gets 409).
3. A walk-in whose date is later disabled, then the patient opens the portal → still shown as "Walk-in", not cancelled (Task 5 bulk-cancel test).
4. A walk-in dated today created after 21:00 WIB, when the practice cards no longer show today → still listed in the Walk-in card (Task 3 `/list?source=walk_in&from=` test uses the WIB date, no hour cutoff).
5. An archived then restored walk-in → comes back with `booking_source='walk_in'` and NULL session/slot (Task 5 archive test).

---

### Task 1: Schema, constants and the central label

**Files:**
- Create: `staff/backend/migrations/20261207_walk_in_bookings.sql`
- Create: `staff/backend/services/WalkInBooking.js`
- Modify: `staff/backend/services/booking-session-settings.js:119-125` (`getSessionLabelFromSettings`)
- Modify: `staff/backend/routes/sunday-appointments.js:105-107` (wrapper fallback)
- Test: `staff/backend/tests/unit/WalkInBooking.test.js`

**Interfaces:**
- Produces (from `services/WalkInBooking.js`):
  - `WALK_IN_SOURCE = 'walk_in'`, `PORTAL_SOURCE = 'portal'`, `WALK_IN_LABEL = 'Walk-in'`
  - `isWalkIn(row): boolean` — true when `row.booking_source === 'walk_in'` **or** `row.session == null`
  - `WALK_IN_FORBIDDEN_STATUSES = ['pending', 'pending_confirmation']`
- `getSessionLabelFromSettings(settings, session)` returns `'Walk-in'` when `session` is `null`/`undefined`/`''`.

- [ ] **Step 1: Write the migration.** For BOTH `sunday_appointments` and `sunday_appointments_archive` (live schema 2026-12-07: both have `session tinyint(4) NOT NULL`, `slot_number tinyint(4) NOT NULL`):

```sql
ALTER TABLE sunday_appointments
  MODIFY session TINYINT(4) NULL COMMENT 'NULL = walk-in (no session)',
  MODIFY slot_number TINYINT(4) NULL COMMENT 'NULL = walk-in (no slot)',
  ADD COLUMN booking_source ENUM('portal','walk_in') NOT NULL DEFAULT 'portal',
  ADD COLUMN created_by_staff VARCHAR(64) NULL;
```

Same four changes on `sunday_appointments_archive`. Before writing, run `SHOW CREATE TABLE sunday_appointments_archive` on the VPS (`ssh dokterdibya`) and keep any column attributes it has; make the file idempotent the way neighbouring 2026 migrations are (check `information_schema.columns` before `ADD COLUMN`).

- [ ] **Step 2: Write the failing tests** in `WalkInBooking.test.js`:

```js
test('isWalkIn: by source or by missing session', () => {
    expect(isWalkIn({ booking_source: 'walk_in', session: null })).toBe(true);
    expect(isWalkIn({ booking_source: 'portal', session: null })).toBe(true);
    expect(isWalkIn({ booking_source: 'portal', session: 2 })).toBe(false);
    expect(isWalkIn(null)).toBe(false);
});
test('session label is "Walk-in" when there is no session, unchanged otherwise', () => {
    const settings = [{ session: 1, label: '08:00 - 10:30 (Pagi)' }];
    expect(getSessionLabelFromSettings(settings, null)).toBe('Walk-in');
    expect(getSessionLabelFromSettings(settings, undefined)).toBe('Walk-in');
    expect(getSessionLabelFromSettings(settings, 1)).toBe('08:00 - 10:30 (Pagi)');
    expect(getSlotTimeFromSettings(settings, null, null)).toBeNull();
});
test('the migration makes session and slot nullable on both tables and adds the source columns', () => {
    // read the .sql file; expect it to mention both table names, "booking_source", "created_by_staff",
    // and "MODIFY session" / "MODIFY slot_number" with NULL
});
```

- [ ] **Step 3: Run** `node node_modules/jest/bin/jest.js tests/unit/WalkInBooking.test.js --forceExit` → FAIL (module not found).
- [ ] **Step 4: Implement** the constants module and the label change (`WALK_IN_LABEL` imported into `booking-session-settings.js`; the route wrapper keeps `|| 'Unknown'` only for a non-null unknown session).
- [ ] **Step 5: Run** the test → PASS. Also run `tests/unit/BookingSessionBreak.test.js tests/unit/BookingBreakDisplay.test.js` → PASS.
- [ ] **Step 6: Commit** `feat(walk-in): schema, constants and Walk-in session label`.

---

### Task 2: Create a walk-in (service + route)

**Files:**
- Modify: `staff/backend/services/WalkInBooking.js`
- Modify: `staff/backend/routes/sunday-appointments.js` (new route near `/:id/manual-confirm`, line ~804; must be declared before any `/:id` POST that could shadow `/walk-in`)
- Test: `staff/backend/tests/unit/WalkInBooking.test.js`, `staff/backend/tests/unit/StaffWalkInBookingRoute.test.js` (follow the harness of `tests/unit/StaffManualAppointmentConfirmation.test.js`)

**Interfaces:**
- Consumes: Task 1 constants.
- Produces: `createWalkInBooking(db, { patientId, appointmentDate, category, chiefComplaint, staffId, today }) -> Promise<row>`; throws `WalkInError` (`{ status, code, message }`) with codes `PATIENT_NOT_FOUND` (404), `INVALID_DATE` (400), `ALREADY_BOOKED` (409).
- Route: `POST /api/sunday-appointments/walk-in`, `verifyStaffToken`. Body `{ patient_id, appointment_date?, consultation_category?, chief_complaint? }`. 201 `{ success: true, appointment: {..., is_walk_in: true, sessionLabel: 'Walk-in'} }`.

- [ ] **Step 1: Write failing service tests** (fake `db` with `getConnection()`/`query` as other service tests do):
  - `refuses an unknown patient` → code `PATIENT_NOT_FOUND`.
  - `refuses a malformed date and a date before today (WIB)` → `INVALID_DATE` for `'2026-13-40'`, `'07/12/2026'`, and `today - 1 day`; accepts `today`.
  - `refuses when the patient already has a booking that date that is not cancelled/no_show` → `ALREADY_BOOKED`, message contains the date; a `cancelled` or `no_show` row on that date does not block.
  - `inserts a confirmed walk-in`: the INSERT params contain `booking_source 'walk_in'`, `session null`, `slot_number null`, `status 'confirmed'`, `created_by_staff` = staffId, `chief_complaint '-'` when empty, category falls back to `'obstetri'` for an invalid value, `patient_name`/`patient_phone` copied from `patients` (phone may be null).
  - `locks the patient row before checking` (Review Focus 2): the first query in the transaction is a `SELECT ... FROM patients WHERE id = ? FOR UPDATE`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement `createWalkInBooking`.** One transaction: lock patient row, same-date check, insert, commit; rollback and release on error.
- [ ] **Step 4: Write failing route tests:** 401 without a staff token; 400 when `patient_id` missing; closed date → 409 (the route calls `acquireSundayClinicAccountingDateGuard(db, { clinicDate: <date> })` and releases it on finish/close like `requireOpenSundayClinicAccountingDate`); success → 201, `realtimeSync.broadcastNewBooking` called with `session_label: 'Walk-in'`; `WalkInError` keeps its status and message.
- [ ] **Step 5: Implement the route.** Default date = `formatDateLocal(new Date())`; `staffId = String(req.user.id)`.
- [ ] **Step 6: Run** both test files → PASS.
- [ ] **Step 7: Commit** `feat(walk-in): staff endpoint to create a walk-in booking`.

---

### Task 3: Booking routes become walk-in aware

**Files:**
- Modify: `staff/backend/routes/sunday-appointments.js` — `/book` (357-560), `/my-bookings` (563), `/patient` (613), `PUT /:id/cancel` (1191), `/list` (1348), `PUT /:id/status` (1517)
- Test: `staff/backend/tests/unit/StaffWalkInBookingRoute.test.js`

**Interfaces:**
- Consumes: `isWalkIn`, `WALK_IN_SOURCE`, `WALK_IN_FORBIDDEN_STATUSES`.
- Produces: every booking object returned by these routes has `is_walk_in: boolean`.

- [ ] **Step 1: Write failing tests:**
  - `/list?source=walk_in&from=2026-12-07` → SQL has `a.booking_source = ?` and `a.appointment_date >= ?`, ordered `a.appointment_date ASC, a.id ASC`; rows carry `is_walk_in: true`, `sessionLabel: 'Walk-in'`, `time: null`.
  - `/list` without `source` → default order is `a.appointment_date DESC, a.session IS NULL, a.session ASC, a.slot_number ASC, a.id ASC`.
  - `/book`: the one-upcoming query adds `AND booking_source = 'portal'`; a separate check refuses the chosen date when the patient has a non-cancelled/no_show walk-in on it → 409 `Anda sudah terdaftar walk-in di Klinik Privat pada tanggal tersebut.`
  - `PUT /:id/cancel` (patient) on a walk-in → 403 `Booking walk-in hanya dapat dibatalkan oleh klinik.`, no UPDATE issued.
  - `PUT /:id/status` on a walk-in with `pending` or `pending_confirmation` → 400; `cancelled` → allowed, and the patient notification text contains `Walk-in` and not `null`.
  - `/my-bookings` and `/patient` rows for a walk-in: `is_walk_in: true`, `sessionLabel: 'Walk-in'`, `slot_time: null`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** In `/patient`, `isPast` for a walk-in is true only when the date is before today (WIB), not from 00:00 of the visit date.
- [ ] **Step 4: Run** this file plus `tests/unit/StaffManualAppointmentConfirmation.test.js tests/unit/ClinicBookingConfirmationPolicy.test.js` → PASS.
- [ ] **Step 5: Commit** `feat(walk-in): list, book, cancel and status rules for walk-ins`.

---

### Task 4: Queue

**Files:**
- Modify: `staff/backend/services/sunday-clinic/queue.js` (150-160 queue-near reminder; 259-300, 340-361, 536-587 queue queries)
- Test: `staff/backend/tests/unit/PatientHomeQueue.test.js` (or the suite that already covers `queue.js`; add a `walk-in` describe)

**Interfaces:**
- Consumes: `isWalkIn`, `WALK_IN_LABEL`.
- Produces: queue items carry `is_walk_in`, `session_label: 'Walk-in'`, `slot_time: null` for walk-ins.

- [ ] **Step 1: Write failing tests:**
  - Order: given slotted rows (session 1 slot 2, session 2 slot 1) and walk-ins (ids 50, 40), the queue is `[s1/2, s2/1, walk-in 40, walk-in 50]` (every `ORDER BY` uses `session IS NULL, session, slot_number, id`).
  - Patients ahead: for walk-in 50 = unfinished slotted patients of that date + unfinished walk-ins with a lower id; for a slotted patient walk-ins are never counted.
  - Queue-near reminder: walk-ins are not grouped as "session 0" and get no reminder.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** the queue suites (`PatientHomeQueue`, `PatientQueueCollapse`, `PatientQueuePreview`, `Task8ClinicScheduleQueueAccess`) → PASS.
- [ ] **Step 5: Commit** `feat(walk-in): walk-ins queue after scheduled patients`.

---

### Task 5: Other backend readers

**Files:**
- Modify: `staff/backend/services/WhatsAppReminderJobs.js:13-23,131-137`; `staff/backend/services/appointmentReminder.js:91-101`; `staff/backend/routes/booking-settings.js:266-325,365,497-519`; `staff/backend/routes/staff-payroll.js:84-123`; `staff/backend/routes/patient-activity.js:51`; `staff/backend/services/DocBoardService.js:389-433`; `staff/backend/routes/appointment-archive.js:139-153,233-259`
- Test: `tests/unit/WhatsAppReminderJobs.test.js`, `tests/unit/BookingCancelDate.test.js`, `tests/unit/StaffPayrollService.test.js` (or the payroll route suite that covers practice dates), new `tests/unit/WalkInBookingReaders.test.js` for the rest (source-contract tests in the style already used by the repo, e.g. reading the file and asserting the SQL fragment)

- [ ] **Step 1: Write failing tests,** one per reader:
  - WhatsApp reminder candidates and `appointmentReminder` H-1: SQL excludes `booking_source = 'walk_in'` (assert the fragment `booking_source = 'portal'`).
  - Disable-date bulk cancel: the UPDATE/SELECT is limited to `booking_source = 'portal'`; a walk-in on that date stays `confirmed`.
  - Bookings list in booking-settings: a walk-in row's label is `Walk-in`, never `Sesi null`; force-cancel notification text has no `null`.
  - Payroll practice dates: query has `booking_source = 'portal'`.
  - Patient activity: the detail expression is null-safe (`COALESCE`/`IF`) and yields text containing `Walk-in`.
  - DocBoard `syncInternal`: order uses `session IS NULL` first key; label `Walk-in`; `slot_number` passed as NULL (live `docboard_patients.slot_number` is nullable).
  - Archive and restore: both column lists include `booking_source` and `created_by_staff`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.**
- [ ] **Step 4: Grep sweep.** `grep -rn "\.session\b\|slot_number" staff/backend/routes staff/backend/services --include=*.js | grep -i "sunday_appointments\|sa\.\|apt\.\|appointment"` — for every reader not listed in the spec table, apply the rule (label "Walk-in", no time, sorted last, no error) and add it to `WalkInBookingReaders.test.js`. Record what was found in the commit body.
- [ ] **Step 5: Run** the touched suites → PASS. **Step 6: Commit** `feat(walk-in): reminders, bulk cancel, payroll, DocBoard and archive handle walk-ins`.

---

### Task 6: Staff panel

**Files:**
- Modify: `staff/public/scripts/klinik-private.js` (clinic definitions `:12-15`, render `:158-238`, load `:438-530`, window exports)
- Modify: `staff/public/index-adminlte.html` (Klinik Privat page markup near `:904`; new modal `#modal-walk-in-booking`; every `v528` → `v529`)
- Modify: `staff/public/sw.js` (`STAFF_PWA_VERSION = 'v529'`)
- Modify: `staff/public/scripts/kelola-appointment.js` (session badge, sort, statistics: null-safe, label "Walk-in")
- Test: `staff/backend/tests/unit/StaffWalkInPanel.test.js` (source-contract tests, as other staff-panel suites do)

**Interfaces:**
- Consumes: `POST /api/sunday-appointments/walk-in`, `GET /api/sunday-appointments/list?source=walk_in&from=<today WIB>`, `GET /api/patients?view=basic&search=<q>&limit=10`.
- Produces: `window.openWalkInBookingModal()`, `window.searchWalkInPatient()`, `window.selectWalkInPatient(id)`, `window.saveWalkInBooking()`.

- [ ] **Step 1: Write failing tests:** the script calls `/api/sunday-appointments/walk-in` with `getAuthToken()`-based auth as the file's other calls do; the four handlers are assigned on `window`; the button is rendered only when `hasAccountPermission('online_queue.write')`; the Walk-in card's rows use the same Periksa handler (`handleKlinikPeriksa`); no `v528` remains in `index-adminlte.html`; `kelola-appointment.js` contains the `Walk-in` label path for a null session.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement.** Third card "Walk-in" below the two clinic cards, same table columns but first column shows the date (`dateFormatted`) and the badge `Walk-in` instead of time/slot; empty state "Belum ada booking walk-in". Modal fields: search box + result list (name, id, phone), date input (`value` = today WIB, `min` = today WIB — build the string from local date parts, not `toISOString`), category select (Obstetri / Ginekologi Reproduksi / Ginekologi Khusus), keluhan textarea (optional), buttons Batal / Simpan. Simpan is disabled until a patient is chosen; server `message` is shown on error; on success close, reload the card. AdminLTE overrides use `!important`; no `vh` units in the modal (CLAUDE.md §25).
- [ ] **Step 4: Run** the test + `tests/unit/StaffShellRefactorPhase1.test.js` → PASS.
- [ ] **Step 5: Browser check** with the local staff UI harness (memory note "Local staff UI harness"): open the Klinik Privat fragment, open the modal, confirm layout at desktop and 375px width.
- [ ] **Step 6: Commit** `feat(walk-in): Walk-in card and booking modal on the Klinik Privat page; staff v529`.

---

### Task 7: Patient portal

**Files:**
- Modify: `public/scripts/patient-menu-shell.js:1782-1802` (home panel + cancel button), `public/riwayat-kunjungan.html:627-640`, `public/antrian.html:1404-1424,1488-1498`, `public/sisiwanita/index.html:6385`, `newdesign/patient-portal.html:2827` (same rendering rule; it still calls `/my-bookings`)
- Modify: `public/sw.js` (`CACHE_VERSION = '20261207walkin1'`)
- Test: `staff/backend/tests/unit/PatientWalkInPortal.test.js` (source-contract)

**Interfaces:**
- Consumes: `is_walk_in`, `sessionLabel`, `slot_time` from `/my-bookings`, `/patient`, queue endpoints.

- [ ] **Step 1: Write failing tests:** each file branches on `is_walk_in`; the walk-in branch renders the literal `Walk-in`; the cancel button condition includes `!booking.is_walk_in`; `antrian.html` uses the server's "patients ahead" value for a walk-in instead of the same-session/lower-slot formula; `CACHE_VERSION` is `20261207walkin1`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** Home panel text for a walk-in: `<tanggal> · Walk-in`. Riwayat: `Walk-in` in place of `Sesi … - …`. Antrian: `Walk-in` in place of `<label> • Slot <n>`.
- [ ] **Step 4: Run** the test + `tests/unit/WebHardeningPlan.test.js` → PASS.
- [ ] **Step 5: Commit** `feat(walk-in): patient portal shows staff-created walk-in bookings; patient 20261207walkin1`.

---

### Task 8: Full test run, deploy, live check, docs

**Files:**
- Modify: `CLAUDE.md` (new section "56. Booking Walk-in Private Clinic")

- [ ] **Step 1:** Run the whole unit suite on the VPS copy as the memory note "VPS jest runner" describes; compare the failing list with the baseline at `main` before this work. No new failures.
- [ ] **Step 2:** Push to `main`. Stage the staff release `v529` on the VPS BEFORE pulling (memory note "Staff asset release staging").
- [ ] **Step 3:** Back up both tables' structure (`SHOW CREATE TABLE` output to `/root/backups/`), run `20261207_walk_in_bookings.sql`, verify with `SHOW CREATE TABLE`.
- [ ] **Step 4:** Deploy by git bundle + `git merge --ff-only`, `pm2 reload ecosystem.config.js --only dibyaklinik-backend`, `/api/health` = 200, staff release verifier.
- [ ] **Step 5: Live check** with Test Pasien `P2026669`: mint a short staff token on the VPS, `POST /walk-in` for today → 201; `GET /list?source=walk_in&from=<today>` shows it; with a short patient token `GET /my-bookings` shows `is_walk_in: true`, `sessionLabel: 'Walk-in'`; `PUT /:id/cancel` as the patient → 403; a second `POST /walk-in` same date → 409. Leave the booking in place for the bill-VA pilot (the user presses Periksa).
- [ ] **Step 6:** Write CLAUDE.md §56 (what a walk-in row is, the readers' rule, rollback note, versions) and update the memory notes. Commit `docs: walk-in booking rules` and push.
