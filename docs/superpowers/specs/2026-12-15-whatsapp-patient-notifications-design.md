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

- Three personal notices go to WhatsApp as well as to the portal (section 5).
- Staff can choose, per announcement, to send it to WhatsApp too, and see the
  estimated cost before publishing.
- Only patients who agreed receive messages; a patient can stop at any time.
- An unconfirmed booking expires at the clinic start time of its practice
  date instead of the fixed 14:00 (section 5.4).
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

User decision 15 Dec 2026: only these three. "Antrian sudah dekat", new
document and expired booking are NOT sent to WhatsApp (portal only).

Each is sent together with the existing portal notification, from the same
place in the code, after the database change is committed.

| Purpose key | When | Existing trigger | Idempotency ref |
|---|---|---|---|
| `tagihan_terbit` | a main or additional bill is sent to the portal (confirm, or first print for old bills) | billing confirm / first-print notify | bill kind + bill id |
| `jadwal_batal` | the clinic cancels a whole practice date (`cancel-date` only) | `routes/booking-settings.js` cancel-date | appointment id |
| `konfirmasi_hadir` | 18:00 WIB the day before practice, when the confirmation pop up opens, for every booking still `pending_confirmation` | next to `enablePracticeConfirmationPopup` (previous day 18:00) in `appointmentScheduler.js`, sent through the new notifier | appointment id |

Rules:

- `konfirmasi_hadir` is sent once, the evening before; there is no second
  message on the practice day. It is not sent for a practice date that is
  disabled.
- `konfirmasi_hadir` is a NEW template sent through the notifier, so it
  follows consent, the pilot list, the daily limit and the section 6 number.
  The old template `janji_belum_konfirmasi` (full name, time, booking phone
  snapshot, no consent check) is not used; its job no longer sends it. The
  flag `WA_REMINDER_JANJI_ENABLED` stays off and keeps controlling `janji_h1`
  only. The user approved this notice on 15 Dec 2026; it replaces, for this
  one notice, the 12 Dec 2026 decision against WhatsApp booking reminders.
- Cancelling ONE booking (`force-cancel`, staff cancels in
  `routes/sunday-appointments.js`) sends no WhatsApp template: the reason
  differs per case and the portal notification already carries it. The old
  free-form send inside `force-cancel` (`WA_API_URL`) is left as it is.
- `tagihan_terbit` is sent once per bill. A later re-notification of the same
  bill (approved changes) stays portal-only.
- Walk-in bookings get `tagihan_terbit` only (they have no confirmation, and
  `cancel-date` is portal bookings only).

### 5.2 Template texts (Indonesian, to submit as Utility)

`{{1}}` is always the patient's first name. Every template has one URL button
"Buka Portal" to `https://sisiwanita.id/`. Footer: "Balas STOP untuk berhenti."

- `tagihan_terbit`: "Halo {{1}}, tagihan kunjungan Anda di Klinik Privat dr. Dibya sudah tersedia. Silakan buka portal Sisiwanita untuk melihat dan membayar."
- `jadwal_batal`: "Halo {{1}}, mohon maaf, jadwal praktik Klinik Privat dr. Dibya pada {{2}} dibatalkan, sehingga booking Anda ikut batal. Silakan booking ulang di portal Sisiwanita."
- `konfirmasi_hadir` (text given by the user, 15 Dec 2026): "Halo {{1}}, mohon konfirmasi kehadiran Anda besok di Klinik Privat dr. Dibya sebelum {{2}} melalui portal Sisiwanita. Booking yang belum dikonfirmasi akan hangus."
  `{{2}}` = "pukul HH.MM": the clinic start time of that practice date (section 5.4), the same moment the booking expires.
- The portal is written "Sisiwanita" in every WhatsApp text (user decision 15 Dec 2026).

### 5.3 Announcements

- The staff announcement form gets a tick "Kirim juga ke WhatsApp" (patient
  announcements only, default off). When ticked the form shows: number of
  patients who agreed, estimated cost (recipients × price from env
  `WA_PRICE_MARKETING_IDR`, default 586, plus 11%), and how many days the send
  takes under the daily limit. Publishing asks for one confirmation that
  repeats those three numbers.
- Template `pengumuman_klinik` (expected category: Marketing):
  "Halo {{1}}, ada pengumuman baru dari Klinik Privat dr. Dibya: {{2}}. Baca selengkapnya di portal Sisiwanita."
  `{{2}}` is the announcement title, single line, at most 100 characters. The
  body of the announcement is never sent.
- Sending runs in the background, one message per second, in order of patient
  id. It never delays the publish response.
- Daily limit: env `WA_DAILY_RECIPIENT_LIMIT` (default 250), counted as
  distinct recipients in the last 24 hours. `WA_DAILY_PERSONAL_RESERVE`
  (default 100) is kept for personal notices: an announcement send stops for
  the day at limit minus reserve and continues, inside the allowed hours, as
  soon as the 24-hour count allows, until done. A personal notice that meets the full limit is not sent and is
  recorded as `skipped` with reason `daily_limit` (the portal notification
  still exists). No announcement message is sent between
  20:00 and 08:00 WIB.
- The announcement list shows per announcement: queued, sent, failed.
- The tick exists only when an announcement is created (today only creation
  notifies patients). An announcement that is deactivated or deleted, or
  whose title is changed, before its send finished stops sending the rest.
  Other edits do not stop it.

### 5.4 Expiry at clinic start (changes existing behaviour)

User decision 15 Dec 2026. This replaces the fixed 14:00 WIB everywhere it is
used for attendance confirmation.

- **Clinic start time of a date** = the earliest start time among the booking
  sessions configured for that date, read from the session settings at the
  moment it is needed (never cached, never stored on the booking). Example:
  Saturday first session 13.00 → 13.00; Sunday 09.00 → 09.00; if staff change
  the start to 08.00, the same day's bookings expire at 08.00. If no start
  time can be read for a date, 14:00 is used.
- **Expiry:** a `pending_confirmation` booking of today is cancelled by the
  system once the clinic start time has passed. The job runs every minute
  instead of once at 14:00. A patient in a later session of the same day
  follows the same moment (start of the first session).
- **"Datang" in the portal** (both confirm routes) is accepted only before the
  clinic start time of the booking's date.
- **Same-day booking:** before the clinic start time it is created
  `pending_confirmation` with the pop up enabled at once, as today. At or after
  the clinic start time it is accepted and created `confirmed` directly (user
  decision: no confirmation step, no expiry). It is no longer refused.
- **Texts:** every patient-facing "14:00" / "14.00" about confirmation shows
  the clinic start time of that date instead: booking success message, the
  policy line in `public/scripts/clinic-booking-policy.js`, the expiry
  notification, the cancellation reason. The new cancellation reason is
  "Tidak konfirmasi kehadiran sebelum klinik mulai"; the two old reason
  strings stay recognised (staff list, re-activation of an expired booking).
- Staff re-activation of an expired booking and the walk-in rules do not change.
- The pop up still opens at 18:00 the day before and at 07:00 on the day.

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
  hours: "Nomor ini hanya untuk pemberitahuan otomatis dan tidak dipantau. Silakan gunakan portal Sisiwanita."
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
- The call sites of the three notices call the notifier explicitly next to their existing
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
| `WA_NOTIFY_PATIENTS` | comma-separated patient ids for the pilot; empty = everyone who agreed. It limits announcements too |
| `WA_NOTIFY_PURPOSES` | optional comma list to limit which of the three are on (a template not yet approved stays off) |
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
3. Submit the four new templates (three personal, one announcement; texts in section 5) and wait for approval.
4. Finish business verification to lift the 250-recipient limit.
5. Send the existing smoke test to her own number:
   `node scripts/whatsapp-send-test-template.js <nomor> <template>`.

## 10. Testing

- Unit tests: notifier gates, consent, opt-out, daily limit and priority,
  one WhatsApp per bill, idempotency, never-throws, queue resume
  after restart, quiet hours, cost estimate, STOP handling, auto-reply limit.
- Expiry at clinic start: start time per weekday, changed start time, missing
  settings (14:00), confirm refused after start, same-day booking before and
  after start, later-session patient, disabled practice date not expired.
- `patientRouteAccess.test.js` covers the new consent route.
- Full unit suite on base and head before deploy.
- Live pilot: `WA_NOTIFY_PATIENTS=P2026669` with the user's own number on the
  test patient; each of the three notices triggered once and checked on the
  phone and in `wa_messages`; then one test announcement to the pilot list.

## 11. Open points

1. Whether Meta keeps the three personal templates as Utility is known only
   after submission. A template re-labelled Marketing stays off
   (`WA_NOTIFY_PURPOSES`) until the user decides.
2. Real prices and the current daily limit must be read in WhatsApp Manager.

## 12. Left to the builder

- Exact call-site lines, column types, index names, file names of the
  migration and the portal modules.
- Where the announcement counts are drawn on the staff page.
- Version bumps for staff and patient assets.
