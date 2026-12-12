# Queue Estimated Call Time Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Each waiting row of the patient live queue shows "Perkiraan dipanggil HH.MM", recalculated from today's exam durations and gaps between patients.

**Architecture:** A new finish timestamp is stamped by the existing queue status update. A pure module turns the day's queue rows, session settings and "now" into estimates. The patient queue endpoint calls it on every request; the shared row renderer shows the estimate.

**Tech Stack:** Node/Express, MySQL (mysql2), Jest, plain browser JS.

**Spec:** `docs/superpowers/specs/2026-12-12-queue-estimated-call-time-design.md`

## Global Constraints

- Duration kept when 2 to 60 minutes; gap kept when 0 to 15 minutes; window = latest 5 of each.
- Fewer than 3 valid durations: cycle = slot duration of the row's session (walk-in: the highest-numbered session's; unknown: 15).
- Estimate never earlier than now, never earlier than the row's session start, moved to break end when inside the session break.
- Times are WIB (UTC+7), computed with explicit UTC+7 math, never `toISOString()` and never `toLocaleString` with time options. Format "HH.MM".
- Row label copy: `Perkiraan dipanggil 19.40`. Note copy: `Perkiraan mengikuti lama pemeriksaan hari ini dan dapat berubah.`
- No Co-Authored-By line in commits.
- Migration runs on the server before the code (the queue queries select the new column).

## Review Focus

1. Two rows are `diperiksa` at once (one never finished): the one with the latest `exam_started_at` drives the cursor; estimates still appear.
2. `diperiksa` row without `exam_started_at`: expected end = now.
3. Timestamps arrive as `Date` or as `'YYYY-MM-DD HH:MM:SS'` strings (WIB): both give the same result.
4. `exam_finished_at` before `exam_started_at`, or a 3 hour exam: sample dropped, no NaN, no negative cycle.
5. Row whose session has no settings row: cycle 15, no session-start floor, still gets an estimate.

Each is a test in Task 2.

---

### Task 1: Finish timestamp

**Files:**
- Create: `staff/backend/migrations/20261212_queue_exam_finished_at.sql`
- Modify: `staff/backend/services/sunday-clinic/queue.js` (`updateQueueStatus`)
- Test: `staff/backend/tests/unit/QueueExamFinishedAt.test.js`

**Interfaces:**
- Produces: column `sunday_clinic_records.exam_finished_at DATETIME NULL`.

- [ ] **Step 1: Migration** — `ALTER TABLE sunday_clinic_records ADD COLUMN IF NOT EXISTS exam_finished_at DATETIME NULL DEFAULT NULL AFTER exam_started_at;` (no `USE`, no runtime CREATE).
- [ ] **Step 2: Failing test** (mock `shared` as `WalkInQueue.test.js` does): `updateQueueStatus('DRD1', 'selesai_periksa')` and `'lunas'` each issue a query matching `/SET exam_finished_at = COALESCE\(exam_finished_at, NOW\(\)\)/` with `exam_started_at IS NOT NULL` and params `['DRD1']`; `'anamnesa'` and `'diperiksa'` do not.
- [ ] **Step 3: Run** `node node_modules/jest/bin/jest.js tests/unit/QueueExamFinishedAt.test.js --forceExit` from `staff/backend` → FAIL.
- [ ] **Step 4: Implement** the extra UPDATE next to the `exam_started_at` stamp.
- [ ] **Step 5: Run** → PASS. Commit.

### Task 2: Pure estimate module

**Files:**
- Create: `staff/backend/services/QueueCallEstimate.js`
- Test: `staff/backend/tests/unit/QueueCallEstimate.test.js`

**Interfaces:**
- Produces: `estimateCallTimes({ rows, sessionSettings, now }) -> { estimates: Map<id, string>, basis: { cycle_minutes: number|null, samples: number } }`.
  - `rows`: queue order, each `{ id, session, is_walk_in, queue_status, exam_started_at, exam_finished_at }`; `queue_status` already computed (`menunggu|anamnesa|diperiksa|selesai_periksa|lunas`).
  - `sessionSettings`: items `{ session, startTime 'HH:MM', slotDuration, breakStartTime, breakDurationMinutes }`.
  - `now`: `Date`. `basis.cycle_minutes` is null when the fallback (per-session slot duration) is in use; `samples` = valid durations in the window.

Algorithm (work in WIB minutes of the day; a string timestamp is read as WIB wall time):

```
durations = valid (finish - start) of rows, ordered by finish, last 5
gaps      = for each finished row: (earliest start of any row >= its finish) - finish; valid, last 5
avgDur/avgGap = means (avgGap 0 when none)
trend     = durations.length >= 3
cycle(row)= trend ? round(avgDur + avgGap) : slotDuration(row)
cursor    = now
exam      = diperiksa row with latest exam_started_at (or first diperiksa row)
if exam:  cursor = max(now, start(exam) + (trend ? avgDur : slotDuration(exam))) + (trend ? avgGap : 0)
for row in rows where status is menunggu|anamnesa:
    t = max(cursor, sessionStart(row) if known)
    if break known and breakStart <= t < breakEnd: t = breakEnd
    estimates[row.id] = format(ceil(t));  cursor = t + cycle(row)
```

- [ ] **Step 1: Failing tests** (now = 2026-12-12 19:00 WIB = `new Date('2026-12-12T12:00:00Z')`; session 1 start 18:00, slotDuration 10):
  - no samples, nobody examined, rows 1..3 waiting → `19.00`, `19.10`, `19.20`; basis `{ cycle_minutes: null, samples: 0 }`.
  - three finished exams of 12, 14, 16 min with gaps 2, 4 min, nobody examined → cycle 17; waiting rows `19.00`, `19.17`, `19.34`; basis `{ cycle_minutes: 17, samples: 3 }`.
  - same samples, one row `diperiksa` started 18:55 → first waiting row `19.12` (18:55 + 14 + 3); started 18:30 (overdue) → `19.03` (now + gap 3).
  - session start in the future (start 19:30) → first waiting row `19.30`.
  - break 19:05 for 20 min, fallback cycle 10 → `19.00`, `19.25`, `19.35`.
  - finished and `diperiksa` rows are absent from `estimates`.
  - walk-in row after session rows uses the highest session's slot duration.
  - six samples: only the latest five count.
  - the five Review Focus cases.
- [ ] **Step 2: Run** → FAIL (module missing).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS. Commit.

### Task 3: Endpoint wiring

**Files:**
- Modify: `staff/backend/services/sunday-clinic/queue.js` (`getQueueToday` query + enriched row, `getPatientQueue` both branches)
- Test: `staff/backend/tests/unit/QueueCallEstimateEndpoint.test.js`

**Interfaces:**
- Consumes: `estimateCallTimes` (Task 2).
- Produces: each public row gains `estimated_call_time` (string or null); response gains `estimate_basis`.

- [ ] **Step 1: Failing tests:** `getQueuePreview` with a fresh query (rows waiting, mocked settings) returns `estimated_call_time` on waiting rows, null on finished rows, and `estimate_basis`; with a fresh `queueTodayCache` payload (rows carrying `id`, `exam_started_at`, `exam_finished_at`) returns the same fields; the public rows contain no `exam_started_at` / `exam_finished_at` / `id`.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement:** add `COALESCE(scr1.exam_finished_at, scr2.exam_finished_at) as exam_finished_at` to both queries (and `exam_started_at` to the public one); keep `exam_finished_at` in the staff enriched row; in both `getPatientQueue` branches build estimate rows with `computeQueueStatus`, call `estimateCallTimes` with `new Date()`, add the two fields. Use `getSessionSettings()` in the cached branch too.
- [ ] **Step 4: Run** this test plus `WalkInQueue`, `PatientWalkInPortal`, `staffPanelStabilization` → PASS. Commit.

### Task 4: Display

**Files:**
- Modify: `public/scripts/patient-queue-view.js` (`renderQueueRow`), `public/antrian.html` (note under `#queue-container`), patient version strings (`20261212anamn5` → `20261212estimasi1` everywhere under `public/`, incl. `sw.js` `CACHE_VERSION`)
- Test: `staff/backend/tests/unit/PatientQueueEstimate.test.js`

- [ ] **Step 1: Failing tests:** a row with `estimated_call_time: '19.40'` renders `Perkiraan dipanggil 19.40` and not its `slot_time`; a row without it renders `slot_time`; a walk-in with an estimate renders the estimate, without it `Walk-in`; the value is HTML-escaped.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** with `PatientQueueCollapse`, `PatientHomeQueue`, `PatientWalkInPortal`, `StaffWalkInDisplays`, `WebHardeningPlan` → PASS.
- [ ] **Step 5:** Render check in the browser with a local static page and sample data. Commit.

### Task 5: Full suite and release

- [ ] Run the full unit suite on the base commit and on head; the failing lists must be equal.
- [ ] Add a CLAUDE.md section for this feature. Commit, push, merge to main.
- [ ] Server: run the migration, ff-merge via bundle, `pm2 reload` backend, then check the live payload with the test patient and `sw.js` version.
