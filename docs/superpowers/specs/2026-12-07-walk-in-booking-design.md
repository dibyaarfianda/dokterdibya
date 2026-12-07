# Booking Walk-in Private Clinic — Design

Date: 2026-12-07. Status: draft for approval.

## Intent

Staff cannot create a Private Clinic visit for a patient who did not book from the portal: the only
path to a new DRD is the **Periksa** button on a booking (`sunday_appointments`), and bookings can
only be made by the patient. Staff need to register a patient who comes in directly ("walk-in"),
on any date, without using a session slot. Once created, the booking must appear in the patient's
portal like any other booking. The first use is the bill-VA pilot for Test Pasien (P2026669).

## Goals

- Staff create a walk-in booking for an existing patient from the Klinik Privat page.
- A walk-in has no session and no slot, uses no quota, and may be on any date from today onward,
  including non-practice days.
- The booking is listed on the Klinik Privat page with the normal **Periksa** button.
- The booking appears in the patient portal, labelled "Walk-in" wherever a session/time is shown.
- No screen, message or notification shows "Unknown", "null" or "- -" for a walk-in.

## Non-goals

- No change to Periksa (`start-clinic-record`), billing, saldo or closing. They already work per
  calendar date (accounting date = `appointment_date`).
- No walk-in for hospital locations.
- No new patient notification or push when a walk-in is created (it only appears in the portal).
- No walk-in dated in the past.
- No registration of a new patient from the walk-in form (patient must already exist).

## Anti-goals

- A walk-in must never reduce the slots patients can book, and never be auto-cancelled by the
  14:00 confirmation rule.
- Existing portal bookings must behave exactly as before.

## Approaches considered

- **A. Special session number (99) + running slot number.** No NULLs, table almost unchanged,
  walk-ins sort last for free. Needs everyone to remember "99 = walk-in".
- **B. No session, no slot (NULL) + a source column. — chosen by the user (2026-12-07).**
  Cleaner data; every reader of session/slot must handle NULL.
- **C. Create the visit directly without a booking** (existing `start-walk-in` endpoint). Rejected:
  nothing would appear in the portal.

## Data

Migration `staff/backend/migrations/20261207_walk_in_bookings.sql` on `sunday_appointments`:

- `session` and `slot_number` become `TINYINT NULL` (were NOT NULL). `unique_slot`
  (date, session, slot) stays; NULLs never collide, so walk-ins are unlimited.
- `booking_source ENUM('portal','walk_in') NOT NULL DEFAULT 'portal'`.
- `created_by_staff VARCHAR(64) NULL` — id of the staff user who created the walk-in (type to match
  what `req.user.id` holds for staff; builder verifies).

A walk-in row: `booking_source='walk_in'`, `session NULL`, `slot_number NULL`, `status='confirmed'`,
`confirmed_at=NOW()`, no confirmation token, no popup time, no policy acknowledgement.
`chief_complaint` is NOT NULL in the table: an empty complaint is stored as `'-'`.

**Rollback:** code older than this change shows "Unknown"/"null" for walk-in rows and the columns
cannot go back to NOT NULL while such rows exist. Before rolling back, cancel or delete rows with
`booking_source='walk_in'`.

## Backend

### Create — `POST /api/sunday-appointments/walk-in`

`verifyStaffToken`; permission `online_queue.write` (the registry's default for a POST on this
router). Body: `patient_id`, `appointment_date` (default today, WIB), `consultation_category`
(obstetri | gyn_repro | gyn_special, default obstetri), `chief_complaint` (optional).

Refuse with a clear Indonesian message when:
- the patient does not exist (404);
- the date is malformed or before today in WIB (400);
- that date is already closed in Closing Klinik (409, same guard as `start-clinic-record`);
- the patient already has a booking on that date that is not cancelled / no_show (409, the message
  names it), so one patient never has two rows on one day.

Allowed on non-practice days and on disabled practice dates (a walk-in is by definition outside the
practice schedule). On success: insert, `realtimeSync.broadcastNewBooking` with label "Walk-in",
activity/audit entry as other staff booking actions do, respond 201 with the booking.

### Label and flags — one place

`staff/backend/services/booking-session-settings.js`: the session label helpers return `'Walk-in'`
for a row with no session (instead of null / the route's `'Unknown'` fallback); slot time stays
null. Every API that returns bookings adds `is_walk_in` (boolean): staff `/list`, patient
`/my-bookings`, `/patient`, the queue endpoints.

### Staff list

`GET /api/sunday-appointments/list` accepts `source=walk_in&from=YYYY-MM-DD` and returns walk-ins
dated `from` or later (all statuses the page already shows), ordered by date then id. Existing
calls (date + session) are unchanged and never return walk-ins.

### Readers of session/slot — required behaviour for a walk-in

| Reader | Behaviour |
|---|---|
| Portal quota `/available` | unchanged; walk-ins never counted (assert in a test) |
| `/book` "one upcoming booking" rule | counts `booking_source='portal'` only: a walk-in never blocks the patient's own booking |
| Patient `PUT /:id/cancel` | refused for a walk-in: 403 "Booking walk-in hanya dapat dibatalkan oleh klinik." Staff cancel through the existing status route |
| Popup activation (18:00/07:00) and 14:00 auto-expiry | only touch `pending_confirmation`; a walk-in is `confirmed`, so untouched (assert in a test) |
| WhatsApp reminders (`WhatsAppReminderJobs`, `appointmentReminder` H-1) | exclude walk-ins |
| Today's queue, public queue (`sunday-clinic/queue.js`) | walk-ins listed after slotted patients (`session IS NULL` last, then id), label "Walk-in", no time; queue-near reminder skips walk-ins |
| DocBoard `syncInternal` | walk-ins after slotted patients, label "Walk-in"; builder verifies the DocBoard table accepts a NULL slot |
| Staff notifications on status change / force-cancel | "Walk-in" in place of the time; never "pukul null" |
| Booking-settings bookings list | label "Walk-in" |
| Disable-date bulk cancel | walk-ins excluded (they are not practice-session bookings) |
| Payroll practice dates | walk-ins excluded (a walk-in must not add a practice day) |
| Patient activity log details | no NULL text; "Walk-in" |
| Appointment archive / restore | carries `booking_source`, `created_by_staff` and NULL session/slot; builder verifies the archive table |
| Dashboard / briefing / workdesk counts, `is_new_patient`, last-visit, USG matching | date-based; walk-ins included as normal bookings |

Additional rules (from the builder check, 2026-12-07):

- **Same date, both directions.** Portal `/book` refuses a date on which the patient already has a
  walk-in that is not cancelled / no_show ("Anda sudah terdaftar walk-in di Klinik Privat pada
  tanggal tersebut."). So one patient never has two rows on one day, whichever came first.
- **Status changes.** `PUT /:id/status` refuses `pending` and `pending_confirmation` for a walk-in
  (400); `confirmed`, `completed`, `cancelled`, `no_show` are allowed.
- **Queue position** (`antrian.html`, `queue.js` "patients ahead"): for a walk-in = slotted patients
  of that date not yet finished + walk-ins created earlier and not yet finished. Slotted patients
  never count walk-ins as ahead of them.
- **Kelola Appointment page** (`staff/public/scripts/kelola-appointment.js`, calls `/list` with all
  filters optional): walk-ins are listed there with the "Walk-in" label, null-safe sort, statistics
  and archive. This is where staff cancel or mark no-show a walk-in (existing status buttons).
- **Closing guard on create:** pass the body date as `clinicDate` to the existing guard
  (`SundayClinicClosingService.resolveServiceDate` accepts it).
- **Android app:** its booking model already allows a null session/slot, so it does not crash; its
  label for a walk-in is not changed by this work (the app is not deployed from here).
- **Live schema facts** (2026-12-07): `patient_phone` is nullable; `chief_complaint` is NOT NULL.
  The archive table's columns are read from the live database before the migration is written.

The builder greps every other read of `sunday_appointments.session` / `slot_number` and applies
the same rule: label "Walk-in", no time, sorted last, never an error.

## Staff panel

Klinik Privat page (`staff/public/scripts/klinik-private.js`, markup in `index-adminlte.html`):

- A third card **Walk-in** under the two clinic cards, with a **+ Booking Walk-in** button
  (shown only with `online_queue.write`). It lists walk-ins from today onward: date, patient, age,
  category, complaint, status, **Periksa** (same handler and permission as the other cards).
- **+ Booking Walk-in** opens a modal: patient search (name / id / phone, reusing
  `GET /api/patients?view=basic&search=`), date (default today, min today), category, complaint,
  **Simpan**. On success the card reloads; errors show the server message.
- Null-safe sort and rendering everywhere on this page.
- New onclick handlers are exported on `window`.

## Patient portal

Wherever a booking's session/time is rendered, a walk-in shows **"Walk-in"** and no time, and has
no cancel button: home panel (`public/scripts/patient-menu-shell.js`), `riwayat-kunjungan.html`,
`antrian.html`, `sisiwanita/index.html`, and `newdesign/patient-portal.html` if it is still served.
Copy stays plain: "Booking walk-in · <tanggal>".

## Versions and deploy

- Bump the staff asset version (every `vNNN` reference) and the patient `CACHE_VERSION`.
- Order: stage the staff release → run the migration → ff-merge → `pm2 reload` → verify.
- The migration is safe before the code (old code never writes NULL session).

## Testing

- Unit tests: create endpoint (each refusal, success row shape), label helper, `/list` walk-in
  filter, one-upcoming rule, patient cancel refusal, queue order, reminder/bulk-cancel/payroll
  exclusions.
- Existing suites stay green against the baseline failing list.
- Live check after deploy: create a walk-in for Test Pasien today, see it in the Walk-in card and
  in the portal (API with a short token), press Periksa, confirm a DRD is created.

## Calls made by Claude (not decided by the user)

1. Walk-ins are created as confirmed and are listed **after** scheduled patients in the queue.
2. The patient cannot cancel a walk-in; staff can.
3. A walk-in does not block the patient from booking in the portal.
4. One booking per patient per date (walk-in refused if she already has one that day).
5. Today or future dates only; allowed on disabled dates; excluded from disable-date bulk cancel.
6. No notification to the patient on creation.
7. Walk-ins are excluded from WhatsApp reminders and payroll practice days, included in dashboard counts.
8. Permission `online_queue.write`; button on the Klinik Privat page in a third card.
9. A portal booking is refused on a date where the patient already has a walk-in.
10. Staff cancel / no-show a walk-in from Kelola Appointment; a walk-in can never be set back to
    pending or pending_confirmation.
11. A walk-in's queue position counts all unfinished scheduled patients of that date first.

## Left to the builder

Exact SQL of each reader change, modal markup/styling in the page's existing style, test layout,
the audit/activity call to reuse, version numbers.
