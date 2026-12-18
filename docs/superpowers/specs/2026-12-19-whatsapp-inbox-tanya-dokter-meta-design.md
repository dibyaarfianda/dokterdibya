# WhatsApp Inbox (read only) and Tanya Dokter over the Official WhatsApp Number

Date: 19 December 2026. Status: waiting for the user's approval.

## 1. Intent and why

Two things are lost today.

1. **Patient replies to the clinic WhatsApp number are thrown away.** The number (Meta Cloud API,
   display name "Sisiwanita") sends notices. When a patient answers, `WhatsAppWebhookService`
   stores only that a message arrived (`body_text` is always NULL). Six messages arrived on
   17-18 December 2026 and nobody can read them.
2. **dr. Dibya never receives Tanya Dokter questions on his phone.** `routes/patient-questions.js`
   sends a new question through Fonnte (`whatsappService.sendAuto`). The Fonnte device is
   `disconnect` (checked 19 Dec 2026); the three questions of 15 Dec were all refused by Fonnte
   and nobody was told. The reply route (`/api/patient-questions/whatsapp/webhook`) has never
   been called.

The user decided (19 Dec 2026):

- Patient WhatsApp messages: **read only** in the staff panel. No reply from the panel.
- Tanya Dokter questions are forwarded to dr. Dibya's phone; **he answers from WhatsApp** and
  the answer appears in the patient's Tanya Dokter thread.
- **Fonnte is no longer used.** Both directions go through the official Meta number.

## 2. Goals, non-goals, anti-goals

**Goals**

- Staff with permission can read what patients send to the clinic number.
- dr. Dibya gets every new question and every patient follow-up on WhatsApp, and answers by
  replying to that message. No code to type.
- A failed forward is visible in the staff panel the same day.

**Non-goals**

- Replying to patients from the panel or by WhatsApp (patients are answered in the portal).
- Storing photos, voice notes or documents sent by patients.
- Reading the six old messages (their text was never stored and cannot be fetched from Meta).
- The other `sendAuto` callers (resume export, surgery reminders, document notices). They stay
  as they are; with Fonnte disconnected they already fall back to a manual `wa.me` link.
- More than one doctor phone.

**Anti-goals (a failure even if it works)**

- A patient believes the WhatsApp number is watched for emergencies.
- An answer reaches the wrong patient's thread.
- Anyone other than dr. Dibya's phone can post a doctor answer.
- The forward dies silently again.

## 3. Approaches

| | A. Reconnect Fonnte | B. Official Meta number (chosen) |
|---|---|---|
| Doctor answers by | typing `QSTxxxx: answer` | replying to the question message |
| Setup | scan QR, register webhook URL with a secret in the query | one new template approved by Meta |
| Reliability | WhatsApp-Web bridge, disconnects without a signal (the cause of today's failure) | no phone to keep online; inbound path already proven (STOP replies) |
| Cost | free tier | a small fee per template message (rate needs verification at Meta) |

For the inbox: a staff panel page (chosen), forwarding to Telegram (rejected: patient text
leaves the clinic server, no record of who read it), and a two-way chat (rejected by the user:
read only).

The user chose B and the staff panel page.

## 4. Part 1 - Pesan WhatsApp (staff, read only)

### What staff see

Sidebar menu **"Pesan WhatsApp"** with the standard red dot (section 41 rule) when a patient
message arrived since that staff member last opened the page.

```
Pesan WhatsApp                         Hanya baca. Nomor ini tidak membalas chat.
--------------------------------------------------------------------------------
Hari ini 14.32   Siti Aminah (P2026123)   0812-xxxx-1234
                 Dok, besok jadi praktek jam berapa ya?

Hari ini 09.10   Nomor tidak dikenal      0857-xxxx-9911
                 [Mengirim foto]

18 Des 18.16     Rina W. (P2026456)       0813-xxxx-7788
                 [Isi tidak disimpan]
```

- Newest first, 50 per page, "Muat lebih banyak".
- Name = patients whose `whatsapp` or `phone` matches the number (the three forms of
  `numberForms`). Several matches: all names, comma separated. None: "Nomor tidak dikenal".
- The phone number is shown in full to staff who hold the permission.
- Text messages show the text. Other types show a fixed label: `[Mengirim foto]`,
  `[Mengirim pesan suara]`, `[Mengirim video]`, `[Mengirim dokumen]`, `[Mengirim stiker]`,
  `[Mengirim lokasi]`, `[Mengirim kontak]`, anything else `[Pesan jenis lain]`.
- A STOP message shows its text and the note "Berhenti berlangganan".
- Rows stored before this change (text NULL, type NULL) show `[Isi tidak disimpan]`.
- Messages from the doctor's phone (Part 2) never appear here.
- No reply box, no "handled" button (user: read only).

### Data

Migration `20261219_whatsapp_inbox.sql` (idempotent, same style as
`20261215_whatsapp_patient_notifications.sql`):

- `wa_messages.message_type VARCHAR(20) NULL` (inbound only: `text`, `image`, `audio`, ...).
- `INSERT IGNORE INTO permissions` for `whatsapp_inbox.view` (rule of CLAUDE.md section 77).

`body_text` already exists. For an inbound message from a non-doctor number the webhook now
stores the text (cut at 4096 characters) and `message_type`. For a non-text message it stores
`message_type` only. Media is never downloaded.

**Retention (builder's call, section 8):** a daily job clears `body_text` of inbound rows older
than 183 days; the row stays.

### Webhook changes (`WhatsAppWebhookService.applyMessage`)

- Accept every message type (today anything but `text` returns early). A message still needs
  `id` and `from`.
- STOP handling unchanged (text only).
- Auto reply rule unchanged (once per number per 24 hours, never for STOP, never for a duplicate
  delivery), but now also sent for non-text messages, with a new text:

  > Pesan Anda kami terima dan dapat dibaca staf klinik, tetapi nomor ini tidak membalas chat.
  > Untuk bertanya, gunakan Tanya Dokter di portal Sisiwanita. Untuk keadaan darurat, segera ke IGD.

- Logs still never hold message text.

### API and access

- `GET /api/whatsapp-inbox?before=<id>&limit=50` → `{ success, messages: [{ id, received_at,
  phone, patients: [{id, name}], type, text, is_stop }], has_more }`. `no-store`.
- `verifyStaffToken` + permission `whatsapp_inbox.view`. Doctor and finance manager always have
  it; delegable in Kelola Akses (`accessControlCatalog.js`).
- Patients cannot reach it (not in `patientRouteAccess.js`).

### Staff panel

- Sidebar item and page container injected by a new module `scripts/shell/whatsapp-inbox-nav.js`
  (same pattern as `stock-opname-nav.js`; `index-adminlte.html` has a byte budget). The item is
  hidden without the permission.
- Page module `scripts/pages/whatsapp-inbox-page.js`, loaded through the feature loader only.
- Entry in `config/menu-activity-sources.js`: `wa_messages`, `direction = 'inbound'`,
  excluding the doctor's number is not possible in the registry as it stands, so the builder
  either adds a filter option to the registry or accepts a dot for doctor messages (builder's
  call; prefer the filter if the registry supports a WHERE clause).
- Text sizes in px per section 83; dates through `window.DibyaDateTime`.
- Message text is rendered as text (`textContent`), never as HTML.

## 5. Part 2 - Tanya Dokter over the official number

### Flow

1. A patient sends a new question, or a follow-up in an existing thread.
2. The server sends template `tanya_dokter_baru` to `TANYA_WA_DOCTOR_PHONE`.
3. dr. Dibya long-presses that message, chooses **Balas**, types the answer, sends.
4. The Meta webhook receives it. `context.id` of the incoming message is the id of the message
   he replied to; that id is the `wa_message_id` of the outbound row, whose `ref_id` names the
   question.
5. The answer is saved exactly as a staff panel answer is, the patient is notified in the
   portal, and the doctor gets a short confirmation.

### Template (the user creates it in WhatsApp Manager, category Utility, language `id`)

Name `tanya_dokter_baru`, three body parameters:

```
Tanya Dokter dari {{1}} (kode {{2}}):
{{3}}

Balas pesan ini untuk menjawab. Jawaban akan diteruskan ke portal pasien.
```

- `{{1}}` patient name, `{{2}}` question id, `{{3}}` the text through `sanitizeParam(text, 600)`
  (line breaks become spaces: Meta refuses them in parameters). A longer text ends with
  " ... (lanjutan di panel staf)". A question or follow-up with a photo adds " [dengan foto]".
- Registered in `config/whatsapp-templates.js` as `tanya_dokter_baru`, params
  `['nama', 'kode', 'pertanyaan']`.
- Whether Meta approves this wording, and in which category, is not known until submitted.

### Sending

- Through `WhatsAppTemplateSender.send` (one row per purpose + ref, retry once on 429/5xx):
  - new question: `purpose 'tanya_dokter_baru'`, `ref_type 'patient_question'`,
    `ref_id = <questionId>`.
  - follow-up: same purpose, `ref_type 'question_reply'`, `ref_id = '<questionId>:r<replyId>'`
    (fits `VARCHAR(40)`).
- Fire and forget after the question or reply is saved: a send failure never fails the patient's
  request.
- Not sent through `PatientWhatsAppNotifier` (that gate is for patients: consent, pilot list).
- Switch: `TANYA_WA_NOTIFY_ENABLED=true` and Meta configured. Off → nothing is sent, as today.
- Removed: the Fonnte send in `patient-questions.js`, both `/whatsapp/webhook` routes in that
  file, and the use of `TANYA_WA_WEBHOOK_SECRET` and `STAFF_PANEL_URL` there.

### Receiving the answer

In `applyMessage`, before the patient branch: when `formatPhone(msg.from)` equals the formatted
`TANYA_WA_DOCTOR_PHONE`, the message is a doctor message. It is stored as an inbound row with
`purpose 'tanya_dokter_jawab'` and `body_text NULL` (the answer lives in `question_replies`),
gets no patient auto reply, and is handled as follows. Every reply to the doctor is free-form
text, which Meta allows because he has just written to the number.

| Doctor message | Result | Reply to the doctor |
|---|---|---|
| Text, `context.id` matches an outbound `tanya_dokter_baru` row | answer saved to that question | `Jawaban untuk <nama pasien> terkirim.` |
| Text without a matching context, but in the form `QSTxxxx: jawaban` and the question exists | answer saved (fallback) | same |
| Text, no context and no code | nothing saved | `Untuk menjawab, tekan lama pesan pertanyaannya lalu pilih Balas.` |
| Question is closed | nothing saved | `Pertanyaan ini sudah ditutup. Jawaban tidak dikirim.` |
| Not text (photo, voice) | nothing saved | `Hanya jawaban berupa teks yang dapat dikirim.` |
| Same Meta message id delivered twice | saved once (`INSERT IGNORE` on `wa_message_id`) | none the second time |
| STOP / BERHENTI / UNSUBSCRIBE | ignored for the doctor's number: no opt-out row, no consent change (otherwise the forward would stop with no way back in the panel) | `Untuk menjawab, tekan lama pesan pertanyaannya lalu pilih Balas.` |

Only one doctor answers Tanya Dokter (production, 19 Dec 2026: one `users` row with
`role = 'dokter'` and `is_available_for_qa = 1`; all 88 questions are assigned to it), so every
question is forwarded to the one phone. If a second Q&A doctor is ever added, only questions
assigned to `TANYA_WA_DOCTOR_USER_ID` may be forwarded; the builder adds that condition now.

Saving an answer = one shared function used by the staff panel route
(`POST /staff/:id/reply`) and the webhook, so both do the same: insert `question_replies`
(`sender_type 'doctor'`, sender = the question's `assigned_doctor_id`, else
`TANYA_WA_DOCTOR_USER_ID`; must be a `users` row with `role = 'dokter'`), set an `open`
question to `answered`, create the patient notification and whatever push the panel route
sends today. The panel route's behaviour must not change.

Security: the webhook already verifies Meta's signature (`verifySignature`). The sender number
comes from Meta's signed payload, not from anything the sender types.

### When the forward fails

- `GET /api/patient-questions/staff/forward-status` (staff token; doctor and finance manager
  only) → `{ enabled, config_problem, problems: [{ question_id, patient_name, at, reason }] }`.
  The rule compares questions with rows, so a forward that left no row at all (not configured,
  missing parameter, crash, a throw in the fire-and-forget call) is caught too. While the
  switch is on, a problem = a question of the last 7 days with status `open` (waiting for the
  doctor) whose newest patient message (the question, or the newest patient follow-up) is
  older than 5 minutes and has no outbound `tanya_dokter_baru` row with status `sent`,
  `delivered` or `read`. `reason` = the row's error when a row exists, else "tidak terkirim".
  `config_problem` is a text when the switch is on but the doctor phone is empty, Meta is not
  configured or the template is not registered; the card shows it first.
- Switch off → `enabled: false` and no card (a deliberate state).
- `scripts/shell/tanya-forward-alert.js` (pattern of `cost-estimate-alert.js`): a red Dashboard
  card "Tanya Dokter tidak terkirim ke WhatsApp dokter" with the list, shown only to the doctor
  and the finance manager, checked at boot and every 10 minutes.
- Delivery failures reported later by Meta already update the row to `failed` (`applyStatus`).

## 6. Constraints

- Follow CLAUDE.md: no hardcoded role names or ids, `getAuthToken()`, window exports for
  onclick handlers, px text sizes in injected cards, byte budgets of `index-adminlte.html`.
- A new delegable permission needs its `INSERT IGNORE INTO permissions` migration.
- Migration runs before the code is merged on the server (the inbox query selects
  `message_type`).
- Staff version bump: every `vNNN` reference; stage the release directory before the merge.
  No patient page changes, so no patient cache bump.
- Never create a test question on production without the user's OK: with the switch on it
  sends a real WhatsApp to dr. Dibya.

## 7. Rollout

1. User creates template `tanya_dokter_baru` in WhatsApp Manager and waits for approval.
2. Deploy with `TANYA_WA_NOTIFY_ENABLED=false` (Part 1 is live at once; the auto reply text
   changes at once).
3. After approval: set `TANYA_WA_NOTIFY_ENABLED=true`, `pm2 reload ... --update-env`.
4. Live check with the user's OK: Test Pasien asks a question → message on dr. Dibya's phone →
   he replies → answer in the portal thread, patient notification, confirmation on his phone.
   Then a patient follow-up → second message → second answer. Then one WhatsApp message from a
   patient number → appears in Pesan WhatsApp with the red dot.

Rollback: `TANYA_WA_NOTIFY_ENABLED=false` stops the forward. Older code ignores
`message_type` and the stored text.

## 8. Builder's calls (not asked of the user)

- Message text is cleared after 183 days (same period as the opname photos).
- The `QSTxxxx: jawaban` fallback is kept for a message sent without "Balas".
- Doctor messages are not shown in Pesan WhatsApp and their text is not stored twice.
- One template serves new questions and follow-ups.
- The alert is a Dashboard card, not a Telegram message.
- Auto reply and confirmation wording as written above.
- STOP from the doctor's number is ignored.
- The forward to the doctor takes one of the 250 daily recipient slots
  (`PatientWhatsAppNotifier.recipientsLast24h` counts every outbound phone). Accepted.
- Patients are told before they agree: the consent question in `public/scripts/wa-consent.js`
  gains the sentence "Balasan Anda ke nomor itu dapat dibaca staf klinik." This is a patient
  asset change, so the patient cache version is bumped after all (replaces "no patient cache
  bump" in section 6). CLAUDE.md section 76 ("reply text is never stored") is updated, and
  `WhatsAppWebhookService.test.js` with it.

## 9. Left to the builder

- File and function names beyond those given, the SQL, and the test layout.
- How the shared "save doctor answer" function is extracted from `patient-questions.js`.
- Unit tests: webhook (text, non-text, STOP, duplicate, doctor branch rows of the table above),
  inbox route (permission, paging, name matching), forward sender (ref ids, switch off),
  forward-status rule, migration test, sidebar/registry tests that already guard new menus.
- A scratch-DB check on the VPS if the queries are not trivial.

## 10. Not verified

- Meta's current price for a utility template message in Indonesia.
- Whether Meta approves the template wording as Utility.
- That `context.id` is present on a reply to a template message (documented behaviour for
  replies to business messages; to be confirmed in the live check).
