# Staff Patient Inbox PWA Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A small installable app at `/inbox-pasien/` where staff get a phone notification for each patient message and answer it in the shared Inbox Pasien.

**Architecture:** Static vanilla-JS app in `staff-inbox/`, served by Nginx. A new router `/api/staff-inbox` owns the device session (HttpOnly cookie, exchanged for a 15-minute staff JWT) and the push subscription. Reading and sending keep using `/api/community-chat`, extended with `before`/`after` and `client_message_id`.

**Tech Stack:** Node/Express, mysql2, jsonwebtoken, bcryptjs, web-push (all already installed), Jest 30, Playwright scripts in `staff/backend/tests/browser`.

**Spec:** `docs/superpowers/specs/2026-12-30-staff-inbox-pwa-design.md`

## Global Constraints

- App files total ≤ 100 KB uncompressed, icons excluded. No external library, font or CDN.
- Push payload never holds message text. Title = patient name, body = `Pesan baru di Inbox Pasien`.
- Logs hold ids and counts only: no name, message text, endpoint, cookie or password.
- Patient message text is never written to storage or cache on the phone. Only unsent text is.
- The password is never written to `localStorage`, `sessionStorage`, IndexedDB or a cache.
- Gate `STAFF_INBOX_APP_LIVE=true`; otherwise every `/api/staff-inbox` route answers 404 and no push is sent.
- Without the new parameters, existing chat responses do not change.
- Session: 30 days sliding with "Ingat password", 12 hours fixed without. Access token: 15 minutes.
- Permissions: read `community_chat.view`, send `community_chat.write`. Use `ROLE_IDS`, never role numbers.
- UI copy is Indonesian. Say "Klinik Privat"/"Inbox Pasien". No `vh` units (CLAUDE.md §25).
- No `Co-Authored-By` line in commits (CLAUDE.md).
- Tests run from `staff/backend`. In this worktree make a junction `staff/backend/node_modules` → `D:\DAF-PROJECT\DOKTERDIBYA\staff\backend\node_modules` first; never commit or recursively delete it.

## Review Focus

1. The reply reached the server but the phone lost the answer: "kirim ulang" must not create a second message or patient notification (Task 2).
2. The cookie session dies while staff is typing: the typed text is still there after login (Task 6).
3. One phone, two staff in turn: after A logs out and B logs in, pushes go to B only (Task 4).
4. Message text or a patient name containing HTML or a very long word is shown as plain text and does not break the layout (Task 6).
5. A notification is tapped for a conversation that was archived meanwhile: the list opens with "Percakapan tidak tersedia." (Task 6).

## Files

| File | Responsibility |
|---|---|
| `staff/backend/migrations/20261231_staff_inbox_app.sql` | devices table, `client_message_id` |
| `staff/backend/services/StaffTokenClaims.js` | one definition of the staff JWT claims |
| `staff/backend/services/StaffInboxDevices.js` | device sessions |
| `staff/backend/services/StaffInboxPush.js` | subscription and sending |
| `staff/backend/routes/staff-inbox.js` | HTTP, cookie, gate |
| `staff/backend/routes/community-chat.js` | paging, idempotent send, push trigger |
| `staff-inbox/{index.html,app.css,core.js,api.js,app.js,sw.js,manifest.json,icons}` | the app; `core.js` = pure logic |
| `deployment/nginx/staff-inbox-location.conf` | `location ^~ /inbox-pasien/` |
| panel: `kelola-access.js` + fragment, `shell/actions.js`, `shell/credentials.js`, `index-adminlte.html` | device list, install link, cleanup limits |

---

### Task 1: Migration and shared token claims

**Files:** Create the migration and `StaffTokenClaims.js`; modify `routes/auth.js` (login). Test: `tests/unit/StaffInboxSchema.test.js`, `tests/unit/StaffTokenClaims.test.js`.

**Interfaces — Produces:**
- `staffTokenClaims(row) → { id, name, email, role, role_id, user_type, is_superadmin }`; `row` has the columns selected by the login query (`new_id`, `name`, `email`, `role`, `role_id`, `user_type`, `is_superadmin`, `resolved_role_name`).
- Table `staff_inbox_devices`: `id` INT UNSIGNED PK, `staff_id` VARCHAR(64), `token_hash` BINARY(32) UNIQUE, `label` VARCHAR(80), `remember` TINYINT(1), `created_at`, `last_used_at`, `expires_at`, `revoked_at` NULL, `push_enabled` TINYINT(1) DEFAULT 0, `push_endpoint` VARCHAR(2000) NULL, `push_endpoint_hash` BINARY(32) NULL UNIQUE, `push_p256dh` VARCHAR(120) NULL, `push_auth` VARCHAR(40) NULL, KEY (`staff_id`,`revoked_at`).
- `community_chat_messages.client_message_id` CHAR(36) ascii NULL, UNIQUE `uq_ccm_client` (`room_id`,`sender_type`,`sender_id`,`client_message_id`).

- [ ] Write failing tests: migration uses `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`, `ADD UNIQUE INDEX IF NOT EXISTS`, and names every column above; claims for a finance manager give `role: ROLE_NAMES.FINANCE_MANAGER`, for `is_superadmin: 1` give `'dokter'`, for an empty role use `resolved_role_name`, else `'viewer'`.
- [ ] Run `node node_modules/jest/bin/jest.js --coverage=false tests/unit/StaffInboxSchema.test.js tests/unit/StaffTokenClaims.test.js` — FAIL.
- [ ] Write the migration; move the role resolution and claims object out of the login route into `staffTokenClaims` and call it there.
- [ ] Same command plus `tests/unit/auth.test.js` — PASS. Commit `feat(inbox-app): devices table and shared staff token claims`.

### Task 2: Chat API — paging, safe resend, read permission

**Files:** Modify `routes/community-chat.js`, `config/accessControlRegistry.js`. Test: `tests/unit/StaffInboxChatApi.test.js`.

**Interfaces — Produces:**
- `GET /rooms/:slug/messages?before=<id>|after=<id>&limit=<n>`: ascending by id; `before` returns the newest `limit` rows with id < before; `after` the oldest `limit` rows with id > after. Both given or not a positive integer → 400 `Penanda pesan tidak valid`.
- `POST /rooms/:slug/messages` with `client_message_id` (lowercase UUID, else 400 `ID pesan tidak valid`). Replay → 200 `{ success, message, duplicate: true }`.
- `community-chat-attention:POST:/rooms/:slug/read` → `community_chat.view`.

- [ ] Write failing tests with a fake `db.query` and supertest: the three query shapes; no parameter → same SQL and params as before; replay (existing row found) inserts nothing and calls neither `createPatientNotification` nor `notify`; `ER_DUP_ENTRY` on insert returns the stored row with `duplicate: true`; the read route resolves to `community_chat.view` and send stays `community_chat.write`.
- [ ] Run — FAIL. Implement: look up `(room, sender_type, sender_id, client_message_id)` before inserting and again on `ER_DUP_ENTRY`; return before any notify or socket emit.
- [ ] Run with `CommunityChat*.test.js PatientInbox.test.js AccessControl*.test.js` — PASS. Commit `feat(chat): message paging and safe resend`.

### Task 3: Device sessions

**Files:** Create `services/StaffInboxDevices.js`, `routes/staff-inbox.js`; modify `server.js` (mount after the access boundary), `accessControlRegistry.js`, `routes/auth.js` (both password updates), `AccessControlManagementService.acceptInvitation`. Test: `tests/unit/StaffInboxDevices.test.js`, `tests/unit/StaffInboxRoutes.test.js`.

**Interfaces — Produces** `createStaffInboxDevices({ db, bcrypt, jwt, access, now })`:
- `login({ email, password, remember, label }) → { cookie, maxAgeMs|null, session }`; errors carry `status` and `code`: 401 `INVALID_CREDENTIALS`, 403 `NOT_STAFF|ACCOUNT_INACTIVE|NO_INBOX_ACCESS|MUST_CHANGE_PASSWORD`.
- `exchange(cookie) → session`, where `session = { token, expires_in: 900, user: { id, name }, can_write, device: { id, push_enabled } }`; 401 `DEVICE_SESSION_ENDED` when revoked, expired, unknown or inactive; 403 `NO_INBOX_ACCESS`.
- `deviceFor(cookie) → row|null`, `revokeByCookie(cookie)`, `list(staffId)`, `revoke(staffId, deviceId) → boolean`, `revokeAll(staffId, connection = db)`. Every revoke also clears the four push columns.

Routes per spec §9. Cookie `staff_inbox_device`: `HttpOnly; Secure; SameSite=Strict; Path=/api/staff-inbox`; no `Max-Age` when `remember` is false. `authLimiter` on `POST /devices`. Cookie routes need header `X-Staff-Inbox: 1`, else 400. `GET /devices` and `DELETE /devices/:id` use `verifyStaffToken, verifyActiveStaff` and the staff id from the token. Registry: source `staff-inbox` → exemption `staff_identity` (permission is checked in the service).

- [ ] Write failing tests: only SHA-256 of the cookie is stored; 30 days and extension with remember, 12 hours and no extension without; wrong password and unknown email give the same 401; patient account 403; a Bearer panel token without a password → 400 on `POST /devices`; missing permission 403 at login and at exchange; `can_write` follows `community_chat.write` and is true for doctor accounts; another staff's device id → 404; gate off → 404 on every route; patient token refused on every route; responses `no-store`; password change, initial password and accepted invitation call `revokeAll`.
- [ ] Run — FAIL. Implement. A failed `revokeAll` after a password change is logged and does not undo the change (`ER_NO_SUCH_TABLE` included).
- [ ] Run with `AccessControl*.test.js auth.test.js` — PASS. Commit `feat(inbox-app): device sessions`.

### Task 4: Push

**Files:** Create `services/StaffInboxPush.js`; modify `routes/staff-inbox.js`, `routes/community-chat.js`, `services/CommunityChatAttention.js`. Test: `tests/unit/StaffInboxPush.test.js`.

**Interfaces — Produces** `createStaffInboxPush({ db, access, sender })`:
- `register(deviceId, subscription)` (uses `validateSubscription` from `AssistantDafPushService`; first clears the same `push_endpoint_hash` from any other device), `disable(deviceId)`, `test(deviceId) → { sent }`.
- `notifyPatientMessage(room, message, sender) → { sent, failed }`: returns `{0,0}` unless the gate is on, the room is direct and not archived, and `sender.userType === 'patient'`.
- `staffWithPush(staffIds) → Set<string>`, used by `CommunityChatAttention.notify` to skip the DocBoard push for direct rooms only; the in-panel notification stays.

Payload: `{ type: 'patient_message', slug, title: <patient name>, body: 'Pesan baru di Inbox Pasien' }`, options `{ TTL: 86400, urgency: 'high', timeout: 10000 }`. Test payload: type `test`, title `Inbox Pasien`, body `Notifikasi berfungsi.`

- [ ] Write failing tests: a push for `Darah banyak` does not contain that text; recipients exclude revoked, expired, disabled, inactive staff and staff without `community_chat.view`; permission is read once per staff, not per device; 404/410 clears the subscription, 500 keeps it; one failing device does not stop the others; **the same phone registered by A then B sends to B only**; both `POST /inbox/start` and `POST /rooms/:slug/messages` trigger it, and the HTTP answer comes before a sender that never resolves; staff messages and public rooms never trigger; quoting staff in a direct room skips DocBoard push only when that staff has app push.
- [ ] Run — FAIL. Implement; call it fire-and-forget with a `catch` that logs `message_id` only.
- [ ] Run with `CommunityChat*.test.js AssistantDaf*.test.js` — PASS. Commit `feat(inbox-app): push to staff for patient messages`.

### Task 5: App logic without a screen

**Files:** Create `staff-inbox/core.js` (UMD: `module.exports` and `window.InboxCore`). Test: `tests/unit/StaffInboxCore.test.js`.

**Interfaces — Produces:**
- `waitLabel(fromMs, nowMs)`: `baru saja` (<1 min), `N menit` (<60), `N jam` (<24 h), `N hari`.
- `mergeMessages(current, incoming)`: unique by numeric id, ascending.
- `createOutbox(storage)`: `add(slug, text) → { id, slug, text, state: 'sending' }`, `fail(id)`, `done(id)`, `forRoom(slug)`, `clear()`; key `inbox:outbox`. Items left `sending` by a closed app load as `failed`.
- `createDrafts(storage)`: `get/set(slug)`, `clear()`; keys `inbox:draft:<slug>`.
- `newStaffReply(incoming, myId, lastSeenId) → name|null`.
- `listTime(value, now)`, `dayLabel(value, now)` in WIB for any device timezone.

- [ ] Write failing tests with the exact labels above (59 s, 60 s, 59 min, 60 min, 23 h, 24 h, 28 days), a resend keeping the same id, storage that throws (private mode) not breaking `add`, and `dayLabel` at 16:59 and 17:00 UTC.
- [ ] Run — FAIL. Implement. Run — PASS. Commit `feat(inbox-app): core logic`.

### Task 6: The app

**Files:** Create the remaining `staff-inbox/` files. Test: `tests/unit/StaffInboxApp.test.js`, `tests/browser/staff-inbox.cjs`.

**Consumes:** Task 2 chat API, Task 3 and 4 routes, Task 5 `InboxCore`.

Decisions:
- `api.js`: token in a module variable; on 401 exchange once and repeat; parallel calls share one exchange; `DEVICE_SESSION_ENDED` → login screen, drafts and outbox kept. Explicit "Keluar" clears both.
- Login form: `autocomplete="username"` and `current-password`, checkbox `Ingat password di HP ini` checked, button `Lihat`/`Sembunyikan`, email in `inbox:email` only when remembered, `navigator.credentials.store(new PasswordCredential(form))` when supported and remembered, its failure ignored.
- All server text goes through `textContent`; bubbles use `overflow-wrap: anywhere`.
- Refresh: 10 s for an open conversation with `after`, 30 s for the list, none when `document.hidden`; on return reload the list and the newest 30 messages.
- Before sending, fetch `after=<last id>`; if `newStaffReply` is not null ask `<Nama> baru saja membalas. Tetap kirim?`.
- Height from `visualViewport` (CLAUDE.md §37), never `vh`.
- `sw.js`: caches shell files only, cache name `inbox-pasien-<version>`, network first; never touches `/api/`. On push: show the notification with `tag: slug, renotify: true`, then message open clients. On click: focus an open client and tell it the slug, else open `/inbox-pasien/?p=<slug>`. The app closes that slug's notification when the conversation is shown.
- On every start, if push is on but the subscription is missing, subscribe and register again; if permission is denied show `Notifikasi mati di HP ini.`
- Update: `registration.update()` on return; on `controllerchange` reload only when the reply box is empty and nothing is sending.

- [ ] Write failing unit tests: total size ≤ 102400 bytes; no `http(s)://` resource, no `vh`, no `innerHTML` in `app.js`; the string `password` never appears in a storage call; `sw.js` skips `/api/`; manifest `id`, `scope`, `start_url` = `/inbox-pasien/`.
- [ ] Write the browser script (local Express, mocked API, 390×844), exit code 1 on the first failed check: login with and without remember; password absent from all storage and caches; list with `28 hari`; reply; server stores but the response is dropped → "Gagal. Ketuk untuk kirim ulang." → resend with the same id → one bubble; close and reopen keeps the failed message; session ended while typing → login → text still there; name `<img src=x onerror=…>` and a 300-character word shown as text without sideways scroll; colleague warning; `?p=` open; archived slug → `Percakapan tidak tersedia.`; offline; read-only account; hidden page sends no request for 35 s using fake timers.
- [ ] Run both — FAIL. Build the app. Run both — PASS; look at the screenshots of login, list, conversation and settings.
- [ ] Measure JS heap with 200 messages here and record it. Commit `feat(inbox-app): installable patient inbox`.

### Task 7: Staff panel

**Files:** Modify `routes/access-control.js`, `AccessControlManagementService.js`, `kelola-access.js`, `fragments/pages/kelola-access-page.html`, `shell/actions.js`, `shell/credentials.js`, `index-adminlte.html`; bump every `v620` to the next free version. Test: `tests/unit/StaffInboxPanel.test.js`.

**Interfaces — Produces:** `GET /api/access-control/users/:id/inbox-devices`, `DELETE /api/access-control/users/:id/inbox-devices/:deviceId` (existing superadmin guard; audit action `inbox_device_revoked`).

- [ ] Write failing tests: the three cleanup places keep registrations whose scope path starts with `/inbox-pasien/` and caches starting with `inbox-pasien-`, and still remove the others (run the real functions against fakes); revoke writes one audit row and unknown id → 404; device label is escaped; the device list also shows for doctor-protected accounts; the mobile "Lainnya" menu has `Pasang Inbox Pasien di HP` with permission `community_chat.view`.
- [ ] Run — FAIL. Implement. Run with `StaffShell*.test.js StaffCredentialGuard.test.js FrontendModularization*.test.js StaffMenu*.test.js` — PASS (index byte budget included). Commit `feat(staff): inbox devices in Kelola Akses, keep the inbox worker`.

### Task 8: Whole check

- [ ] Run the unit suite on this branch and on `origin/main` (separate worktree) in parallel, split with `--shard=1/3..3/3`; compare the lists of failing tests. Expected: no new failure.
- [ ] Write `scripts/verify-staff-inbox-isolated.js` (scratch database on the VPS, copied structure only): migration twice; login → exchange → revoke; password change revokes; same `client_message_id` twice → one row; push recipients with a fake sender. Expected: all checks pass, scratch database dropped.
- [ ] Fresh reviewer reads the whole branch against the spec; fix confirmed findings with a test each.

### Task 9: Deploy closed, then the owner's phone

- [ ] `git fetch`; confirm the staff version is still free in the releases folder and on `origin/main`; back up the Nginx site and `.env`.
- [ ] Stage the staff release → run the migration → merge to `main` → ff-merge on the VPS → add the Nginx block, `nginx -t`, reload → `pm2 reload`. Gate stays off.
- [ ] Verify live: `/api/health` 200, `/api/staff-inbox/session` 404, app page 200 with `no-store`, panel verifier passes, and a panel chat list still loads.
- [ ] Ask the owner before turning the gate on, because every installed staff phone then gets pushes. With the owner's phone and P2026510: notification, tap, reply, reply visible in the panel and portal, "Perbarui Aplikasi" in the panel and notification still works, close and reopen without login, "Keluarkan".
- [ ] Update CLAUDE.md with one section, then give the owner a short install guide for staff.
