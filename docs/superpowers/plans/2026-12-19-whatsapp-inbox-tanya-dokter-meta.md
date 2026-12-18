# WhatsApp Inbox and Tanya Dokter over Meta - Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff can read patient messages sent to the clinic WhatsApp number, and dr. Dibya gets Tanya Dokter questions on WhatsApp and answers by replying to them.

**Architecture:** The existing Meta webhook (`WhatsAppWebhookService`) gains two branches: patient messages are stored with text and type; messages from the doctor's phone are routed to a new Tanya Dokter answer service. Forwarding to the doctor uses the existing `WhatsAppTemplateSender`. Two small staff modules are injected by JS (no `index-adminlte.html` markup).

**Tech Stack:** Node/Express, MySQL (mysql2 `db.query`), Jest (`staff/backend/tests/unit`), vanilla ES modules in `staff/public/scripts`.

**Spec:** `docs/superpowers/specs/2026-12-19-whatsapp-inbox-tanya-dokter-meta-design.md` (read it first; this plan does not repeat its tables and copy).

## Global Constraints

- All paths below are relative to `staff/` unless they start with `public/` (patient portal) or `docs/`.
- Run tests from `staff/backend`: `node node_modules/jest/bin/jest.js tests/unit/<file> --forceExit`.
- No hardcoded role names or ids: use `constants/roles` helpers (`isProtectedAccount`, CLAUDE.md 81).
- Logs never contain message text, phone numbers in full, or tokens.
- No `Co-Authored-By` line in commits. Commit after every task; push at the end of each task.
- Copy (Indonesian) is fixed by the spec: auto reply, doctor replies, labels, card title, consent sentence. Copy it verbatim.
- Doctor phone = `process.env.TANYA_WA_DOCTOR_PHONE`; switch = `TANYA_WA_NOTIFY_ENABLED === 'true'`. Read both at call time, not at module load (tests set them per case).
- Staff panel: text sizes in px, dates via `window.DibyaDateTime`, message text via `textContent` only.
- Do not touch `index-adminlte.html` except version strings in Task 9.

## Review Focus

1. A patient whose phone equals the doctor's phone: her messages must go to the doctor branch only, never the inbox, and never post an answer without a matching context or code.
2. The doctor replies to a forward of a **follow-up** (`ref_id` `QSTxxx:r12`): the answer must land on question `QSTxxx`.
3. Meta delivers the same inbound message twice: one answer, one confirmation, one inbox row.
4. A patient sends only a photo as her first message: row stored with type, auto reply sent, nothing crashes on missing `text`.
5. A question whose patient name is empty or whose text is only whitespace/emoji: the forward must still send (fallback values), not fail with `missing_param` silently.

Each has a test in the owning task below.

---

### Task 1: Migration

**Files:**
- Create: `backend/migrations/20261219_whatsapp_inbox.sql`
- Test: `backend/tests/unit/WhatsAppInboxMigration.test.js`

**Produces:** column `wa_messages.message_type VARCHAR(20) NULL`; permission row `whatsapp_inbox.view`.

- [ ] Write the test, modelled on `WhatsAppNotificationsMigration.test.js`: the file contains an `information_schema` guard for `message_type`, `ALTER TABLE wa_messages ADD COLUMN message_type VARCHAR(20) NULL`, and `INSERT IGNORE INTO permissions` with name `whatsapp_inbox.view`, display name `Baca pesan WhatsApp pasien`, category `Komunikasi`. No `CREATE TABLE`.
- [ ] Run: FAIL (file missing).
- [ ] Write the migration in the guarded prepared-statement style of `20261215_whatsapp_patient_notifications.sql`; permission insert as in `20261216_stock_opname_permission.sql`. Check the category name against existing categories in `config/accessControlCatalog.js` and use an existing one if `Komunikasi` is not there (then fix the test).
- [ ] Run: PASS. Commit `feat(whatsapp): migration for inbox message type and permission`.

### Task 2: Webhook stores patient messages

**Files:**
- Modify: `backend/services/WhatsAppWebhookService.js`
- Test: `backend/tests/unit/WhatsAppWebhookService.test.js` (update existing assertions that `body_text` is null)

**Produces:** exported constants `AUTO_REPLY_TEXT`, `MAX_INBOUND_TEXT = 4096`; inbound INSERT now has columns `(direction, phone, wa_message_id, status, body_text, message_type)`.

- [ ] Tests (add; adjust old ones):
  - text message → INSERT params end with `[text, 'text']`; a 5000-char text is stored cut to 4096 characters.
  - `{type:'image', id, from}` with no `text` → INSERT params `[null, 'image']`, auto reply sent once (Review Focus 4).
  - STOP → still opt-out + consent clear, row stored with its text, no auto reply.
  - duplicate delivery (`affectedRows 0`) → no auto reply.
  - `AUTO_REPLY_TEXT` equals the spec's text exactly.
  - a message with no `id` or no `from` is ignored.
- [ ] Run: new tests FAIL.
- [ ] Implement in `applyMessage`: drop the `type !== 'text'` early return (keep the `id`/`from` guard); `text = msg.type === 'text' && typeof msg.text?.body === 'string' ? msg.text.body : null`; STOP check only when text; store `Array.from(text).slice(0, 4096).join('')` and `String(msg.type || 'unknown').slice(0, 20)`. Replace the auto reply constant. Remove the comment "The text of a patient reply is never stored."
- [ ] Run the file: PASS. Commit `feat(whatsapp): store patient replies and their type`.

### Task 3: Inbox API, permission, red dot, retention

**Files:**
- Create: `backend/services/WhatsAppInbox.js`, `backend/routes/whatsapp-inbox.js`
- Modify: `backend/server.js` (mount `/api/whatsapp-inbox`), `backend/config/accessControlCatalog.js`, `backend/config/accessControlRegistry.js` (if routes must be registered there: follow how `stock-opname` routes are), `backend/config/menu-activity-sources.js`, `backend/services/appointmentScheduler.js` (daily job)
- Test: `backend/tests/unit/WhatsAppInbox.test.js`; existing `StaffMenuBadges.test.js`, `AccessControlCatalogRegistry.test.js` must stay green

**Produces:**
- `createWhatsAppInbox({ db }) → { list({ before, limit }), purgeOldText() }`
- `list` returns `{ messages: [{ id, received_at, phone, patients: [{id, name}], type, text, is_stop }], has_more }`
- `TYPE_LABELS` is frontend-only (Task 4); the API returns the raw `type` (`null` for old rows).

- [ ] Tests:
  - `list` SQL selects only `direction = 'inbound' AND purpose IS NULL`, `ORDER BY id DESC`, `limit + 1` rows, `before` → `id < ?`; `limit` clamped to 1..100, default 50; `has_more` true when `limit + 1` rows came back.
  - patients are matched by the three number forms against `patients.whatsapp` and `patients.phone` in ONE extra query for the whole page (not one per row); two patients on one number → both returned; none → `[]`.
  - `is_stop` true for `"stop"`, `" Berhenti. "`.
  - `purgeOldText` runs `UPDATE wa_messages SET body_text = NULL WHERE direction = 'inbound' AND body_text IS NOT NULL AND created_at < NOW() - INTERVAL 183 DAY`.
  - route: 403 without `whatsapp_inbox.view`; 200 sets `Cache-Control: no-store`; the path is absent from `security/patientRouteAccess.js` rules.
- [ ] Run: FAIL.
- [ ] Implement. Export `isOptOutText` and `numberForms` from `WhatsAppWebhookService.js` and reuse them. Route guard: `verifyStaffToken` + the same permission middleware the stock opname count route uses, with `'whatsapp_inbox.view'`. Catalog line: `permission('whatsapp_inbox.view', 'Baca pesan WhatsApp pasien', '<category of Task 1>', 'view', [{ kind: 'doctor' }])`.
- [ ] Registry: `'nav-whatsapp-inbox': [{ table: 'wa_messages', where: "direction = 'inbound' AND purpose IS NULL", columns: ['created_at'] }]`.
- [ ] Scheduler: daily 03:30 WIB cron calling `purgeOldText()`, in the style of the opname photo purge; failure is logged, never thrown.
- [ ] Run this file + `StaffMenuBadges` + `AccessControl*`: PASS. Commit `feat(whatsapp): read-only inbox API, permission and retention`.

### Task 4: Staff page "Pesan WhatsApp"

**Files:**
- Create: `public/scripts/shell/whatsapp-inbox-nav.js`, `public/scripts/pages/whatsapp-inbox-page.js`
- Modify: `public/scripts/shell/bootstrap.js`, `public/scripts/shell/feature-loader.js`
- Test: `backend/tests/unit/WhatsAppInboxUi.test.js` (source-reading test like `CostEstimateAlert.test.js`; plus pure-function tests by importing the module if the existing UI tests do so)

**Consumes:** `GET /api/whatsapp-inbox`.
**Produces:** `initWhatsAppInboxNav()`; page id `whatsapp-inbox`, nav `<li id="nav-whatsapp-inbox">`; pure `messageLine({type, text})` returning the text or the spec's bracket label (`null` type and `null` text → `[Isi tidak disimpan]`).

- [ ] Tests: `messageLine` for text, each listed type, unknown type → `[Pesan jenis lain]`, old row; the page source uses `textContent` and has no `innerHTML` assignment that includes message fields; `bootstrap.js` imports the nav module; the nav module re-inserts its item when missing (same technique as `stock-opname-nav.js`).
- [ ] Run: FAIL.
- [ ] Implement by copying the structure of `stock-opname-nav.js` (nav + `#content-whatsapp-inbox` container, permission check the same way that module does it, with `whatsapp_inbox.view`) and registering the page in `feature-loader.js` the way `stock-opname-page` is. Page: header line "Hanya baca. Nomor ini tidak membalas chat.", rows per the spec sketch, "Muat lebih banyak" using `before = last id`, empty state "Belum ada pesan.", error state with "Coba lagi". Sizes: name 13px, text 13px, meta 11px.
- [ ] Run: PASS. Check both files with `node --check`. Commit `feat(staff): read-only Pesan WhatsApp page`.

### Task 5: One function saves a doctor answer

**Files:**
- Create: `backend/services/TanyaDoctorAnswer.js`
- Modify: `backend/routes/patient-questions.js` (`POST /staff/:id/reply` uses it)
- Test: `backend/tests/unit/TanyaDoctorAnswer.test.js`

**Produces:** `saveDoctorAnswer({ db, question, senderId, senderName, message, imageUrl = null }) → Promise<void>` where `question` has `{ id, patient_id, status, doctor_name }`. It inserts the `question_replies` row (`sender_type 'doctor'`), sets `open` → `answered`, and inserts the patient notification with title `` `${senderName} Menjawab` `` and the same message and link as today (notification failure is caught and logged). It does not check permissions or `closed`: callers do.

- [ ] Tests: the three queries with exact params; status not updated when already `answered`; a throwing notification insert does not reject.
- [ ] Run: FAIL. Implement by moving lines 768-794 of the route; the route passes `senderName = currentUser.name || question.doctor_name || 'Tim Dokter'`. Route behaviour and response unchanged.
- [ ] Run this file + `TanyaPatientReply.test.js` + `TanyaCanAsk.test.js`: PASS. Commit `refactor(tanya): shared saveDoctorAnswer`.

### Task 6: Forward questions and follow-ups to the doctor

**Files:**
- Create: `backend/services/TanyaDoctorForward.js`
- Modify: `backend/config/whatsapp-templates.js`, `backend/routes/patient-questions.js`
- Test: `backend/tests/unit/TanyaDoctorForward.test.js`; update `WhatsAppTemplatesRegistry.test.js`, `WhatsAppFreeformGate.test.js` and any test that asserts the Fonnte path or the old webhook routes

**Produces:**
- template `tanya_dokter_baru: { name: 'tanya_dokter_baru', language: 'id', params: ['nama', 'kode', 'pertanyaan'] }`
- `PURPOSE_FORWARD = 'tanya_dokter_baru'`
- `createTanyaDoctorForward({ sender, env = process.env, logger }) → { isEnabled(), configProblem(), forwardQuestion({ question, patientName, text, hasImage }), forwardFollowUp({ question, replyId, patientName, text }) }`; both forward functions return the sender's result and never throw.
- `questionIdFromRef(refId)` → the part before `:r` (Review Focus 2).

- [ ] Tests:
  - switch off → no send. Switch on, phone empty → no send, `configProblem()` = `'Nomor WhatsApp dokter belum diisi.'`; Meta not configured → `'WhatsApp Meta belum dikonfigurasi.'`.
  - `forwardQuestion` calls `sender.send` with `{ purpose: 'tanya_dokter_baru', refType: 'patient_question', refId: question.id, phone: <doctor phone>, values: { nama, kode: question.id, pertanyaan } }`; `forwardFollowUp` uses `refType: 'question_reply'`, `refId: `${question.id}:r${replyId}``.
  - only when `question.assigned_doctor_id` is empty or equals `TANYA_WA_DOCTOR_USER_ID` (when that env is set); otherwise no send.
  - `pertanyaan`: line breaks → spaces; over 600 chars → first 560 + `' ... (lanjutan di panel staf)'`; `hasImage` appends `' [dengan foto]'`; empty text → `'(tanpa teks)'`; empty name → `'Pasien'` (Review Focus 5).
  - a rejecting `sender.send` resolves to `{ status: 'failed' }` and logs without the text.
  - `questionIdFromRef('QSTA1:r12') === 'QSTA1'`, `questionIdFromRef('QSTA1') === 'QSTA1'`.
- [ ] Run: FAIL. Implement.
- [ ] In `patient-questions.js`: replace the Fonnte block (lines ~332-354) with a non-awaited `forward.forwardQuestion(...)`; after the patient reply insert (line ~461) read `insertId` and call non-awaited `forward.forwardFollowUp(...)` (it needs the question's `assigned_doctor_id` and the patient name: extend the existing SELECT). Delete both `/whatsapp/webhook` routes, `truncateForWhatsApp` if unused, and the `TANYA_WA_*`/`STAFF_PANEL_URL` constants no longer used. Remove the path from `tests/fixtures/portal-api-exceptions.js` or guard lists if it is listed.
- [ ] Run this file, `TanyaPatientReply`, `WhatsAppTemplatesRegistry`, `PortalApiAddresses`, `patientRouteAccess`: PASS. Commit `feat(tanya): forward questions to the doctor over the official WhatsApp number`.

### Task 7: The doctor answers from WhatsApp

**Files:**
- Create: `backend/services/TanyaDoctorInbound.js`
- Modify: `backend/services/WhatsAppWebhookService.js` (doctor branch, injected dependency `doctorInbound`)
- Test: `backend/tests/unit/TanyaDoctorInbound.test.js`, additions to `WhatsAppWebhookService.test.js`

**Consumes:** `saveDoctorAnswer` (Task 5), `PURPOSE_FORWARD`, `questionIdFromRef` (Task 6).
**Produces:** `createTanyaDoctorInbound({ db, env, sendText, formatPhone, logger }) → { isDoctorPhone(phone), handle(msg, phone) → Promise<{ action }> }` with `action` one of `answered | need_reply | closed | not_text | duplicate | not_found`.

- [ ] Tests for `handle` (one per row of the spec's table):
  - first query is `INSERT IGNORE INTO wa_messages (direction, purpose, phone, wa_message_id, status, body_text, message_type) VALUES ('inbound', 'tanya_dokter_jawab', ?, ?, 'received', NULL, ?)`; `affectedRows 0` → `duplicate`, nothing else happens (Review Focus 3).
  - text with `context.id` matching `SELECT ref_id FROM wa_messages WHERE wa_message_id = ? AND direction = 'outbound' AND purpose = 'tanya_dokter_baru'` → answer saved on `questionIdFromRef(ref_id)`, sender = question's `assigned_doctor_id` else `TANYA_WA_DOCTOR_USER_ID`, verified as a `users` row with `role = ROLE_NAMES.DOKTER`; `sendText(phone, 'Jawaban untuk <nama> terkirim.')`.
  - no matching context but `QSTAB12: isi` (regex of the removed route) and the question exists → saved.
  - no context, no code → `need_reply` with the spec text; STOP text → same, and no opt-out query runs.
  - closed question → `closed` text, nothing saved. Non-text → `not_text` text.
  - context points to a row but the question is gone → `not_found`, reply `'Pertanyaan tidak ditemukan.'`.
  - a failing `sendText` never rejects `handle`.
- [ ] Tests in the webhook file: with `doctorInbound.isDoctorPhone` true the patient path does not run (no opt-out insert, no `wa_auto_replies` query, no patient INSERT) (Review Focus 1); with the switch off or phone empty `isDoctorPhone` is false and the message is a normal patient message.
- [ ] Run: FAIL. Implement. `isDoctorPhone` compares `formatPhone` of both sides and is false when the switch is off or the env phone is empty. In `applyMessage`, right after `phone` is computed: `if (doctorInbound.isDoctorPhone(phone)) { await doctorInbound.handle(msg, phone); counts.doctor++; return; }` (add `doctor: 0` to counts).
- [ ] Run both files + `WhatsAppWebhookRoute.test.js`: PASS. Commit `feat(tanya): doctor answers by replying on WhatsApp`.

### Task 8: Alert when the forward fails

**Files:**
- Create: `backend/services/TanyaForwardStatus.js`, `public/scripts/shell/tanya-forward-alert.js`
- Modify: `backend/routes/patient-questions.js` (`GET /staff/forward-status`, declared BEFORE `/staff/:id`), `public/scripts/shell/bootstrap.js`
- Test: `backend/tests/unit/TanyaForwardStatus.test.js`, `backend/tests/unit/TanyaForwardAlert.test.js`

**Produces:** `loadForwardStatus({ db, forward }) → { enabled, config_problem, problems: [{ question_id, patient_name, at, reason }] }`; `initTanyaForwardAlert()`.

- [ ] Tests (service): switch off → `{ enabled:false, config_problem:null, problems:[] }` and no query; `config_problem` passed through from `forward.configProblem()`; given rows from the query, a question is a problem only when its newest patient message is older than 5 minutes and no outbound `tanya_dokter_baru` row for that message's ref (`<id>` for the question itself, `<id>:r<replyId>` for a follow-up) has status `sent|delivered|read`; `reason` = the row's `error_message` or `'tidak terkirim'`; only `status = 'open'` questions of the last 7 days.
- [ ] Tests (route): 403 unless `isProtectedAccount(req.user)`.
- [ ] Tests (card): source-reading like `CostEstimateAlert.test.js`: only for `isProtectedAccountUser`, title `Tanya Dokter tidak terkirim ke WhatsApp dokter`, px sizes, 10-minute interval, hidden when no problem and no `config_problem`, uses `getAuthToken()`.
- [ ] Run: FAIL. Implement (card modelled on `cost-estimate-alert.js`; wire into `bootstrap.js` next to it).
- [ ] Run: PASS. Commit `feat(tanya): dashboard alert when the WhatsApp forward fails`.

### Task 9: Consent sentence, versions, docs, full suite

**Files:**
- Modify: `public/scripts/wa-consent.js` (repo root `public/`), patient cache version (`public/sw.js` and every `?v=` that carries the current patient version string), staff version (every `vNNN` reference, CLAUDE.md 50), `CLAUDE.md` (new section 89; correct section 76 line "reply text is never stored"; note Fonnte no longer used for Tanya Dokter)
- Test: `PatientWhatsAppConsentUi.test.js` / `PatientWhatsAppConsent.test.js` if they assert the question text

- [ ] `QUESTION` becomes: `'Kirim pengingat dan pengumuman klinik ke WhatsApp saya (<nomor tersamar>)? Pesan hanya pemberitahuan singkat, tanpa data medis. Balasan Anda ke nomor itu dapat dibaca staf klinik.'` Update tests that pin it.
- [ ] Bump patient version to `20261219wa1` and staff version to the next free number (check `origin/main` and the releases directory on the VPS right before, per the staging memory).
- [ ] Write CLAUDE.md section 89 (what, files, switch, template name, rules, rollback, versions) in the style of section 76.
- [ ] Full unit suite on this branch and on the base commit; compare the failing lists (CLAUDE.md 56 lesson). No new failures.
- [ ] Commit `feat(whatsapp): consent wording, versions, CLAUDE.md 89`. Push.

---

## After the tasks (done by the session lead, not a task)

Deploy per CLAUDE.md 76/42: stage the staff release → run `20261219_whatsapp_inbox.sql` (scratch DB first, twice) → ff-merge → reload backend with `TANYA_WA_NOTIFY_ENABLED=false` → post verifier → check the inbox page and one patient message with the user. The switch goes on only after Meta approves `tanya_dokter_baru` and the user agrees to the live test (spec section 7).
