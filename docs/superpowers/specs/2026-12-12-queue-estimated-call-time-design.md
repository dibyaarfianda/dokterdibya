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

**Cycle per patient (user decision 12 Dec 2026, after the duration study;
replaces "latest 5 durations + gaps up to 15 minutes" and the 7-minute first
patient).**
- Sample = minutes from one `exam_started_at` to the next of today (start to
  start, so every gap is inside it); each sample counts as 45 minutes at most.
  Starts after "now" and unreadable times are ignored.
- cycle = (10 x 14 + sum of today's samples) / (10 + number of samples),
  rounded to whole minutes, at least 1. Base 14 minutes, weight 10 patients.
- The same cycle applies to every row, walk-ins too.
- `exam_finished_at` is still stamped but the estimate no longer reads it.

**Fetal anomaly scan: 5 minutes more (user decision 13 Dec 2026).**
- A patient who will probably get the scan takes cycle + 5 minutes: the rows
  behind her move 5 minutes later (also when she is the one being examined).
- Probable = her ongoing `pregnancies` row is 18 to 23 weeks today (dating
  HPHT = HPL - 280 days when an HPL exists, else HPHT), OR her booking
  complaint matches skrining / screening / kelainan / anomali and does not
  mention pap smear / IVA.
- Data: scan visits take 16.2 min against about 9.5 (87 scans); 61% of visits
  at 18 to 23 weeks got the scan (0% before 18, 1% after 26); 80% of the 82
  visits whose complaint asked for it got it.
- Rows carry `pregnancy_hpht` (a subquery in both queue queries) and
  `chief_complaint`; neither reaches the public payload.

**Why (933 visits, 38 practice days, 16 May to 12 Dec 2026).**
- Exam duration: mean 10.4 min, median 8.8. Start to start: mean 16, median 13.
  14% of gaps are longer than 15 minutes, which the old rule dropped.
- Day means differ by only 1.6 min (ICC 0.05) and consecutive exams are not
  correlated (-0.02): today's latest exams carry almost no trend.
- Replay, 5 patients ahead: old rule called 14 min later than shown on average
  (mean miss 31 min); this rule 8 min later (mean miss 24 min); 31% are called
  more than 10 minutes before the shown time (old rule 26%).
- Base 14 instead of the historical 16: an unbiased estimate has 4 in 10
  patients called before the shown time, which is worse than waiting.

**Estimate, walked in queue order** (scheduled patients by session and slot,
then walk-ins by id; the same order the queue already uses).
- Cursor starts at the current time.
- Patient being examined (`diperiksa`): cursor = max(now, `exam_started_at`
  + cycle). No estimate on this row.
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
