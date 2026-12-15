# WhatsApp Patient Notifications and Announcements — Design

Date: 2026-12-15. Status: draft, waiting for the user's approval.

## 1. Intent

Many patients do not see what the clinic sends them. Announcement #35
(11 Dec 2026) created 840 portal notifications, but push reached only about
70 devices. The user wants the clinic to reach the patient's WhatsApp for two
things only:

1. a short notice when something of hers changes (a reminder to open the portal);
2. clinic announcements sent directly to patients.

WhatsApp is **not** a chat channel. Nobody at the clinic reads replies.

## 2. Goals, non-goals, anti-goals

**Goals**

- Six personal notices go to WhatsApp as well as to the portal (section 5).
- Staff can choose, per announcement, to send it to WhatsApp too, and see the
  estimated cost before publishing.
- Only patients who agreed receive messages; a patient can stop at any time.
- Everything is off at deploy and opened by env switches, pilot list first.

**Non-goals**

- Chat, inbox, or any staff reply screen.
- Sending every portal notification to WhatsApp (community chat, polls, Tanya
  Dokter replies, pre-anamnesa reminder, direct chat stay portal-only).
- WhatsApp Channel (Saluran). May be added later; nothing here blocks it.
- Changing the old free-form senders (`sendAuto` callers in
  `routes/patient-questions.js`, `services/sunday-clinic/resume-export.js`).
- Reviving `janji_h1` and `kontrol_h3` (user decision 12 Dec 2026, CLAUDE.md §64).
  Their code and flags stay as they are, off.

**Anti-goals (failure even if it works)**

- Any clinical content in a WhatsApp message: no diagnosis, no document name,
  no lab or USG wording, no amount of money, no complaint. The message says
  that something is waiting in the portal, never what it is.
- A message to a patient who did not agree, or after she sent STOP.
- A WhatsApp failure that blocks or delays a clinic action (confirming a bill,
  publishing a document, changing queue status).
- The same notice sent twice.

## 3. Constraints

- Official Meta WhatsApp Cloud API only, one dedicated number that is not
  registered in any WhatsApp app. The user reported on 15 Dec 2026 that the
  API token is ready. The token must be a permanent System User token; a
  temporary token from the API Setup page stops after about 24 hours.
- Outside a 24-hour window opened by the patient, only approved templates can
  be sent. Each notice type needs its own approved template.
- Meta decides the template category. A text we submit as Utility can be
  re-labelled Marketing (higher price, per-user marketing limit, error 131049).
- An unverified business portfolio can message 250 different recipients per
  24 hours. Business verification was not finished as of 10 Nov 2026.
- Prices (third-party sources, need verification in WhatsApp Manager): Utility
  about Rp357, Marketing about Rp586 per delivered message, plus PPN.
- Secrets live only in the VPS `.env`. They are never pasted in chat, never
  logged, never committed.
- Project rules: migration from a file only (no runtime `CREATE TABLE`), byte
  budgets of `index-adminlte.html` and `patient-menu-shell.js` (new markup goes
  into modules), every new patient route in `security/patientRouteAccess.js`,
  patient endpoints send no-cache headers, dates in WIB.

## 4. Approaches

| | Approach | Trade-off |
|---|---|---|
| **A (chosen)** | Meta Cloud API, dedicated system-only number, templates | Paid per message; templates need approval; needs business verification for more than 250 recipients a day. Reuses the foundation already in the repo. Reaches patients who never saved the clinic's number. |
| B | A plus a WhatsApp Channel for announcements | Announcements free, but only followers see them and the channel is public. Can be added later. |
| C | Unofficial gateway (Fonnte and similar) | Cheap and free text, but against WhatsApp's terms; a bulk send can get the number banned; not fit for patient data. Rejected. |

The user picked the Cloud API (asked "which WhatsApp", then obtained the API
token). Reason for A: it is the only way that is both allowed and able to reach
a patient who does not follow or save anything.

## 5. What is sent

### 5.1 Personal notices

Each is sent together with the existing portal notification, from the same
place in the code, after the database change is committed.

| Purpose key | When | Existing trigger | Idempotency ref |
|---|---|---|---|
| `antrian_dekat` | "Antrian Anda Sudah Dekat" | `services/sunday-clinic/queue.js` (`processQueueReminderNotifications`) | date + session + slot + patient (same key as the portal reminder) |
| `tagihan_terbit` | a main or additional bill is sent to the portal (confirm, or first print for old bills) | billing confirm / first-print notify | bill kind + bill id |
| `dokumen_baru` | a document is published to the patient (USG, lab, resume) | document publish notify sites | patient + WIB date (at most one per day, see below) |
| `jadwal_batal` | the clinic cancels a whole practice date (`cancel-date` only) | `routes/booking-settings.js` cancel-date | appointment id |
| `konfirmasi_hadir` | she has not confirmed attendance on the practice day (07:00 WIB) | the selection query of the existing job `runJanjiBelumKonfirmasi`, sent through the new notifier | appointment id |
| `booking_hangus` | booking expired at 14:00 | `appointmentScheduler.js` expiry cron | appointment id |

Rules:

- `dokumen_baru` is limited to one WhatsApp message per patient per day. Several
  USG photos of one visit must not produce several messages.
- `konfirmasi_hadir` is a NEW template sent through the notifier, so it
  follows consent, the pilot list, the daily limit and the section 6 number.
  The old template `janji_belum_konfirmasi` (full name, time, booking phone
  snapshot, no consent check) is not used; its job no longer sends it. The
  flag `WA_REMINDER_JANJI_ENABLED` stays off and keeps controlling `janji_h1`
  only. **Open point for the user, see section 11.**
- Cancelling ONE booking (`force-cancel`, staff cancels in
  `routes/sunday-appointments.js`) sends no WhatsApp template: the reason
  differs per case and the portal notification already carries it. The old
  free-form send inside `force-cancel` (`WA_API_URL`) is left as it is.
- `tagihan_terbit` is sent once per bill. A later re-notification of the same
  bill (approved changes) stays portal-only.
- `dokumen_baru` covers documents of every visit location, hospital visits
  included, so its text does not name Klinik Privat.
- Walk-in bookings get `tagihan_terbit` and `dokumen_baru` only (they have no
  queue reminder, confirmation or expiry today).
- A patient who turned off the queue reminder in the portal gets no
  `antrian_dekat` on WhatsApp either.

### 5.2 Template texts (Indonesian, to submit as Utility)

`{{1}}` is always the patient's first name. Every template has one URL button
"Buka Portal" to `https://sisiwanita.id/`. Footer: "Balas STOP untuk berhenti."

- `antrian_dekat`: "Halo {{1}}, giliran Anda di Klinik Privat dr. Dibya sudah dekat. Mohon bersiap menuju klinik. Lihat antrian di portal SISIwanita."
- `tagihan_terbit`: "Halo {{1}}, tagihan kunjungan Anda di Klinik Privat dr. Dibya sudah tersedia. Silakan buka portal SISIwanita untuk melihat dan membayar."
- `dokumen_baru`: "Halo {{1}}, ada dokumen baru untuk Anda dari dr. Dibya. Silakan buka portal SISIwanita untuk melihatnya."
- `jadwal_batal`: "Halo {{1}}, mohon maaf, jadwal praktik Klinik Privat dr. Dibya pada {{2}} dibatalkan, sehingga booking Anda ikut batal. Silakan booking ulang di portal SISIwanita."
- `booking_hangus`: "Halo {{1}}, booking Anda pada {{2}} hangus karena kehadiran belum dikonfirmasi sampai pukul 14.00. Silakan booking ulang di portal SISIwanita."
- `konfirmasi_hadir`: "Halo {{1}}, mohon konfirmasi kehadiran Anda hari ini di Klinik Privat dr. Dibya sebelum pukul 14.00 melalui portal SISIwanita. Booking yang belum dikonfirmasi akan hangus."

### 5.3 Announcements

- The staff announcement form gets a tick "Kirim juga ke WhatsApp" (patient
  announcements only, default off). When ticked the form shows: number of
  patients who agreed, estimated cost (recipients × price from env
  `WA_PRICE_MARKETING_IDR`, default 586, plus 11%), and how many days the send
  takes under the daily limit. Publishing asks for one confirmation that
  repeats those three numbers.
- Template `pengumuman_klinik` (expected category: Marketing):
  "Halo {{1}}, ada pengumuman baru dari Klinik Privat dr. Dibya: {{2}}. Baca selengkapnya di portal SISIwanita."
  `{{2}}` is the announcement title, single line, at most 100 characters. The
  body of the announcement is never sent.
- Sending runs in the background, one message per second, in order of patient
  id. It never delays the publish response.
- Daily limit: env `WA_DAILY_RECIPIENT_LIMIT` (default 250), counted as
  distinct recipients in the last 24 hours. `WA_DAILY_PERSONAL_RESERVE`
  (default 100) is kept for personal notices: an announcement send stops for
  the day at limit minus reserve and continues the next day at 09:00 WIB until
  done. A personal notice that meets the full limit is not sent and is
  recorded as `skipped` with reason `daily_limit` (the portal notification
  still exists). No announcement message is sent between
  20:00 and 08:00 WIB.
- The announcement list shows per announcement: queued, sent, failed.
- The tick exists only when an announcement is created (today only creation
  notifies patients). An announcement that is deactivated or deleted, or
  whose title is changed, before its send finished stops sending the rest.
  Other edits do not stop it.

## 6. Consent and stopping

- New columns on `patients`: `wa_consent` (`NULL` not asked, `1` yes, `0` no),
  `wa_consent_at`, `wa_consent_source` (`booking`, `profile`, `prompt`).
- The patient is asked in three places, same wording:
  "Kirim pengingat dan pengumuman klinik ke WhatsApp saya (08xx…)? Pesan hanya pemberitahuan singkat, tanpa data medis."
  1. Booking step (a tick, shown until she has answered once).
  2. Profil → Pengaturan Notifikasi (a switch she can change any time; this
     also makes that modal save to the server for this one setting).
  3. A one-time prompt on Beranda for a logged-in patient with `wa_consent`
     `NULL`, answer Ya / Tidak; "Tidak" is stored and it is not asked again.
- The tick is never pre-selected. Registration before this feature does not
  count as consent.
- Number used: `COALESCE(NULLIF(patients.whatsapp,''), patients.phone)`,
  normalised by the existing `formatPhoneNumber`. No valid number = not sent.
- STOP / BERHENTI / UNSUBSCRIBE (any case) in a reply writes `wa_opt_outs` and
  sets `wa_consent = 0` for patients with that number. She can turn it on
  again only from the profile switch, which also removes the `wa_opt_outs` row.
- Any other reply gets one automatic text, at most once per number per 24
  hours: "Nomor ini hanya untuk pemberitahuan otomatis dan tidak dipantau. Silakan gunakan portal SISIwanita."
  The reply text is not stored: the webhook service, which stores it today,
  is changed. `UNSUBSCRIBE` is added to its stop words.

## 7. How it is built (decided parts)

- **Reuse, with changes:** `WhatsAppTemplateSender.send` (idempotent on
  `wa_messages` UNIQUE (purpose, ref_id), opt-out check, status update), the
  template registry `config/whatsapp-templates.js`, the webhook at
  `/api/whatsapp/webhook` + `WhatsAppWebhookService` (HMAC with
  `WHATSAPP_CLOUD_APP_SECRET`). Changes the builder may make to them:
  a migration adding the statuses `queued` and `skipped` to `wa_messages`;
  the sender learns to send a row that is already `queued` and to retry;
  `sendViaMetaCloud` returns Meta's error code and the HTTP status.
- **New service** `services/PatientWhatsAppNotifier.js`:
  `notify({ patientId, purpose, refId, values })`. It checks the gates
  (section 8), consent, the daily limit, then calls the template sender. It
  never throws and is never awaited inside a transaction or a payment callback.
- The six call sites call the notifier explicitly next to their existing
  `createPatientNotification` call. `createPatientNotification` itself is not
  changed (it has about 25 callers, most must stay portal-only).
- **Announcement queue:** new table `wa_broadcasts` (announcement id, status,
  totals) and its recipients as `wa_messages` rows with purpose
  `pengumuman_klinik`, ref `<announcementId>:<patientId>`, status `queued`.
  A scheduler tick sends queued rows within the limit and the allowed hours.
  After a restart the tick continues from the rows still `queued`.
- **Failures:** a failed send is marked `failed` with Meta's error code and is
  not retried automatically, except HTTP 429 / 5xx, retried once after 60 s.
  Error 131049 (per-user marketing limit) and "not a WhatsApp number" are final.
- **Delivery status** from the webhook updates `wa_messages` as today.

## 8. Switches (all off at deploy)

| Env | Meaning |
|---|---|
| `WA_NOTIFY_LIVE=true` | personal notices on |
| `WA_NOTIFY_PATIENTS` | comma-separated patient ids for the pilot; empty = everyone who agreed |
| `WA_NOTIFY_PURPOSES` | optional comma list to limit which of the six are on (a template not yet approved stays off) |
| `WA_ANNOUNCE_LIVE=true` | the announcement tick is shown and works |
| `WA_DAILY_RECIPIENT_LIMIT` | default 250 |
| `WA_DAILY_PERSONAL_RESERVE` | default 100 |
| `WA_PRICE_MARKETING_IDR` | default 586 |

Existing and required: `WA_PROVIDER=meta`, `WHATSAPP_CLOUD_ENABLED=true`,
`WHATSAPP_CLOUD_ACCESS_TOKEN`, `WHATSAPP_CLOUD_PHONE_NUMBER_ID`,
`WHATSAPP_CLOUD_VERIFY_TOKEN`, `WHATSAPP_CLOUD_APP_SECRET`,
`WHATSAPP_CLOUD_API_VERSION` (optional). Change = env + `pm2 reload ... --update-env`.

The consent question is shown as soon as the code is deployed, before any
switch is on, so that patients have answered by the time sending starts.

## 9. The user's own steps (outside the code)

1. Put the token and the phone number id into the VPS `.env` (the two empty
   variables above), plus the app secret and a verify token of her choosing.
2. In Meta: set the webhook URL to the existing webhook route and subscribe to
   `messages`.
3. Submit the seven new templates (six personal, one announcement; texts in section 5) and wait for approval.
4. Finish business verification to lift the 250-recipient limit.
5. Send the existing smoke test to her own number:
   `node scripts/whatsapp-send-test-template.js <nomor> <template>`.

## 10. Testing

- Unit tests: notifier gates, consent, opt-out, daily limit and priority,
  one-per-day rule of `dokumen_baru`, idempotency, never-throws, queue resume
  after restart, quiet hours, cost estimate, STOP handling, auto-reply limit.
- `patientRouteAccess.test.js` covers the new consent route.
- Full unit suite on base and head before deploy.
- Live pilot: `WA_NOTIFY_PATIENTS=P2026669` with the user's own number on the
  test patient; each of the six notices triggered once and checked on the
  phone and in `wa_messages`; then one test announcement to the pilot list.

## 11. Open points

1. **`konfirmasi_hadir`:** it is close to the booking reminders the user
   removed on 12 Dec 2026. It is included because an unconfirmed booking
   expires at 14:00 and push reaches few patients. If the user says no, it and
   `booking_hangus` are dropped together or `booking_hangus` stays alone.
2. Whether Meta keeps the five personal templates as Utility is known only
   after submission. A template re-labelled Marketing stays off
   (`WA_NOTIFY_PURPOSES`) until the user decides.
3. Real prices and the current daily limit must be read in WhatsApp Manager.

## 12. Left to the builder

- Exact call-site lines, column types, index names, file names of the
  migration and the portal modules.
- Where the announcement counts are drawn on the staff page.
- Version bumps for staff and patient assets.
