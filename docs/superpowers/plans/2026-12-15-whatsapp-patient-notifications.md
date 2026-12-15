# WhatsApp Patient Notifications + Expiry at Clinic Start — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Unconfirmed bookings expire at the clinic start time of their date, and three personal notices plus optional announcements reach consenting patients over the Meta WhatsApp Cloud API.

**Architecture:** Part A replaces the fixed 14:00 with one pure helper (`ClinicStartTime`) used by the expiry job, the booking route and both confirm routes. Part B adds a gate-keeping service (`PatientWhatsAppNotifier`) in front of the existing `WhatsAppTemplateSender`, called explicitly from three call sites, plus a queued broadcast for announcements. Everything in Part B is off until env switches are set.

**Tech Stack:** Node.js, Express, MySQL (mysql2), node-cron, Jest 30 (dependency injection, no `jest.mock`), vanilla JS modules in `public/` and `staff/public/`.

**Spec:** `docs/superpowers/specs/2026-12-15-whatsapp-patient-notifications-design.md` (read it first; section numbers below refer to it).

## Global Constraints

- All paths are relative to the repo root; backend code is under `staff/backend/`. Run tests from `staff/backend`: `npx jest tests/unit/<File>.test.js --coverage=false`.
- No clinical content, document name, amount or complaint in any WhatsApp text. Portal name is written "Sisiwanita" in WhatsApp texts.
- A WhatsApp failure never throws into, delays, or is awaited inside a clinic action, a DB transaction or a payment callback.
- No runtime `CREATE TABLE` / `ALTER TABLE`: schema only from the migration file of Task 4.
- Never hardcode roles or token keys (CLAUDE.md §1–4). Patient routes: `verifyPatientToken`, no-cache headers, and a rule in `security/patientRouteAccess.js`.
- Dates are WIB calendar days. Never `toISOString()` for a date, never `new Date('YYYY-MM-DD')` for weekday/day math.
- Byte budgets: do not add markup or logic to `staff/public/index-adminlte.html` or `public/scripts/patient-menu-shell.js`; new UI lives in modules.
- Secrets (`WHATSAPP_CLOUD_*`) are never logged, printed or committed.
- Commit messages have NO `Co-Authored-By` line (project rule). Commit after every task; push at the end of each part.
- Old WhatsApp jobs (`janji_h1`, `janji_belum_konfirmasi`, `kontrol_h3`) and their flags stay untouched and off.

## Review Focus

1. **Booking still `pending_confirmation` on a past date** (server was down at the start time): expected to expire on the next run, not stay pending forever. → test in Task 2.
2. **A date whose weekday has no active session** (special practice date): expected clinic start 14:00, not a crash or an instant expiry. → test in Task 1.
3. **Announcement title with a line break, tab, 4+ spaces, emoji or 300 characters:** Meta rejects such a parameter; expected a single line of at most 100 characters. → test in Task 11.
4. **Server restart in the middle of an announcement send:** expected to continue with the rows still `queued`, nobody receives it twice. → test in Task 11.
5. **Two patients share one phone number and one sends STOP:** expected both stop receiving, and the other's profile switch shows "off". → test in Task 10.

---

# Part A — Expiry at clinic start (spec 5.4)

### Task 1: `ClinicStartTime` helper

**Files:**
- Create: `staff/backend/services/ClinicStartTime.js`
- Test: `staff/backend/tests/unit/ClinicStartTime.test.js`

**Interfaces:**
- Consumes: `getSessionSettings()` from `services/booking-session-settings.js` (elements `{ session, isActive, dayOfWeek (0=Minggu..6=Sabtu), startTime 'HH:MM' }`).
- Produces:
  - `FALLBACK_START = '14:00'`
  - `clinicStartFromSettings(settings, dateStr) -> 'HH:MM'` (pure): earliest `startTime` among settings whose `dayOfWeek` equals the weekday of `dateStr` (`'YYYY-MM-DD'`); `FALLBACK_START` when none.
  - `getClinicStart(dateStr, { settingsApi } = {}) -> Promise<'HH:MM'>` (reads settings on every call; the settings module's own 60 s cache is invalidated when staff save a change).
  - `hasClinicStarted(dateStr, startHHMM, now = new Date()) -> boolean`: true when the WIB date of `now` is after `dateStr`, or equal and WIB time `>= startHHMM`.
  - `displayStart('09:00') -> '09.00'`.
  - `todayWib(now) -> 'YYYY-MM-DD'`, `wibMinutes(now) -> number`.

- [ ] **Step 1: Write the failing tests**

```js
const C = require('../../services/ClinicStartTime');
const S = [
  { session: 1, dayOfWeek: 0, startTime: '09:00' },
  { session: 2, dayOfWeek: 0, startTime: '16:00' },
  { session: 3, dayOfWeek: 6, startTime: '13:00' },
];
test('earliest session of that weekday', () => {
  expect(C.clinicStartFromSettings(S, '2026-12-20')).toBe('09:00'); // Sunday
  expect(C.clinicStartFromSettings(S, '2026-12-19')).toBe('13:00'); // Saturday
});
test('weekday without a session falls back to 14:00', () => {
  expect(C.clinicStartFromSettings(S, '2026-12-16')).toBe('14:00');
  expect(C.clinicStartFromSettings(null, '2026-12-20')).toBe('14:00');
});
test('a changed start time is used at once', async () => {
  const api = { getSessionSettings: jest.fn()
    .mockResolvedValueOnce(S)
    .mockResolvedValueOnce([{ session: 1, dayOfWeek: 0, startTime: '08:00' }]) };
  expect(await C.getClinicStart('2026-12-20', { settingsApi: api })).toBe('09:00');
  expect(await C.getClinicStart('2026-12-20', { settingsApi: api })).toBe('08:00');
});
test('hasClinicStarted compares in WIB', () => {
  const at = (iso) => new Date(iso); // 01:59Z = 08:59 WIB, 02:00Z = 09:00 WIB
  expect(C.hasClinicStarted('2026-12-20', '09:00', at('2026-12-20T01:59:00Z'))).toBe(false);
  expect(C.hasClinicStarted('2026-12-20', '09:00', at('2026-12-20T02:00:00Z'))).toBe(true);
  expect(C.hasClinicStarted('2026-12-20', '09:00', at('2026-12-20T17:30:00Z'))).toBe(true); // 00:30 WIB next day
  expect(C.hasClinicStarted('2026-12-21', '09:00', at('2026-12-20T10:00:00Z'))).toBe(false);
});
test('display form', () => { expect(C.displayStart('09:00')).toBe('09.00'); });
```

- [ ] **Step 2: Run** `npx jest tests/unit/ClinicStartTime.test.js --coverage=false` — Expected: FAIL (module not found).
- [ ] **Step 3: Implement the module.** Weekday from `new Date(y, m - 1, d).getDay()` after splitting the string. WIB now via `Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', ... })`.
- [ ] **Step 4: Run the test** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(booking): clinic start time helper`.

### Task 2: Expiry job follows the clinic start time

**Files:**
- Modify: `staff/backend/services/appointmentScheduler.js` (`startPracticeConfirmationExpiryJob`, lines ~448-535)
- Modify: `staff/backend/routes/sunday-appointments.js:43-44` and `staff/public/scripts/kelola-appointment.js:5` (reason lists)
- Test: `staff/backend/tests/unit/ClinicConfirmationScheduler.test.js` (extend; read it first and keep its style)

**Interfaces:**
- Consumes: `getClinicStart`, `hasClinicStarted`, `displayStart`, `todayWib` (Task 1).
- Produces: exported `runPracticeConfirmationExpiry({ now = new Date(), db, clinicStart, notify, logger } = {}) -> Promise<{ cancelled: number }>` and constant `NO_CONFIRMATION_REASON = 'Tidak konfirmasi kehadiran sebelum klinik mulai'`.

Behaviour: select `pending_confirmation` bookings with `appointment_date <= CURDATE()` and the existing `NOT_DISABLED_PRACTICE_DATE_SQL`; for each distinct date read its clinic start once; cancel a row (same guarded UPDATE as today, `cancelled_by='system'`, reason `NO_CONFIRMATION_REASON`) only when `hasClinicStarted(date, start, now)`. Notification text: `Slot Anda (<label>, nomor <n>) hangus karena tidak ada konfirmasi kehadiran sebelum klinik mulai pukul <HH.MM> WIB. Silakan hubungi staff klinik jika memerlukan bantuan.` Keep the staff broadcast. Cron becomes `'* * * * *'` (timezone `Asia/Jakarta`), with a module-level `running` flag so two runs never overlap. Add `NO_CONFIRMATION_REASON` to both `AUTO_NO_CONFIRMATION_REASONS` arrays (keep the two old strings).

- [ ] **Step 1: Write failing tests** (fake `db.query` by SQL regex, as in `WhatsAppTemplateSender.test.js`):
  - `does not cancel before the clinic start` — Sunday 09:00, `now` 08:59 WIB → `cancelled: 0`, no UPDATE.
  - `cancels at the clinic start` — `now` 09:00 WIB → 1 UPDATE whose params contain `NO_CONFIRMATION_REASON`; notify called once with a message containing `pukul 09.00 WIB`.
  - `a later-session patient follows the first session` — row with `session: 2` (16:00) on that Sunday, `now` 09:00 → cancelled.
  - `start changed to 08:00 expires at 08:00` — `clinicStart` resolves `'08:00'`, `now` 08:00 → cancelled.
  - `a past date still pending is cancelled` (Review Focus 1) — row dated yesterday, `now` 00:05 WIB → cancelled.
  - `a failing notification does not stop the others` — notify rejects for row 1 → both rows cancelled.
  - Source check: the file no longer contains `'0 14 * * *'` and the two reason arrays contain the new reason.
- [ ] **Step 2: Run** `npx jest tests/unit/ClinicConfirmationScheduler.test.js --coverage=false` — Expected: new tests FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same file plus `StaffManualAppointmentConfirmation.test.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(booking): unconfirmed bookings expire at the clinic start time`.

### Task 3: Booking and confirm routes, patient copy

**Files:**
- Modify: `staff/backend/routes/sunday-appointments.js` (`POST /book` ~396-600; `POST /:id/confirm-attendance` ~1016; token confirm route ~1196-1215)
- Modify: `public/scripts/clinic-booking-policy.js`
- Modify: `staff/backend/middleware/patientDemoGuard.js` (~218-237, only if it repeats the 14:00 text or rule)
- Test: `staff/backend/tests/unit/ClinicBookingConfirmationPolicy.test.js`, `AllClinicConfirmationCopy.test.js` (extend; read both first), new `staff/backend/tests/unit/ClinicStartBookingRules.test.js`

**Interfaces:**
- Consumes: Task 1.
- Produces (exported from the route file for tests, next to the router): `resolveBookingConfirmation({ requiresConfirmation, appointmentDate, clinicStart, now }) -> { status: 'pending_confirmation'|'confirmed', enablePopupNow: boolean }`.

Rules (spec 5.4):
- `/book`: remove the 14:00 refusal (lines ~444-448), the `WHERE (... CURTIME() < '14:00:00')` guard and its 400 answer. Status from `resolveBookingConfirmation`: session needs no confirmation → `confirmed`; same-day booking and `hasClinicStarted` → `confirmed`, popup off; otherwise `pending_confirmation` with today's popup rule (same day, or next day at/after 18:00 WIB).
- Success message when `pending_confirmation`: `Booking berhasil! Konfirmasi kehadiran Anda sebelum klinik mulai pukul <HH.MM> WIB pada hari praktik agar nama Anda muncul di antrian.` When `confirmed` directly: `Booking berhasil! Kehadiran Anda sudah tercatat.`
- Both confirm routes: replace `CURTIME() < '14:00:00'` by `CURTIME() < ?` with `<clinic start>:00` of the booking's date (select `appointment_date` as `'%Y-%m-%d'` first).
- `clinic-booking-policy.js`: `deadline = 'Pilih “Datang” sebelum klinik mulai (jam mulai sesi pertama) pada hari praktik.'`, `version = '20261215-confirmation-v2'`.
- The date-list cutoff (`cutoffHour`, lines ~100-115) is NOT changed.

- [ ] **Step 1: Write failing tests**

```js
const { resolveBookingConfirmation } = require('../../routes/sunday-appointments');
const at = (iso) => new Date(iso);
test('same day before start needs confirmation, popup on', () => {
  expect(resolveBookingConfirmation({ requiresConfirmation: true, appointmentDate: '2026-12-20',
    clinicStart: '09:00', now: at('2026-12-20T01:00:00Z') }))
    .toEqual({ status: 'pending_confirmation', enablePopupNow: true });
});
test('same day at or after start is confirmed directly', () => {
  expect(resolveBookingConfirmation({ requiresConfirmation: true, appointmentDate: '2026-12-20',
    clinicStart: '09:00', now: at('2026-12-20T02:00:00Z') }))
    .toEqual({ status: 'confirmed', enablePopupNow: false });
});
test('next day after 18:00 enables the popup, before 18:00 does not', () => {
  const base = { requiresConfirmation: true, appointmentDate: '2026-12-20', clinicStart: '09:00' };
  expect(resolveBookingConfirmation({ ...base, now: at('2026-12-19T11:00:00Z') }).enablePopupNow).toBe(true);
  expect(resolveBookingConfirmation({ ...base, now: at('2026-12-19T10:59:00Z') }).enablePopupNow).toBe(false);
});
```
  Plus source checks: `routes/sunday-appointments.js` contains no `'14:00:00'` and no `14 * 60`; the policy module's `deadline` has no `14` and `version` is `20261215-confirmation-v2`.
- [ ] **Step 2: Run** the three test files — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the three test files plus `patientRouteAccess.test.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(booking): confirm before the clinic start; same-day bookings after start are confirmed directly`. Push.

---

# Part B — WhatsApp

### Task 4: Migration

**Files:**
- Create: `staff/backend/migrations/20261215_whatsapp_patient_notifications.sql`
- Test: `staff/backend/tests/unit/WhatsAppNotificationsMigration.test.js` (reads the file; follow `ClinicBillPortalMigration.test.js`)

Content (idempotent where MySQL allows; `patients.id` is `VARCHAR(10)` `utf8mb4_unicode_ci`):
- `wa_messages.status` ENUM gains `'queued'` appended at the END of the list.
- `wa_messages` gains `error_code VARCHAR(20) NULL`.
- `patients` gains `wa_consent TINYINT(1) NULL`, `wa_consent_at DATETIME NULL`, `wa_consent_source VARCHAR(20) NULL`.
- `wa_broadcasts (id BIGINT UNSIGNED PK AUTO_INCREMENT, announcement_id INT NOT NULL UNIQUE, status ENUM('sending','done','stopped') NOT NULL DEFAULT 'sending', total INT NOT NULL DEFAULT 0, created_by VARCHAR(255) NULL, created_at, updated_at)`.
- `wa_auto_replies (phone VARCHAR(20) PRIMARY KEY, replied_at DATETIME NOT NULL)`.
- `UPDATE wa_messages SET body_text = NULL WHERE direction = 'inbound'` is NOT included (stored replies are left alone).

- [ ] **Step 1: Write the test** asserting each statement above is present and that the file has no `DROP`.
- [ ] **Step 2: Run** — FAIL. **Step 3:** write the SQL. **Step 4:** run — PASS.
- [ ] **Step 5: Commit** `feat(whatsapp): migration for consent, queue status and broadcasts`.

### Task 5: Templates and Meta error details

**Files:**
- Modify: `staff/backend/config/whatsapp-templates.js`, `staff/backend/services/whatsappService.js` (`sendViaMetaCloud` ~101-156), `staff/backend/scripts/whatsapp-send-test-template.js` (`buildSampleValues`)
- Test: extend `WhatsAppTemplateSender.test.js` neighbours: `WhatsAppSendTestTemplateScript.test.js`; new `WhatsAppTemplatesRegistry.test.js`

**Interfaces — Produces:**
- Registry entries (name = key, language `'id'`): `tagihan_terbit` params `['nama']`; `jadwal_batal` `['nama','tanggal']`; `konfirmasi_hadir` `['nama','jam']`; `pengumuman_klinik` `['nama','judul']`.
- `sendViaMetaCloud` failure result gains `errorCode` (Meta `error.code` as string, or null) and `httpStatus` (number, or null on a network error). Success result unchanged.
- `sanitizeParam(text, max) -> string` exported from the registry: collapses every whitespace run (newline, tab, 2+ spaces) to one space, trims, cuts to `max` characters.
- Test script sample values add `judul: 'Uji coba pengumuman'`.

- [ ] **Step 1: Failing tests:** registry has the four entries with those params; `sanitizeParam('A\n\tB     C', 100) === 'A B C'`; `sanitizeParam('x'.repeat(300), 100).length === 100`; with `global.fetch` stubbed to `{ ok:false, status:429, json: async () => ({ error:{ code:130429, message:'Rate limit' } }) }` the result is `{ success:false, errorCode:'130429', httpStatus:429, error:'Rate limit', method:'meta' }`.
- [ ] **Step 2:** run — FAIL. **Step 3:** implement. **Step 4:** run those files + `WhatsAppFreeformGate.test.js` — PASS.
- [ ] **Step 5: Commit** `feat(whatsapp): templates for bill, cancelled date, confirmation and announcement`.

### Task 6: Sender sends queued rows and retries

**Files:**
- Modify: `staff/backend/services/WhatsAppTemplateSender.js`
- Test: `staff/backend/tests/unit/WhatsAppTemplateSender.test.js` (extend)

**Interfaces — Produces:** `send({ purpose, refType, refId, patientId, phone, values, fromQueue = false })`; factory gains `sleep = (ms) => new Promise(r => setTimeout(r, ms))` and `retryDelayMs = 60000` options.
- `fromQueue: true` claims with `UPDATE wa_messages SET status='claimed' WHERE purpose = ? AND ref_id <=> ? AND status = 'queued'`; `affectedRows === 0` → `{ status:'skipped', reason:'already_claimed' }`. An opted-out number updates that row to `skipped` / `opted_out`.
- A failed send with `httpStatus === 429` or `>= 500` is retried exactly once after `sleep(retryDelayMs)`; any other failure is final.
- Final failure stores `error_message` and `error_code`; the return adds `errorCode`.

- [ ] **Step 1: Failing tests:** queued row claimed by UPDATE (no INSERT) and sent; queued row already taken → `already_claimed`; 429 then success → `sent`, `sendViaMetaCloud` called twice, `sleep` called with 60000; 500 twice → `failed`, called twice; errorCode `131049` → one call, UPDATE params contain `'131049'`; existing tests still pass unchanged.
- [ ] **Step 2–4:** run `npx jest tests/unit/WhatsAppTemplateSender.test.js --coverage=false` FAIL → implement → PASS (also run `WhatsAppReminderJobs.test.js`).
- [ ] **Step 5: Commit** `feat(whatsapp): sender handles queued rows and retries once on 429/5xx`.

### Task 7: `PatientWhatsAppNotifier`

**Files:**
- Create: `staff/backend/services/PatientWhatsAppNotifier.js`
- Test: `staff/backend/tests/unit/PatientWhatsAppNotifier.test.js`

**Interfaces:**
- Consumes: `createWhatsAppTemplateSender().send` (Task 6).
- Produces:
  - `createPatientWhatsAppNotifier({ db, sender, env = process.env, logger, now = () => new Date() })` → `{ notify, notifySafely, recipientsLast24h, isLive }`.
  - `notify({ patientId, purpose, refType, refId, values = {} }) -> Promise<{ status: 'sent'|'skipped'|'failed', reason? }>`; never rejects.
  - `notifySafely(args) -> void` (fire-and-forget, logs a warning on failure).
  - `recipientsLast24h() -> Promise<number>`: `COUNT(DISTINCT phone)` of outbound rows with status in `claimed, sent, delivered, read` and `created_at >= NOW() - INTERVAL 24 HOUR`.
  - `getPatientWhatsAppNotifier()` lazy singleton.
  - `PERSONAL_PURPOSES = ['tagihan_terbit','jadwal_batal','konfirmasi_hadir']`.

Order of checks in `notify` (first failing one returns `skipped` with that reason, and nothing is written unless stated):
1. `not_live` — `env.WA_NOTIFY_LIVE !== 'true'`.
2. `purpose_off` — purpose not in `PERSONAL_PURPOSES`, or `WA_NOTIFY_PURPOSES` is non-empty and does not list it.
3. `not_in_pilot` — `WA_NOTIFY_PATIENTS` non-empty and does not list `patientId`.
4. Load `SELECT full_name, wa_consent, COALESCE(NULLIF(whatsapp,''), phone) AS phone FROM patients WHERE id = ?` → `no_patient`, `no_consent` (`wa_consent !== 1`), `no_phone`.
5. `daily_limit` — the phone is not among today's recipients and `recipientsLast24h() >= Number(WA_DAILY_RECIPIENT_LIMIT || 250)`; this one inserts a `skipped` / `daily_limit` row (`INSERT IGNORE`, same key) so staff can see it.
6. `sender.send(...)` with `values.nama` = first word of `full_name` (fallback `'Ibu'`), other values passed through `sanitizeParam(v, 100)`.

- [ ] **Step 1: Failing tests,** one per reason above in that order, plus: sends with `nama: 'Siti'` for `full_name 'Siti Aminah'`; a phone already counted today is sent even at the limit; `notify` resolves `{ status:'failed', reason:'error' }` when `db.query` rejects; `notifySafely` does not throw synchronously when `notify` rejects; sender's own `skipped: already_claimed` is returned unchanged.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(whatsapp): patient notifier with consent, pilot and daily-limit gates`.

### Task 8: The three call sites

**Files:**
- Modify: `staff/backend/services/ClinicBillAutoPay.js` (`notifyBillConfirmed` ~334, `notifyAdditionalBillConfirmed` ~359; factory deps ~103)
- Modify: `staff/backend/routes/booking-settings.js` (`POST /cancel-date` loop ~554-574)
- Modify: `staff/backend/services/appointmentScheduler.js` (`startPracticeConfirmationSender` ~418-446)
- Create: `staff/backend/services/WhatsAppConfirmationNotice.js`
- Test: new `staff/backend/tests/unit/WhatsAppNoticeCallSites.test.js`, `WhatsAppConfirmationNotice.test.js`; extend the existing ClinicBillAutoPay test file (find it with `ls tests/unit | grep -i AutoPay`)

**Interfaces:**
- Consumes: `notifySafely` / `notify` (Task 7); `getClinicStart`, `displayStart` (Task 1).
- Produces: `runKonfirmasiHadir({ db, notifier, clinicStart, now, logger }) -> Promise<{ total, sent, skipped, failed }>`.

Rules:
- **`tagihan_terbit`:** both bill queries also select `id`. After `sendBillNotification` returns (whatever its result), call `whatsappNotify({ patientId, purpose:'tagihan_terbit', refType:'sc_billing' | 'sc_additional_billing', refId: 'main:<id>' | 'additional:<id>' })` through an injected dep `whatsappNotify` (default `getPatientWhatsAppNotifier().notifySafely`). The key makes the approve-changes re-notification silent on WhatsApp (spec 5.1).
- **`jadwal_batal`:** inside the existing per-booking loop, after the portal notification, `notifySafely({ patientId: booking.patient_id, purpose:'jadwal_batal', refType:'sunday_appointment', refId: booking.id, values:{ tanggal: formattedDate } })`. `formattedDate` is the variable the loop already uses.
- **`konfirmasi_hadir`:** `runKonfirmasiHadir` selects `id, patient_id` of `pending_confirmation`, `booking_source = 'portal'` bookings for tomorrow (`DATE_ADD(CURDATE(), INTERVAL 1 DAY)`) with `NOT_DISABLED_PRACTICE_DATE_SQL` (export that constant from the scheduler or move it to the new file and import it back); `jam = 'pukul ' + displayStart(await clinicStart(tomorrow))`; calls `notifier.notify` for each, one second apart (injectable `sleep`); refId = appointment id. It is called from the 18:00 cron callback after `enablePracticeConfirmationPopup` (not from the 07:00 one), wrapped in try/catch.

- [ ] **Step 1: Failing tests:**
  - bill: `notifyBillConfirmed('DRD1')` with a shown bill `{ id: 7, patient_id: 'P1' }` calls `whatsappNotify` with `refId 'main:7'`; additional → `'additional:9'`; a bill that is not shown → not called; `whatsappNotify` throwing does not change the returned `{ sent: true }`.
  - cancel-date (source check + extracted helper if the route allows): the loop contains `purpose: 'jadwal_batal'`; `force-cancel` handler does not contain `jadwal_batal`.
  - `runKonfirmasiHadir`: two rows → `notify` called twice with `values.jam === 'pukul 09.00'` and `purpose 'konfirmasi_hadir'`; SQL contains `booking_source = 'portal'` and `INTERVAL 1 DAY`; one `notify` rejecting → the other still sent, `failed: 1`; zero rows → `clinicStart` not called.
  - scheduler source check: `runKonfirmasiHadir` appears once, inside the `'0 18 * * *'` callback.
- [ ] **Step 2–4:** FAIL → implement → PASS (also run `ClinicConfirmationScheduler.test.js`).
- [ ] **Step 5: Commit** `feat(whatsapp): bill, cancelled date and attendance confirmation notices`.

### Task 9: Consent API

**Files:**
- Create: `staff/backend/routes/patient-whatsapp-consent.js`, `staff/backend/services/PatientWhatsAppConsent.js`
- Modify: `staff/backend/server.js` (mount at `/api/patient/whatsapp-consent`, next to the other `/api/patient/...` routers), `staff/backend/security/patientRouteAccess.js`
- Test: `staff/backend/tests/unit/PatientWhatsAppConsent.test.js`; extend `patientRouteAccess.test.js`

**Interfaces — Produces:**
- `GET /api/patient/whatsapp-consent` → `{ success: true, consent: null|true|false, phone_masked: '0812••••7890'|null }`.
- `PUT /api/patient/whatsapp-consent` body `{ consent: boolean, source: 'booking'|'profile'|'prompt' }` → same shape. 400 `INVALID_CONSENT` / `INVALID_SOURCE`; 400 `NO_PHONE` ("Lengkapi nomor WhatsApp di profil terlebih dahulu.") when `consent: true` and no usable number.
- Service: `getConsent(patientId)`, `setConsent(patientId, { consent, source })`, `maskPhone(phone)`. `setConsent(true)` also `DELETE FROM wa_opt_outs WHERE phone = ?` (normalised number); `setConsent(false)` leaves `wa_opt_outs` alone.
- Both routes: `verifyPatientToken`, patient id from the token only, the three no-cache headers.
- Whitelist rule: `createRule(['GET','PUT'], /^\/api\/patient\/whatsapp-consent$/)`.

- [ ] **Step 1: Failing tests:** `maskPhone('081234567890') === '0812••••7890'`; get returns `null` for a never-asked patient; set true writes `wa_consent = 1`, `wa_consent_source`, `wa_consent_at = NOW()` and deletes the opt-out for `6281234567890`; set false writes 0 and issues no DELETE; invalid source rejected; no phone + true → `NO_PHONE`; whitelist allows GET and PUT and refuses DELETE.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(whatsapp): patient consent API`.

### Task 10: Webhook — stop words, no stored text, auto-reply

**Files:**
- Modify: `staff/backend/services/WhatsAppWebhookService.js`
- Test: `staff/backend/tests/unit/WhatsAppWebhookService.test.js` (extend)

**Interfaces — Produces:** factory gains `sendText = (phone, text) => require('./whatsappService').sendViaMetaCloud(phone, text)` and `now`. `handlePayload` counts gain `autoReplies`.
- `OPT_OUT_WORDS` adds `'UNSUBSCRIBE'`.
- On a stop word: existing `wa_opt_outs` insert, then `UPDATE patients SET wa_consent = 0, wa_consent_at = NOW(), wa_consent_source = 'stop' WHERE wa_consent = 1 AND (whatsapp IN (?) OR phone IN (?))` with the number in its `62…`, `0…` and `8…` forms.
- The inbound row is still inserted (dedupe by `wa_message_id`) but `body_text` is always `NULL`.
- Any other text: reserve with `INSERT INTO wa_auto_replies (phone, replied_at) VALUES (?, NOW()) ON DUPLICATE KEY UPDATE replied_at = IF(replied_at < NOW() - INTERVAL 24 HOUR, NOW(), replied_at)`; send only when `affectedRows` is 1 (new) or 2 (updated). Text, exactly: `Nomor ini hanya untuk pemberitahuan otomatis dan tidak dipantau. Silakan gunakan portal Sisiwanita.` A failed send is logged with the error code only.
- A stop word gets no auto-reply.

- [ ] **Step 1: Failing tests:** `unsubscribe` (lower case, with a trailing `.`) opts out; STOP updates `patients` with all three number forms (Review Focus 5: two patients sharing the number are both covered by the single UPDATE); the inbound INSERT's `body_text` param is `null` for any text; first "halo" → `sendText` called once with the exact text; second within 24 h (`affectedRows: 0`) → not called; STOP → `sendText` not called; `sendText` rejecting does not reject `handlePayload`.
- [ ] **Step 2–4:** FAIL → implement → PASS (also `WhatsAppWebhookRoute.test.js`).
- [ ] **Step 5: Commit** `feat(whatsapp): replies are not stored, get one automatic answer; STOP clears consent`.

### Task 11: Announcement broadcast service

**Files:**
- Create: `staff/backend/services/WhatsAppBroadcast.js`
- Modify: `staff/backend/services/appointmentScheduler.js` (register one cron `'* * * * *'`, `Asia/Jakarta`, calling `tick`, guarded by a `running` flag)
- Test: `staff/backend/tests/unit/WhatsAppBroadcast.test.js`

**Interfaces:**
- Consumes: `sender.send({ fromQueue: true })` (Task 6), `recipientsLast24h` (Task 7), `sanitizeParam` (Task 5).
- Produces `createWhatsAppBroadcast({ db, sender, notifier, env, now, sleep, logger })` →
  - `isLive() -> boolean` (`WA_ANNOUNCE_LIVE === 'true'`).
  - `estimate() -> Promise<{ recipients, cost_idr, days }>`: recipients = patients with `wa_consent = 1`, a usable number, not deleted, number not in `wa_opt_outs`, and, when `WA_NOTIFY_PATIENTS` is non-empty, listed there (the pilot list limits announcements too); `cost_idr = Math.ceil(recipients * Number(WA_PRICE_MARKETING_IDR || 586) * 1.11)`; `days = Math.max(1, Math.ceil(recipients / Math.max(1, limit - reserve)))` with `limit = WA_DAILY_RECIPIENT_LIMIT || 250`, `reserve = WA_DAILY_PERSONAL_RESERVE || 100`.
  - `enqueue({ id, title }, createdBy) -> Promise<{ queued: number }>`: inserts the `wa_broadcasts` row, then one `wa_messages` row per recipient in patient-id order: `direction 'outbound'`, `purpose 'pengumuman_klinik'`, `ref_type 'announcement'`, `ref_id '<announcementId>:<patientId>'`, `status 'queued'`, `template_name 'pengumuman_klinik'` (`INSERT IGNORE`, batches of 100). Refuses (`{ queued: 0, reason: 'not_live' }`) when not live.
  - `stop(announcementId) -> Promise<void>`: broadcast `status = 'stopped'`; its `queued` rows become `skipped` with `error_message 'stopped'`.
  - `counts(announcementIds) -> Promise<Map<id, { queued, sent, failed, status }>>` (`sent` counts `sent, delivered, read`; `failed` counts `failed`).
  - `tick() -> Promise<{ sent: number }>`: returns at once when not live, or WIB hour `< 8` or `>= 20`; budget = `limit - reserve - recipientsLast24h()`; takes at most `Math.min(budget, 30)` queued rows of `sending` broadcasts (oldest broadcast first, patient-id order), joins `patients` for name and current number, and for each calls `sender.send({ purpose:'pengumuman_klinik', refType:'announcement', refId, patientId, phone, values:{ nama, judul: sanitizeParam(title, 100) }, fromQueue:true })`, one second apart. A row whose patient has since withdrawn consent is set `skipped` / `no_consent`. A broadcast with no `queued` rows left becomes `done`.
- The spec sentence "continues the next day at 09:00" is implemented as: continues whenever the 24-hour count allows, inside 08:00–20:00 WIB.

- [ ] **Step 1: Failing tests:** with `WA_NOTIFY_PATIENTS='P2026669'` the recipients SQL is limited to that id and `enqueue` writes one row; estimate `{ recipients: 840 }` → `cost_idr === Math.ceil(840*586*1.11)` and `days === 6`; `enqueue` writes ref ids `'35:P2026001'` and status `queued`; `tick` at 07:59 and at 20:00 WIB sends nothing; budget 2 with 5 queued → exactly 2 sends; `recipientsLast24h` ≥ `limit - reserve` → 0 sends; title `'Libur\n  Natal'` → `judul: 'Libur Natal'`, a 300-character title → 100 characters (Review Focus 3); a fresh instance over the same fake rows (restart) sends only rows still `queued`, none twice (Review Focus 4); `stop` → next `tick` sends nothing and rows are `skipped`; withdrawn consent → `skipped: no_consent`; last row sent → broadcast `done`.
- [ ] **Step 2–4:** FAIL → implement → PASS.
- [ ] **Step 5: Commit** `feat(whatsapp): queued announcement broadcast with daily budget and quiet hours`.

### Task 12: Announcement API

**Files:**
- Modify: `staff/backend/routes/announcements.js`
- Test: `staff/backend/tests/unit/AnnouncementWhatsAppRoutes.test.js`

**Interfaces — Produces:**
- `GET /api/announcements/whatsapp-estimate` (`verifyStaffToken`, `requirePermission('announcements.create')`) → `{ success, live: boolean, recipients, cost_idr, days }`. **Register it BEFORE `GET /:id`** (that route has no auth and would capture the path).
- `POST /` accepts `send_whatsapp: true`. Only when the new row's `status === 'active'` and `isLive()`: `enqueue(newAnnouncement, userId)` after the insert, not awaited by the response, errors logged. Response adds `whatsapp: { requested: boolean, queued: boolean }`.
- `GET /` (staff list) adds `whatsapp: { queued, sent, failed, status } | null` per row from `counts(ids)`.
- `PUT /:id`: read the row before the update; call `stop(id)` when the new `status` is not `active` or the title changed. `DELETE /:id`: `stop(id)` before the delete.
- The public `GET /active` payload is unchanged.

- [ ] **Step 1: Failing tests:** source check that `'/whatsapp-estimate'` is registered before `'/:id'`; handler tests with injected broadcast fake: POST without the flag → `enqueue` not called; with the flag but not live → not called, `whatsapp.queued === false`; with the flag, live, `status: 'inactive'` → not called; with the flag, live, active → called once with `{ id, title }`; PUT changing only `message` → `stop` not called; PUT changing `title` → called; PUT to `inactive` → called; DELETE → called; an `enqueue` rejection still returns 200/201.
- [ ] **Step 2–4:** FAIL → implement (export a factory or the handlers so the fake can be injected; keep the default export shape `server.js` mounts today) → PASS.
- [ ] **Step 5: Commit** `feat(whatsapp): announcement can be sent to WhatsApp with estimate and counts`.

### Task 13: Staff announcement UI

**Files:**
- Create: `staff/public/scripts/announcement-whatsapp.js` (ES module; all new markup is built here)
- Modify: `staff/public/scripts/kelola-announcement.js` (`openModal` ~415, `saveAnnouncement` ~490, `displayAnnouncements` ~208)
- Test: `staff/backend/tests/unit/AnnouncementWhatsAppUi.test.js` (source + pure-function tests)

**Interfaces — Produces** (from the new module): `mountWhatsAppOption(formEl, { fetchEstimate }) -> { isChecked(), reset() }`; `confirmText({ recipients, cost_idr, days }) -> string`; `countsLabel(whatsapp) -> string`.

Rules:
- Token via `getAuthToken()`; the tick is rendered only when the estimate answers `live: true` and only in create mode (hidden when editing).
- Label: `Kirim juga ke WhatsApp`. Under it, after ticking: `<recipients> pasien sudah setuju · perkiraan biaya Rp<cost> · selesai dalam <days> hari`. Note line: `Yang dikirim hanya judul pengumuman.`
- On save with the tick: `window.confirm(confirmText(...))`; text: `Kirim pengumuman ini ke WhatsApp <recipients> pasien? Perkiraan biaya Rp<cost>, selesai dalam <days> hari. Pesan yang sudah terkirim tidak dapat ditarik.` Cancel → nothing is saved.
- Payload adds `send_whatsapp: true`.
- List card: `WhatsApp: <sent> terkirim · <queued> menunggu · <failed> gagal`, plus ` · dihentikan` when status is `stopped`; nothing when `whatsapp` is null.
- Rupiah via the page's existing formatter; no `toLocaleString` with time options.

- [ ] **Step 1: Failing tests:** `confirmText({ recipients: 840, cost_idr: 546386, days: 6 })` contains `840 pasien`, `Rp546.386`, `6 hari`; `countsLabel({ queued: 5, sent: 10, failed: 1, status: 'sending' }) === 'WhatsApp: 10 terkirim · 5 menunggu · 1 gagal'`; `countsLabel(null) === ''`; source checks: `kelola-announcement.js` imports the module and sends `send_whatsapp`; `index-adminlte.html` does not contain `Kirim juga ke WhatsApp`; the module contains no `localStorage.getItem`.
- [ ] **Step 2–4:** FAIL → implement → PASS (also run `FrontendModularizationStage2Wave4*.test.js`).
- [ ] **Step 5: Commit** `feat(staff): WhatsApp option on patient announcements`.

### Task 14: Patient consent UI (booking, profile, Beranda)

**Files:**
- Create: `public/scripts/wa-consent.js` (ES module)
- Modify: `public/booking-klinik.html` (summary step near `policyCheckbox`, `submitBooking` ~2023), `public/profil.html` (`#notif-modal` ~1089-1140, `toggleNotifications`, `saveNotifSettings`), `public/patient-menu.html` (inline module block ~3441-3450)
- Test: `staff/backend/tests/unit/PatientWhatsAppConsentUi.test.js`

**Interfaces — Produces:** `QUESTION` (exact text below); `loadConsent({ token, fetchImpl }) -> Promise<{ consent, phone_masked }|null>` (null on any error: fail quiet); `saveConsent(consent, source, { token, fetchImpl }) -> Promise<boolean>`; `mountBookingConsent(hostEl, opts) -> { submit(): Promise<void> }`; `mountProfileConsent(hostEl, opts)`; `mountHomeConsentPrompt(opts)`.

Rules (spec 6):
- Question, exact: `Kirim pengingat dan pengumuman klinik ke WhatsApp saya (<nomor tersamar>)? Pesan hanya pemberitahuan singkat, tanpa data medis.`
- Requests use `?_t=` + `Date.now()` and `Cache-Control: no-cache`.
- **Booking:** an unticked checkbox with the question, shown only while `consent === null` and a number exists. `submit()` is called after a successful booking: ticked → `saveConsent(true,'booking')`; left unticked → nothing is saved (she is asked again next time). A failure never blocks the booking.
- **Profile:** a switch row at the top of `#notif-modal`, built by the module into a host div; changing it calls `saveConsent(value,'profile')` at once and shows the page's existing toast (`Pengaturan WhatsApp disimpan` / `Gagal menyimpan. Coba lagi.`, switch reverts on failure). `NO_PHONE` shows `Lengkapi nomor WhatsApp di profil terlebih dahulu.` The other four switches keep saving to localStorage.
- **Beranda:** `mountHomeConsentPrompt()` is imported and called in the existing inline module block of `patient-menu.html` (same `?v=` as its neighbours), not in the shell. It shows a small card with `Ya` / `Tidak` only when `consent === null`, a number exists, the token is not demo/`mock-`, and no pop up / lock overlay is open; `Tidak` saves `false` with source `prompt`; either answer removes the card.
- No checkbox is ever pre-selected.

- [ ] **Step 1: Failing tests:** `QUESTION` equals the text above with the placeholder; `loadConsent` returns null when `fetchImpl` rejects or answers 403; `saveConsent(true,'booking')` sends `PUT` with `{ consent: true, source: 'booking' }`; with a fake `doc`: booking host stays empty when `consent` is `true` or `false`; the checkbox is created with `checked === false`; home prompt is not mounted for a `mock-` token; source checks: `patient-menu-shell.js` does not contain `wa-consent`; `patient-menu.html`, `booking-klinik.html` and `profil.html` each import `/scripts/wa-consent.js`; every changed HTML page still has `user-scalable=no`.
- [ ] **Step 2–4:** FAIL → implement → PASS (also `WebHardeningPlan.test.js`, `FrontendModularizationStage2Wave6.test.js`, `PreAnamnesaEntryPoints.test.js`).
- [ ] **Step 5: Commit** `feat(portal): WhatsApp consent at booking, in profile and on Beranda`.

### Task 15: Versions, docs, full suite

**Files:**
- Modify: `public/sw.js` (`CACHE_VERSION = '20261215wa1'`) and every `?v=` of the patient files changed in Tasks 3 and 14 (same specifier everywhere a module is imported); staff version: replace EVERY `vNNN` reference of the current staff version (`v573` at plan time; check `origin/main` first) with the next number in `staff/public/index-adminlte.html` and `staff/public/sw.js`.
- Modify: `CLAUDE.md` — add section 76 "WhatsApp notices and expiry at clinic start" (rules, env switches, deploy order, rollback note below).
- Modify: `staff/backend/.env.example` if it exists (the six new variables of spec section 8 plus `WA_DAILY_PERSONAL_RESERVE`, empty/defaults, no secrets).

- [ ] **Step 1:** Bump versions; write the CLAUDE.md section. Rollback note to include: before rolling code back past this change, `SELECT COUNT(*) FROM wa_messages WHERE status = 'queued'` must be 0 (older code does not know the status), and bookings created `confirmed` after the clinic start stay valid.
- [ ] **Step 2: Full unit suite on base and head.** For the base use a second worktree (`git worktree add ../base origin/main`), never `git stash`; run `npx jest --runInBand --coverage=false --testPathPatterns=unit` in both; the list of failing tests on head must equal the list on base (the project has a known failing baseline; compare names, not counts).
- [ ] **Step 3: Commit** `chore: versions and docs for WhatsApp notices and clinic-start expiry`; push.

## Deploy and live check (after the user's go-ahead for each switch)

1. Stage the staff release directory for the new staff version on the VPS BEFORE the ff-merge (project memory: staff asset release staging).
2. Run `20261215_whatsapp_patient_notifications.sql` BEFORE the ff-merge (the consent route and sender read the new columns).
3. ff-merge, `pm2 reload ecosystem.config.js --only dibyaklinik-backend`, post verifier. Wait 60 s before checking new static files (nginx file cache).
4. Part A is live at once: check the expiry job log line every minute, and one same-day test booking by the test patient before and after the clinic start.
5. Part B stays off. The user sets the four `WHATSAPP_CLOUD_*` values herself; then `node scripts/whatsapp-send-test-template.js <own number> tagihan_terbit` once the template is approved.
6. Pilot: `WA_NOTIFY_LIVE=true`, `WA_NOTIFY_PATIENTS=P2026669`; trigger each of the three notices once; check the phone and `wa_messages`. Then `WA_ANNOUNCE_LIVE=true` with one test announcement while `WA_NOTIFY_PATIENTS` still holds only the pilot patient (the pilot list limits announcements too). Removing the list opens both to every consenting patient.
