# Live Queue: Estimated Call Time That Follows the Exam Trend

Date: 2026-12-12. Status: approved by the user in chat (approach and design).

## Intent

The patient live queue shows a fixed slot time per row (session start + slot
number x slot duration). It never changes when examinations run long or short,
so patients cannot tell when they will really be called. The row must instead
show an estimated call time that is recalculated from how long examinations
actually take that day.

## Goals

- Same queue look. Only the time line of a row changes.
- The estimate follows the day's trend: exam duration (start to finish) plus
  the gap between patients (user decision: "Ya, hitung jeda").
- Recalculated on every queue status change and on every 30 second refresh.
- Shown wherever the shared patient queue view is used: `antrian.html`, the
  queue panel on Beranda, and the staff patient-view preview.

## Non-goals

- No change to the "Antrian Anda Sudah Dekat" reminder (still counts patients
  ahead).
- No change to booking slot times, the booking page, or notifications.
- No new staff button. Timestamps come from the existing status changes.
- Android native app not updated.

## Anti-goals

- An estimate earlier than the current time.
- An estimate shown as a promise. The label always says "Perkiraan".
- Exposing other patients' exam times. Only the estimate per row is sent.

## Current state

- `sunday_clinic_records.exam_started_at` is stamped when status becomes
  `diperiksa` (`updateQueueStatus` in `services/sunday-clinic/queue.js`).
- No finish time exists. `selesai_periksa` is set when the resume medis is
  generated; `lunas` on payment.
- Patient payload: `getPatientQueue` (fresh query and cached projection of
  `queueTodayCache`). Rows render in `public/scripts/patient-queue-view.js`.

## Approaches

1. Exam duration only (start to finish). Simple, but ignores the time between
   patients, so estimates run early.
2. Start-to-start interval between consecutive patients. Includes the gap, but
   also includes idle time when the next patient is late or the doctor rests.
3. **Chosen:** average exam duration + average gap, each measured and filtered
   on its own. The gap is included as the user decided, and long idle periods
   are dropped by the gap filter instead of inflating the estimate.

## Design

**Data.** Migration adds `sunday_clinic_records.exam_finished_at DATETIME NULL`.
`updateQueueStatus` stamps `exam_finished_at = COALESCE(exam_finished_at, NOW())`
when the new status is `selesai_periksa`, only for rows that have
`exam_started_at` (not at `lunas`: that would count the cashier wait as exam
time; found in review). Run the migration before the code.

**Samples (today only, Private Clinic queue rows).**
- Duration = `exam_finished_at - exam_started_at`; kept when 2 to 60 minutes.
- Gap = from a patient's `exam_finished_at` to the next `exam_started_at` after
  it; kept when 0 to 15 minutes (longer = idle or break, ignored).
- Trend = the latest 5 valid durations and the latest 5 valid gaps (my call:
  a short moving window, so the estimate follows the recent pace).

**Cycle per patient.**
- No valid duration yet (user decision 12 Dec 2026, replaces the slot duration
  fallback): the first patient is assumed to take 7 minutes, so the second
  patient's estimate uses 7 minutes.
- 1 or more valid durations: real durations only (the third patient already
  follows the real data).
- cycle = average duration + average gap (gap = 0 when no valid gap yet).
  Rounded to whole minutes. The same cycle applies to every row, walk-ins too.

**Estimate, walked in queue order** (scheduled patients by session and slot,
then walk-ins by id; the same order the queue already uses).
- Cursor starts at the current time.
- Patient being examined (`diperiksa`): expected end = max(now,
  `exam_started_at` + average duration). Cursor = expected end + average gap.
  No estimate on this row.
- Each row with status `menunggu` or `anamnesa`: estimate = max(cursor, start
  time of its session); if the estimate falls inside that session's break
  window it moves to the break end. Then cursor = estimate + cycle.
- Finished rows (`selesai_periksa`, `lunas`): no estimate.
- Patients marked "Belum Datang" are counted in order (same known limit as the
  reminder).

**Payload.** Each public queue row gains `estimated_call_time` ("HH.MM" in WIB,
or null). `slot_time` stays. The response gains `estimate_basis`:
`{ cycle_minutes, samples }`. The estimate is computed on every request from
the row data, never stored in the 30 s cache as a finished string (the cache
keeps the raw timestamps; the estimate depends on "now").

**Display.** In `patient-queue-view.js`, a row that has `estimated_call_time`
shows `Perkiraan dipanggil 19.40` on its time line (the narrow Beranda panel,
which has its own renderer in `patient-menu-shell.js`, shows `± 19.40`); other rows keep the slot
time (or "Walk-in"). One small note under the list on `antrian.html`:
"Perkiraan mengikuti lama pemeriksaan hari ini dan dapat berubah."

**Pure module.** The calculation lives in a new pure module
`staff/backend/services/QueueCallEstimate.js` (rows + settings + now in,
estimates out) with unit tests; `queue.js` only loads data and calls it.

## Known limits

- Accuracy depends on staff pressing "Periksa Pasien" and on when the resume
  is generated. How consistently this happens in production is not verified.
- Absent patients still take a place in the order.

## Left to the builder

- Exact SQL for the extra columns in the queue queries and the cache payload.
- Version bumps: patient `CACHE_VERSION` and the `?v=` of
  `patient-queue-view.js`; staff version only if a staff asset changes.
