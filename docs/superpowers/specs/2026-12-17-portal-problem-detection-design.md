# Patient portal problem detection — design

Date: 17 December 2026. Status: order of work chosen by the user in chat ("Ya, tulis rancangan" after the list
"ide 1 dan 2 dulu, laporan error dari HP pasien, ide 3, robot sekali sehari").

## Why

The Beranda photo disappeared after every reload from 5 June 2026 until 17 December 2026. Nobody knew for six months.
The same happened before: patient pop ups never showed (section 59 of CLAUDE.md), Riwayat Kunjungan was empty
(section 55), the saldo and package suggestion routes were refused (section 48), the pregnancy tracker was hidden for
196 of 197 pregnant patients (section 48), the Dokumen count never showed (section 60).

Almost all of these never worked since their release. They have three causes:

1. **Refused:** the page calls an address the patient route guard does not allow, so the server answers 403.
2. **Missing data:** the page reads a value the server does not send. No error anywhere.
3. **Page error:** a JavaScript error in the patient's browser.

Today nothing reports any of the three. The portal sends no errors to the server, no check runs against the live
portal, and the tests that list patient routes cover only some routers.

## Goals

- A refused address or a failing patient route is known within minutes, without anyone looking.
- A refused address cannot reach production in the first place.
- A page error on patients' phones is known the same day.
- A feature that silently shows nothing becomes visible at the latest in the weekly summary or the daily robot run.
- Almost no extra server load. No extra work per new feature for causes 1 and 3.

## Non-goals

- No staff panel page for this. Alerts go to Telegram; details come from a CLI.
- No performance numbers (load time and so on).
- No uptime monitoring of the server as such (stage 5 notices a dead server as a side effect).
- Bugs found by these tools are not fixed inside this work. Each is reported to the user and fixed separately.

## Anti-goals

- Alert flood. If the Telegram chat gets many messages a day it will be muted and the work is worthless.
- Patient data in an alert, in the health table or in logs written by this module.
- A recorder that can slow down or break a patient request.

## Approaches

- **Server reports its own refusals and failures + pre-release address test, then page errors, weekly pulse, small
  daily robot (chosen).** Causes 1 and 3 are caught by real patients' traffic at one central place each, with no extra
  load and nothing to maintain per feature. Cause 2 has no general detector, so it gets three partial ones: the weekly
  pulse, the daily robot and a release rule.
- Hourly robot with the test patient as the main detector. Rejected as the main tool: it only guards the flows
  someone wrote down, every new feature needs a new flow, and it writes test data every hour. Kept small (stage 5).
- An outside error service (Sentry or similar). Rejected: patient health data would leave the server, it costs money,
  and it sees none of cause 2 and little of cause 1.

## Design

Five stages. Each stage is deployed and useful on its own. Stages 1 and 2 are built first, together.

### Stage 1 — the server records refusals and failures of patient requests

**Recorder** `staff/backend/services/PortalHealth.js`:

- `record(kind, method, routeKey, sample)` adds to a counter in memory. Every 60 seconds the counters are written to
  the table in one batch (insert, on duplicate add the count and move `last_seen_at`). Nothing is written per request.
- It never throws into the caller. If the table is missing or the write fails, it logs one warning per process start
  and drops the counts.
- Route key = method + path without query string, with changing parts replaced by `:id`: any segment that contains a digit
  (ids, `DRD` numbers, order references, tokens), an `@` or a `%`, or is 40 or more characters long. At most 300 different
  keys per process per day; further ones are counted under `/other` (protects against made-up paths).
- Kinds: `refused` (guard answered 403 because the route is not allowed for patients), `not_found` (no route
  matched the address), `server_error` (500 and above, except 503), `ok` (2xx and 3xx, count only), and later `client_error` (stage 3) and `pulse`
  (stage 4).

**Table** `portal_health_daily` (migration `staff/backend/migrations/20261218_portal_health.sql`, run before the code):
`day` (WIB date), `kind`, `method`, `route_key` (190 characters), `count`, `first_seen_at`, `last_seen_at`, `sample`
(300 characters, nullable), `alerted_at` (nullable). Unique on `day, kind, method, route_key`. Rows older than 90 days
are deleted by a daily job.

**Where it hooks in:** the patient access blocker in `staff/backend/server.js` (the `app.use('/api', …)` block that
decodes the token). Only for requests with a patient token:

- at the "route not allowed" refusal: `record('refused', …)`, with the page the request came from (path of the
  `Referer`, no query) as `sample`;
- on `res.on('finish')`: 500 and above except 503 → `server_error`, 2xx/3xx → `ok`;
- in the final "no route matched" handler for `/api`: `not_found`.

A 404 that a route answers itself (bill not shown yet, unknown order, missing document) and a deliberate 503 (for
example the top-up fee lookup) are normal business and are not recorded.

The other 403 answers of that block (blocked IP, blocked or suspended account) and all other 4xx answers are normal
business and are not recorded. The existing log lines stay.

**Alerts** `staff/backend/services/PortalHealthAlerts.js`, run after each write to the table:

| Kind | Alert when |
|------|------------|
| `refused` | the key has no row on any earlier day (first time ever, within the 90 days kept) AND the request came from a portal page (Origin or Referer host is one of the portal hosts) |
| `server_error` | the key reaches 3 today |
| `not_found` | the key reaches 3 today |

- Once per key per day: the alert is sent only by the process whose `UPDATE … SET alerted_at = NOW() WHERE alerted_at
  IS NULL` changed one row (safe with more than one backend process).
- A refused key that was already seen on an earlier day does not alert again; it stays in the daily summary until it
  is fixed. Runtime code never reads the test exception list of stage 2.
- At most 10 alert messages a day (counted in the table, shared by all backend processes; the daily and weekly
  summaries are not counted); the 11th says "more in tomorrow's summary" and nothing further is sent that day.
- Daily summary at 07:00 WIB: yesterday's `refused`, `not_found`, `server_error` (and later `client_error`) keys with
  counts. Not sent when there is nothing.
- A refused request that did not come from a portal page (someone probing with a patient token) is counted and appears
  in the summary, but does not alert.
- Message text is Indonesian, plain, and holds only: kind, method, route key, count, first time, source page path.
  Example: `Portal pasien: server menolak GET /api/patient-notifications/popup-pending (dari /patient-menu.html), 3
  kali sejak 10.02. Kemungkinan alamat belum didaftarkan untuk pasien.`

**Channel:** Telegram `sendMessage` with two new env values, `PORTAL_ALERT_TELEGRAM_BOT_TOKEN` and
`PORTAL_ALERT_TELEGRAM_CHAT_ID`, set by the user on the VPS (never in chat, never logged). The clinic monitor bot is
not reused: its chat connection lives in that module's own store and is tied to its owner flow.

**Switches:** recording is always on. `PORTAL_HEALTH_ALERTS=true` plus both Telegram values turn alerts, the daily
summary and the weekly message of stage 4 on; otherwise the alert step does nothing (and `alerted_at` stays empty). Change = env + `pm2 reload … --update-env`.

**CLI** `staff/backend/scripts/portal-health.js`: `show [--days N]` (table as text), `telegram-test` (sends one test
message). Read-only apart from the test message.

**Release rule (cause 2):** CLAUDE.md section 9 gets one more rule: a patient feature that saves something is tested
by saving, closing the page, and opening it again as that patient in a fresh session, before it is called done.

### Stage 2 — test: every address a portal page calls is allowed for patients

`staff/backend/tests/unit/PortalApiAddresses.test.js`:

- Reads every `.js` and `.html` under `public/` (not vendor folders), collects every `/api/…` string, replaces
  `${…}` parts with a placeholder segment.
- An address passes when `isPatientAllowedRoute` or `isPatientAuthBootstrapRoute` accepts it for at least one method
  (the method cannot be read reliably from the source).
- Anything else must be in `staff/backend/tests/fixtures/portal-api-exceptions.js`, a list of `address → reason`.
  Allowed reasons: `public` (called without a login), `prefix` (a base the page extends with a path that is itself
  allowed), `unused page` (test and prototype pages), `known bug` (reported to the user, not yet fixed).
- The test fails for an address that is neither allowed nor listed, and for a listed address that no longer appears.

A trial run on 17 December 2026 found 137 addresses, 32 not allowed. Most are prefixes, public routes and old test
pages. At least one looks like a real bug: `tanya-dokter.html` posts a patient's reply to
`/api/patient-questions/:id/reply`, which the guard refuses and which has no patient route in
`routes/patient-questions.js` (only `/staff/:id/reply`). Sorting the 32 into the exception list is part of this stage;
every `known bug` is reported to the user.

Limit of this test: it only knows "allowed for some method". A page that uses POST where only GET is allowed still
passes. Stage 1 catches that case in production.

### Stage 3 — page errors from patients' browsers

- `public/scripts/portal-error-report.js`, a small plain script, first script on every `public/**/*.html` page that
  has scripts. One exception: on `antrian.html` it is the second script, because `queue-staff-preview.js` must stay
  first (CLAUDE.md section 72). Inside the staff preview frame (`?staff_preview=1`) it sends nothing. A unit test enforces this (same pattern as the zoom lock test in `WebHardeningPlan.test.js`).
- It listens for `error` and `unhandledrejection` and sends `{page, message, source, line}` with `sendBeacon` to
  `POST /api/patient/client-errors`. At most 5 reports per page load; the same message is sent once per page load.
- Ignored in the browser: `Script error.`, `ResizeObserver loop…`, sources that are browser extensions, Google
  Sign-In noise (the list `public/js/auth.js` already suppresses).
- The route needs no login (errors on the login page count too), accepts at most 4 KB, is limited to 30 reports per
  minute per IP, and always answers 204. It records `client_error` with route key = page path + first 120 characters
  of the message, sample = file name and line. Before storing: query strings are cut from any URL, and every run of 6
  or more digits is replaced by `#`.
- Alert when a key reaches 3 today; otherwise it appears in the daily summary.
- Patient asset version and `CACHE_VERSION` in `public/sw.js` are bumped.

### Stage 4 — weekly feature pulse

Monday 07:00 WIB, one Telegram message:

- **Addresses gone quiet:** route keys with 20 or more `ok` counts in the week before and none in the last week.
- **Pulses:** the list lives in `staff/backend/config/portal-feature-pulses.js` (key, Indonesian label, kind, rule).
  Two kinds:
  - *counter:* a route calls `PortalHealth.pulse('<feature>', 'shown' | 'empty')`, but only for a patient who should
    have had something to see. "Empty" always means "should have had data and got none", never "has nothing yet". A
    counter pulse is added only where the route already knows this without an extra query.
  - *query:* one read-only SQL statement run by the weekly job itself.
- The message lists each pulse and flags one whose shown count is 0 or under 10% of the total.

First pulses: pregnancy tracker (counter: the patient has an ongoing pregnancy; data returned vs "belum tersedia") and
pop ups (query: pop up notifications created in the week vs dismissed). Further pulses (Beranda photo, Riwayat
Kunjungan, Dokumen) are added only if the plan finds a way to know "should have had data" that does not depend on the
same query the page uses; otherwise those features are left to stage 5.

Limit: someone has to read the message, and a feature without a pulse is invisible here.

### Stage 5 — small daily robot

One run a day at about 03:00 WIB from GitHub Actions (outside the clinic server, so it uses none of its memory), with
a real browser, as "Test Pasien" (P2026669, login `/masuk-akun-uji.html`):

- only "save, close, open again" flows: Beranda photo, profile edit, pre-pregnancy weight, WhatsApp consent toggle;
  plus one read of Beranda, Riwayat Kunjungan and Dokumen;
- puts back what it changed and deletes the photo it uploaded;
- never pays, never books, never sends WhatsApp;
- failure → the same Telegram chat. The password and the Telegram values are GitHub secrets the user sets.

This stage gets its own short spec and plan when stages 1 to 3 are live. It is not started before the user asks.

## What is left to the builder

- Exact column types and index names; the ENUM vs VARCHAR choice for `kind`.
- How the 60-second flush is started and stopped (it must not keep jest open: no timer under `NODE_ENV=test` unless a
  test starts it).
- The list of portal hosts for the "came from a portal page" check (take it from the existing CORS or host config).
- Wording of the Telegram messages, within the rules above.
- Which existing rate limiter to reuse for the client error route.

## Order and deploy

1. Stages 1 and 2 in one branch: migration first, then code, backend reload. No staff or patient version bump
   (backend and tests only). Alerts stay off until the user has set the two Telegram values, then `telegram-test`.
2. Stage 3: patient assets bump.
3. Stage 4.
4. Stage 5 on request.

Rollback of any stage: older code ignores the table; nothing to clean.

## How we know it works

- Stage 1: on a scratch copy, a patient token calling a non-allowed route creates one `refused` row and one alert;
  the second call the same day adds to the count and sends nothing; a blocked-account 403 creates nothing. Live: call
  a non-allowed address once with the Test Pasien token from a portal page and see the Telegram message.
- Stage 2: removing a rule from `patientRouteAccess.js` makes the test fail and name the page that calls it.
- Stage 3: a deliberate error on a local page produces one row; five identical errors produce one report.
- Replay of history: the pop up, Riwayat Kunjungan and saldo incidents would each have produced a `refused` alert on
  the first patient who opened the page.
