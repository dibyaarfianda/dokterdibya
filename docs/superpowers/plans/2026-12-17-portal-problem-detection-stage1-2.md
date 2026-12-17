# Patient Portal Problem Detection (Stages 1 and 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The server records every refused, unmatched or failing patient request and alerts by Telegram, and a unit test stops a portal page from calling an address patients are not allowed to use.

**Architecture:** A small in-memory recorder (`PortalHealth`) is called from the patient access blocker in `server.js` and flushed to one MySQL table once a minute. A separate alert service reads that table after each flush, claims each alert with a conditional UPDATE (safe with several backend processes) and sends Telegram messages. A static unit test scans `public/` for `/api/…` strings and checks them against `security/patientRouteAccess.js`.

**Tech Stack:** Node/Express, mysql2 pool (`staff/backend/db.js`, `db.query`), `node-cron` (pattern of `services/StockOpnameScheduler.js`), jest 30, global `fetch` for Telegram.

**Spec:** `docs/superpowers/specs/2026-12-17-portal-problem-detection-design.md` (stages 1 and 2 only).

## Global Constraints

- No patient data (id, email, name, token, query string) in the table, in Telegram messages or in logs written by this code.
- The recorder never throws into a request and never awaits inside a request.
- Nothing is written to the database per request; one batch write every 60 seconds.
- No timer or cron starts under `NODE_ENV=test`.
- Recording is always on. Alerts and summaries need `PORTAL_HEALTH_ALERTS=true` AND `PORTAL_ALERT_TELEGRAM_BOT_TOKEN` AND `PORTAL_ALERT_TELEGRAM_CHAT_ID`.
- At most 10 alert messages a day; summaries are not counted.
- Telegram text is Indonesian and plain.
- Days are WIB calendar days built from local date parts (never `toISOString()`).
- Commit messages carry no `Co-Authored-By` line (project rule). Commit and push after each task.
- Backend and tests only: no staff or patient asset version bump.

## Review Focus

1. Database down or table missing → patient requests answer exactly as before; one warning per process, counts dropped. (Task 1 test)
2. Someone sends thousands of made-up paths with a patient token → at most 300 keys per day per process, the rest under `/other`. (Task 1 test)
3. A path segment holds personal data (email, long share token, DRD number) → replaced by `:id` in the key. (Task 1 test)
4. Two backend processes flush at the same second → one Telegram alert, not two. (Task 2 test + Task 4 scratch-DB check)
5. Telegram is down or the token is wrong → no crash, no retry loop, the key still appears in the next summary. (Task 2 test)

---

### Task 1: Recorder `PortalHealth`

**Files:**
- Create: `staff/backend/services/PortalHealth.js`
- Test: `staff/backend/tests/unit/PortalHealth.test.js`

**Interfaces (produces):**
- `KINDS = { REFUSED: 'refused', REFUSED_OTHER: 'refused_other', NOT_FOUND: 'not_found', SERVER_ERROR: 'server_error', OK: 'ok' }`
- `routeKey(url: string): string` — path without query; a segment becomes `:id` when it is all digits, matches `/^DRD\d+$/i`, starts with `PRM-` or `DPK-`, is 16 or more characters, or contains `@` or `%`; result cut to 190 characters.
- `wibDay(date = new Date()): string` — `YYYY-MM-DD` from local date parts.
- `isFromPortal(req): boolean` — hostname of `Origin`, else of `Referer`, is one of `PORTAL_HOSTS = ['sisiwanita.id', 'www.sisiwanita.id', 'dokterdibya.com', 'www.dokterdibya.com', 'localhost']`.
- `refererPath(req): string | null` — pathname of `Referer` only, at most 300 characters.
- `record(kind, method, url, sample = null): void` — counts in memory under `day|kind|METHOD|routeKey(url)`; keeps first and last time and the first non-null sample; after 300 distinct keys in a day the key is `/other`.
- `flush(db = require('../db')): Promise<number>` — takes the current counters (swaps the map first, so records during the write are not lost), writes them with one statement, returns the number of rows sent; on error logs one `logger.warn('Portal health not recorded', { code })` per process and returns 0.
- `start(): void` / `stop(): void` — 60 000 ms interval calling `flush()` then `onFlush` listeners; `start()` does nothing when `NODE_ENV === 'test'`; the timer is `unref()`ed.
- `onFlush(fn: () => Promise<void>): void` — called after each successful flush (used by Task 2).
- `_reset(): void` for tests.

Flush statement (exact):

```sql
INSERT INTO portal_health_daily (day, kind, method, route_key, count, first_seen_at, last_seen_at, sample)
VALUES ?
ON DUPLICATE KEY UPDATE count = count + VALUES(count), last_seen_at = VALUES(last_seen_at),
                        sample = COALESCE(sample, VALUES(sample))
```

- [ ] **Step 1: Write the failing tests** in `PortalHealth.test.js` (fake `db = { query: jest.fn() }`):

```js
test('routeKey hides changing and personal parts', () => {
  expect(routeKey('/api/patient/visits/DRD1700/bill?_t=1')).toBe('/api/patient/visits/:id/bill');
  expect(routeKey('/api/patient-documents/42/view')).toBe('/api/patient-documents/:id/view');
  expect(routeKey('/api/patient/premium/orders/PRM-1111-2222')).toBe('/api/patient/premium/orders/:id');
  expect(routeKey('/api/x/siti%40mail.com/y')).toBe('/api/x/:id/y');
  expect(routeKey('/api/patient-documents/share/abcdefghijklmnop')).toBe('/api/patient-documents/share/:id');
});
test('record adds up and flush writes one batch', async () => {
  record(KINDS.REFUSED, 'get', '/api/a/1', '/patient-menu.html');
  record(KINDS.REFUSED, 'GET', '/api/a/2');
  expect(await flush(db)).toBe(1);
  const rows = db.query.mock.calls[0][1][0];
  expect(rows[0].slice(1, 5)).toEqual(['refused', 'GET', '/api/a/:id', 2]);
  expect(rows[0][7]).toBe('/patient-menu.html');
  expect(await flush(db)).toBe(0);            // nothing left, no query
  expect(db.query).toHaveBeenCalledTimes(1);
});
test('more than 300 keys a day go to /other', () => { /* 305 distinct paths → 301 keys, one is '/other' with count 5 */ });
test('a failing database never throws and warns once', async () => { /* db.query rejects twice → flush resolves 0 twice, logger.warn called once */ });
test('record never throws on bad input', () => { expect(() => record('ok', undefined, undefined)).not.toThrow(); });
test('isFromPortal reads Origin, then Referer', () => { /* sisiwanita.id true, evil.example false, none false, capacitor://localhost true */ });
test('refererPath drops host and query', () => { /* https://sisiwanita.id/patient-menu.html?x=1 → /patient-menu.html */ });
test('start does nothing under NODE_ENV=test', () => { start(); expect(jest.getTimerCount()).toBe(0); });
```

- [ ] **Step 2:** Run `npx jest tests/unit/PortalHealth.test.js --coverage=false` → FAIL (module not found).
- [ ] **Step 3:** Implement the module with the interfaces above.
- [ ] **Step 4:** Run the same command → PASS.
- [ ] **Step 5:** Commit `feat(portal-health): in-memory recorder for patient request outcomes`.

### Task 2: Table, alerts, summary, scheduler

**Files:**
- Create: `staff/backend/migrations/20261218_portal_health.sql`
- Create: `staff/backend/services/PortalHealthAlerts.js`
- Create: `staff/backend/services/PortalHealthScheduler.js`
- Test: `staff/backend/tests/unit/PortalHealthAlerts.test.js`

**Migration** (safe to run twice, `CREATE TABLE IF NOT EXISTS`): table `portal_health_daily` with `id BIGINT AUTO_INCREMENT PK`, `day DATE NOT NULL`, `kind VARCHAR(20) NOT NULL`, `method VARCHAR(8) NOT NULL`, `route_key VARCHAR(190) NOT NULL`, `count INT UNSIGNED NOT NULL DEFAULT 0`, `first_seen_at DATETIME NOT NULL`, `last_seen_at DATETIME NOT NULL`, `sample VARCHAR(300) NULL`, `alerted_at DATETIME NULL`, `UNIQUE KEY uq_portal_health (day, kind, method, route_key)`, `KEY idx_portal_health_key (kind, method, route_key)`. Two bookkeeping kinds use the same table with `method '-'`, `route_key '-'`: `alert_count` (alerts sent that day) and `summary_sent` (the summary of that day was sent).

**Interfaces (consumes):** `PortalHealth.onFlush`, `wibDay`, `KINDS`.

**Interfaces (produces), `PortalHealthAlerts.js`:**
- `DAILY_ALERT_LIMIT = 10`, `THRESHOLD = 3`, `RETENTION_DAYS = 90`.
- `alertsEnabled(env = process.env): boolean`.
- `sendTelegram(text, { fetchImpl = fetch, env = process.env } = {}): Promise<boolean>` — POST `https://api.telegram.org/bot<token>/sendMessage` with `{ chat_id, text }`, 15 s timeout; returns false on any failure after `logger.warn('Portal health Telegram failed', { status })` (never logs the token or the URL).
- `alertText(row): string` — exact texts:
  - refused: `Portal pasien: server menolak ${method} ${route_key}${sample ? ` (dari ${sample})` : ''}, ${count} kali sejak ${HH.MM}. Kemungkinan alamat belum didaftarkan untuk pasien.`
  - not_found: `Portal pasien: alamat ${method} ${route_key} tidak ada di server, ${count} kali sejak ${HH.MM}.`
  - server_error: `Portal pasien: server gagal menjawab ${method} ${route_key}, ${count} kali sejak ${HH.MM}.`
- `processAlerts({ db, now = new Date(), send = sendTelegram } = {}): Promise<number>` — returns the number of messages sent; does nothing (returns 0) when `alertsEnabled()` is false.
- `sendDailySummary({ db, now, send }): Promise<boolean>` — yesterday's `refused`, `refused_other`, `not_found`, `server_error` rows, most frequent first, at most 30 lines, header `Ringkasan portal pasien <D MMM YYYY>`; not sent when there are no rows; claimed first by `INSERT IGNORE` of the `summary_sent` row for that day (`affectedRows === 1` sends).
- `purgeOld({ db, now }): Promise<number>` — deletes rows with `day < now − 90 days`.

`processAlerts` algorithm (the tests and the scratch-DB check pin it):

1. Select candidates of today with `alerted_at IS NULL`: kind `refused` with no row of the same `kind, method, route_key` on an earlier day; kinds `server_error` and `not_found` with `count >= 3`.
2. For each: `UPDATE portal_health_daily SET alerted_at = NOW() WHERE id = ? AND alerted_at IS NULL`; continue only when `affectedRows === 1`.
3. Raise the day's counter: `INSERT INTO portal_health_daily (day, kind, method, route_key, count, first_seen_at, last_seen_at) VALUES (?, 'alert_count', '-', '-', 1, NOW(), NOW()) ON DUPLICATE KEY UPDATE count = count + 1`, then read it. 1 to 10 → send `alertText(row)`. Exactly 11 → send `Portal pasien: ada peringatan lain hari ini. Sisanya ada di ringkasan besok pagi.` Above 11 → send nothing.
4. A failed send is not retried and the claim stays.

**`PortalHealthScheduler.js`:** `SUMMARY_CRON = '0 7 * * *'`, `PURGE_CRON = '40 3 * * *'`, `TIMEZONE = 'Asia/Jakarta'`, `initScheduler()` (returns at once under `NODE_ENV=test`): `PortalHealth.start()`, `PortalHealth.onFlush(() => processAlerts())`, the two crons. Every job body is wrapped so an error is logged, never thrown.

- [ ] **Step 1: Write the failing tests** (fake `db.query` that answers by SQL fragment; fake `send`):

```js
test('disabled → no query, nothing sent', …);                       // env without PORTAL_HEALTH_ALERTS
test('first-ever refused key alerts once', …);                      // claim affectedRows 1 → send called with text containing 'server menolak GET /api/x (dari /patient-menu.html), 1 kali sejak 10.02'
test('lost claim sends nothing', …);                                // UPDATE affectedRows 0 → send not called
test('11th alert sends the "sisanya" line, 12th sends nothing', …); // counter read 11, then 12
test('failed send does not throw and is not retried', …);           // send resolves false → processAlerts resolves, one send call
test('candidate SQL asks for count >= 3 and excludes keys seen on an earlier day', …); // expect the SELECT text toMatch(/count >= 3/) and toMatch(/NOT EXISTS/)
test('summary: nothing yesterday → not sent; rows → one message with header and counts; second caller loses the claim', …);
test('sendTelegram never logs the token', …);                       // fetchImpl rejects → logger.warn args do not contain the token
test('alert texts hold no query string and no digits run from a patient id', …); // alertText with the Task 1 keys
```

- [ ] **Step 2:** Run `npx jest tests/unit/PortalHealthAlerts.test.js --coverage=false` → FAIL.
- [ ] **Step 3:** Write the migration and the two modules.
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat(portal-health): daily table, Telegram alerts, summary and purge`.

### Task 3: Hook into the server, CLI

**Files:**
- Modify: `staff/backend/server.js` (patient access blocker, about lines 402–470; the line before `app.use(notFoundHandler)`, about line 917; scheduler block, about line 942)
- Create: `staff/backend/scripts/portal-health.js`
- Test: `staff/backend/tests/unit/PortalHealthServerHook.test.js`

Changes in `server.js` (all recorder calls are plain synchronous calls, no `await`):

1. In the blocker, right after the token is known to be a patient token: set `req.isPatientRequest = true` and add `res.on('finish', …)` that records `SERVER_ERROR` when `res.statusCode >= 500 && res.statusCode !== 503`, `OK` when `res.statusCode < 400`, nothing otherwise.
2. At the "route not allowed" refusal (the block that logs `Patient attempted staff route access`): `portalHealth.record(isFromPortal(req) ? KINDS.REFUSED : KINDS.REFUSED_OTHER, req.method, fullPath, refererPath(req))`. The blocked-IP, blocked-account and suspended-account answers get no call.
3. Immediately before `app.use(notFoundHandler)`: a middleware that records `NOT_FOUND` when `req.isPatientRequest`, then `next()`.
4. After the `StockOpnameScheduler` line: `require('./services/PortalHealthScheduler').initScheduler();`

**CLI `scripts/portal-health.js`** (loads `.env` like the other scripts, closes the pool at the end):
- `show [--days N]` (default 2): prints `day kind method route_key count first last sample`, bookkeeping kinds left out, `ok` rows left out unless `--ok`.
- `telegram-test`: sends `Tes peringatan portal pasien.` and prints `terkirim` or `gagal` (never the token or chat id).

- [ ] **Step 1: Write the failing test** `PortalHealthServerHook.test.js` — a source test in the style of `PatientHomePhotoProfile.test.js` (server.js cannot be started in a unit test):

```js
const blocker = server.slice(server.indexOf('PATIENT ACCESS BLOCKER'), server.indexOf('// ==', server.indexOf('PATIENT ACCESS BLOCKER') + 30));
expect(blocker).toMatch(/req\.isPatientRequest = true/);
expect(blocker).toMatch(/res\.statusCode !== 503/);
expect((blocker.match(/portalHealth\.record\(/g) || []).length).toBe(3);        // refused, server_error, ok
const refusal = blocker.slice(blocker.indexOf('Patient attempted staff route access'));
expect(refusal).toMatch(/KINDS\.REFUSED_OTHER/);
expect(blocker.slice(0, blocker.indexOf('Check if route is whitelisted'))).not.toMatch(/KINDS\.REFUSED/); // blocklist and suspension are not recorded as refused
expect(server.indexOf('KINDS.NOT_FOUND')).toBeLessThan(server.indexOf('app.use(notFoundHandler)'));
expect(server).not.toMatch(/await portalHealth\.record/);
expect(server).toContain("require('./services/PortalHealthScheduler').initScheduler()");
```

- [ ] **Step 2:** Run it → FAIL.
- [ ] **Step 3:** Make the four edits and write the CLI.
- [ ] **Step 4:** Run it → PASS; `node -e "require('./services/PortalHealth'); require('./services/PortalHealthAlerts'); require('./services/PortalHealthScheduler')"` exits 0; `node --check server.js` exits 0.
- [ ] **Step 5:** Commit `feat(portal-health): record refused, unmatched and failing patient requests`.

### Task 4: Scratch-database check

**Files:**
- Create: `staff/backend/scripts/verify-portal-health-isolated.js` (pattern and safety rules of `scripts/verify-stock-opname-isolated.js`: unique `portal_health_qa_<timestamp>` database on the VPS socket, runs the migration twice, drops the database also on failure, never touches `dibyaklinik`).

Checks (each prints `ok`/`FAIL`, exit code 1 on any failure):
1. Migration runs twice without error.
2. Two `record` calls of one key + `flush` → one row, count 2; a second flush of the same key the same day → count 3, `first_seen_at` unchanged.
3. `processAlerts` with alerts enabled and a fake `send`: first-ever `refused` row → one message, `alerted_at` set; second run → none.
4. A `refused` key that also has a row dated yesterday → no message.
5. `server_error` with count 2 → none; raised to 3 → one.
6. `refused_other` → never a message.
7. Two `processAlerts` calls started together (`Promise.all`) on one fresh candidate → exactly one message.
8. Twelve fresh candidates → 10 alert texts + one "sisanya" line, `alert_count` row = 12.
9. `sendDailySummary` twice for the same day → one message.
10. `purgeOld` removes a row dated 91 days ago and keeps one dated 89 days ago.

- [ ] **Step 1:** Write the script.
- [ ] **Step 2:** Copy the branch to the VPS scratch folder and run it as root → all `ok`. (Runs at deploy time, before the real migration.)
- [ ] **Step 3:** Commit `test(portal-health): scratch-database check`.

### Task 5: Test that every portal address is allowed

**Files:**
- Create: `staff/backend/tests/unit/PortalApiAddresses.test.js`
- Create: `staff/backend/tests/fixtures/portal-api-exceptions.js`

**Rules of the test:**
- Scan every `.js` and `.html` under `public/`, skipping folders named `node_modules`, `vendor`, `lib`.
- Collect matches of `/\/api\/[A-Za-z0-9_\-\/.${}()\[\]'+ ]*/g`; replace each `${…}` with `x1`; cut at the first quote, backtick, `+` or space; strip trailing `) . , ]`; ignore results shorter than 6 characters.
- An address passes when, for any of GET/POST/PUT/DELETE/PATCH and any of the variants `u`, `u` without trailing slash, `u + 'x1'`, `u + '/x1'`, `isPatientAllowedRoute` or `isPatientAuthBootstrapRoute` returns true.
- Fixture: `module.exports = { '<address>': { reason: 'public' | 'prefix' | 'unused page' | 'known bug', note: '<one line>' } }`.
- Three tests: (a) every address that does not pass is in the fixture — failure message lists `address <= files`; (b) every fixture address still appears in `public/` and still does not pass; (c) every `reason` is one of the four.

**Sorting the 32 addresses found on 17 December 2026:** for each, read the calling code. `public` only when the call sends no `Authorization` header; `prefix` only when every full address built from it passes; `unused page` for `test-ai-demo.html`, `prototype-modern-ui.html` and pages no other page links to; everything else `known bug`. `tanya-dokter.html` → `/api/patient-questions/x1/reply` is `known bug` (no patient route exists). Do not change `patientRouteAccess.js` or any page in this task. List every `known bug` in the task report for the user.

- [ ] **Step 1:** Write the test with an empty fixture → run `npx jest tests/unit/PortalApiAddresses.test.js --coverage=false` → FAIL listing the addresses.
- [ ] **Step 2:** Fill the fixture by reading each caller.
- [ ] **Step 3:** Run → PASS. Then remove one rule from `patientRouteAccess.js` locally (for example the `popup-pending` rule), run → FAIL naming `patient-menu` code as the caller; restore the rule.
- [ ] **Step 4:** Commit `test(portal): every API address a portal page calls must be allowed for patients`.

### Task 6: Project notes, full suite, deploy

**Files:**
- Modify: `CLAUDE.md` — section 9 gets the rule "A patient feature that saves something is tested by saving, closing the page and opening it again as that patient in a fresh session"; new section 85 "Portal Problem Detection" (what is recorded, switches, CLI, table, the exception fixture, rollback note: older code ignores the table).

- [ ] **Step 1:** Edit `CLAUDE.md`.
- [ ] **Step 2:** Run the full unit suite on the base commit (`origin/main`) and on the branch head; the list of failing tests must be the same.
- [ ] **Step 3:** Merge to `main`; on the VPS: run Task 4's script, run the migration, ff-merge (bundle method), `pm2 reload ecosystem.config.js --only dibyaklinik-backend`.
- [ ] **Step 4:** Live check: with a short Test Pasien token, call a non-allowed address once with `Referer: https://sisiwanita.id/patient-menu.html`; after 70 seconds `node scripts/portal-health.js show` lists one `refused` row with sample `/patient-menu.html`; `/api/health` answers 200. Alerts stay off until the user has set the two Telegram values; then `node scripts/portal-health.js telegram-test`.
- [ ] **Step 5:** Commit and push the notes.
