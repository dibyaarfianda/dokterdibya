# Antrian Live Otomatis Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the patient live queue on 1 hour before the first booked Private Clinic session and off when today's closing is saved.

**Architecture:** One service `staff/backend/services/LiveQueueAutoToggle.js` (pure window rules + two DB actions). A per-minute cron in `appointmentScheduler.js` calls `runAutoOpen()`; `postClosing` calls `closeForClosing(clinicDate)`. A new column `clinic_queue_settings.auto_opened_date` makes the auto ON happen once per WIB day.

**Tech Stack:** Node/Express, mysql2 (`db.query`), node-cron, jest.

**Spec:** `docs/superpowers/specs/2026-12-12-live-queue-auto-toggle-design.md`

## Global Constraints
- Lead time 60 minutes. Day and clock are WIB (`getGmt7DayWindow` from `services/sunday-clinic/shared.js`; cron timezone `Asia/Jakarta`).
- Booked = `sunday_appointments.appointment_date = today AND session IS NOT NULL AND status IN ('pending_confirmation','confirmed','completed')`.
- Broadcast `{ type: 'queue:settings_changed', is_queue_visible, doctor_arrived, is_on_break }` via `realtimeSync.broadcast` (same shape as `putQueueSettings`).
- Never re-open on a day whose `auto_opened_date` = today; never touch the switch for a closing of another date.

## Review Focus
- Staff turn the queue off after auto ON → stays off (claim by `auto_opened_date`). Test in Task 1.
- Booked session whose setting is inactive → still resolves its start/end (use cached settings incl. inactive). Test in Task 1.
- Time after the last session end with no closing → no auto ON. Test in Task 1.
- Today already closed before the window → no auto ON. Test in Task 1.
- Column missing (migration not run) → job logs a warning, no throw. Test in Task 1.

---

### Task 1: LiveQueueAutoToggle service + migration

**Files:**
- Create: `staff/backend/migrations/20261212_queue_auto_open.sql` (`ALTER TABLE clinic_queue_settings ADD COLUMN IF NOT EXISTS auto_opened_date DATE NULL DEFAULT NULL AFTER is_on_break;`)
- Create: `staff/backend/services/LiveQueueAutoToggle.js`
- Test: `staff/backend/tests/unit/LiveQueueAutoToggle.test.js` (mock `../../db`, `../../realtime-sync`, `../../services/booking-session-settings`)

**Interfaces (Produces):**
- `computeOpenWindow(settings, bookedSessions, leadMinutes = 60) -> { openMinute:number, closeMinute:number } | null` (minutes since 00:00 WIB; null when no booked session resolves).
- `wibMinuteOfDay(now: Date) -> number`
- `async runAutoOpen({ now = new Date() } = {}) -> { opened:boolean, reason:string }` reasons: `'no_bookings' | 'outside_window' | 'closed' | 'already_opened' | 'opened' | 'schema_missing'`.
- `async closeForClosing(clinicDate:string, { now = new Date() } = {}) -> boolean` (true when it turned the switch off for today).

- [ ] Step 1: tests — `computeOpenWindow` with sessions 09:00–11:30 and 12:00–14:30 both booked → `{openMinute: 480, closeMinute: 870}`; only an inactive-but-cached session booked still resolves; none booked → null. `runAutoOpen` at 07:59 → `outside_window`; 08:00 → UPDATE `SET is_queue_visible = 1, auto_opened_date = ? WHERE id = 1 AND (auto_opened_date IS NULL OR auto_opened_date <> ?)` with today twice, broadcast called once; affectedRows 0 → `already_opened`, no broadcast; closing row exists → `closed`, no UPDATE; 14:30 → `outside_window`; UPDATE throws `{code:'ER_BAD_FIELD_ERROR'}` → `schema_missing`, no throw. `closeForClosing(today)` → UPDATE `is_queue_visible = 0`, broadcast, true; `closeForClosing('2026-12-06')` → no query, false.
- [ ] Step 2: run `npx jest tests/unit/LiveQueueAutoToggle.test.js` (from `staff/backend`) → FAIL (module missing).
- [ ] Step 3: implement. Settings: `await getSessionSettings()` then `getCachedSessionSettings() || result` for lookup. Closed check: `SELECT id FROM sunday_clinic_closings WHERE clinic_date = ? LIMIT 1`. Flags for broadcast read back with `SELECT is_queue_visible, doctor_arrived, is_on_break FROM clinic_queue_settings WHERE id = 1`.
- [ ] Step 4: rerun → PASS.

### Task 2: Wire cron + closing

**Files:**
- Modify: `staff/backend/services/appointmentScheduler.js` — `startLiveQueueAutoOpenJob()`: `cron.schedule('* * * * *', …, { timezone: 'Asia/Jakarta' })` with a running guard, logs only when `opened` or `schema_missing`; called from `initSchedulers()`.
- Modify: `staff/backend/services/sunday-clinic/closing.js` — in `postClosing`, after the `data.created` broadcast, `await LiveQueueAutoToggle.closeForClosing(data.clinic_date)` inside try/catch (a failure only logs; closing still succeeds).
- Test: extend `LiveQueueAutoToggle.test.js` or add `tests/unit/ClosingClosesLiveQueue.test.js`: `postClosing` with `created:true` calls `closeForClosing('<date>')`; with `created:false` does not; a throw from it still returns 201.

- [ ] Step 1: failing test. Step 2: run → FAIL. Step 3: implement. Step 4: run → PASS.
- [ ] Step 5: full unit suite on base and head; compare failing lists (only pre-existing failures allowed).
- [ ] Step 6: commit (no Co-Authored-By line, per CLAUDE.md), push, merge to main, deploy: migration first, then ff-merge, then `pm2 reload` backend. Verify column with `DESCRIBE clinic_queue_settings` and the scheduler start line in pm2 logs.
