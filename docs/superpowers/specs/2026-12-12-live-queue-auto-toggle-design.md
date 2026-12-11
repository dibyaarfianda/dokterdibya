# Antrian Live Otomatis (12 December 2026)

## Intent
The patient-portal live queue (`clinic_queue_settings.is_queue_visible`) is switched by hand today. The user wants it to turn on by itself 1 hour before the Private Clinic starts and to turn off by itself once dr. Dibya saves the day's closing.

## Goals
- Auto ON: once per WIB day, when today has an active booking with a session, now >= (earliest booked session start − 60 min) and now < the latest booked session end, and today has no closing.
- Auto OFF: when `POST /api/sunday-clinic/closing` creates a closing whose `clinic_date` is today (WIB).
- Both broadcast `queue:settings_changed` so the staff button and the portal update live.

## Non-goals / anti-goals
- The manual toggle keeps working. If staff turn the queue off after the auto ON, the scheduler must NOT turn it on again the same day.
- A closing for a past date never touches the switch.
- No change to the portal UI, doctor arrived / break flags, or walk-in handling (walk-ins have no session, so they do not count as "clinic starts").

## Approaches
- **Chosen: cron + stored flag.** A per-minute job (Asia/Jakarta) in `appointmentScheduler.js` sets `is_queue_visible = 1` with a conditional UPDATE guarded by a new column `auto_opened_date DATE` (claim once per day; safe across restarts and multiple processes). Closing sets `is_queue_visible = 0`.
- Rejected: compute visibility at read time. It would override the manual button.

## Decisions
- "Clinic start" = earliest `startTime` among sessions that have bookings today with status `pending_confirmation|confirmed|completed` (session settings from `getSessionSettings` / cache, so inactive-but-booked sessions still resolve).
- Migration `20261212_queue_auto_open.sql` adds `auto_opened_date`; run before the ff-merge. Without the column the job logs a warning and does nothing.
- Builder's call: rule logic in a pure helper (`services/LiveQueueAutoToggle.js`) with unit tests.
