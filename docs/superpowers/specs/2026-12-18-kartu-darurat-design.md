# Kartu Darurat (Patient Emergency Card) — Design

Date: 2026-12-18. Status: approved by dr. Dibya on 2026-12-18 (decisions at the end). Mockup: `docs/design/kartu-darurat-contoh.html`.

## Why

A patient who goes to an emergency room (also at RSUD Gambiran, RSIA Melinda or RS Bhayangkara) is seen
by a midwife or doctor on duty who cannot read the Klinik Privat record. The patient is frightened, the husband does
not know the HPL, and a previous caesarean or a drug allergy is missed. The clinic already holds all of
this. The card puts it on one screen that the patient shows, with no typing.

## Goals

- One portal page, `public/kartu-darurat.html`, that shows the patient's medical summary from data the
  clinic already recorded. The patient enters nothing.
- A QR code the patient chooses to show. The midwife or doctor on duty scans it and reads the same card, without a login.
- Every line shows where it comes from and its date, so old data is never read as current.

## Non-goals

- No new clinical data entry by the patient or by staff. No new field in the ERM forms.
- No symptom triage (that is the separate "Cek Gejala" idea, not designed here).
- No offline storage of medical data in the service worker cache.
- No Android native app screen.

## Anti-goals (a failure even if it works)

- A line that looks certain but is old or guessed.
- "Tidak ada alergi" shown when the truth is that nobody asked. Empty is "Belum tercatat", never "Tidak ada".
- A link that still opens medical data days later, or that someone other than the patient can create.

## Approaches

1. **Live page built from the record on every open (chosen).** The server reads the finalized records
   when the page is opened. Always as fresh as the record, no copy to keep in sync, and a correction by
   staff shows at once. Cost: needs a connection.
2. **Snapshot written when a visit is finalized (PDF or stored JSON).** Works as a file, but a copy goes
   stale (a pregnancy that ended, an allergy added later) and every writer of the record would have to
   refresh it. Dropped: it is the anti-goal.
3. **Card the patient fills in herself.** No dependency on the record, but it is the typing the idea was
   meant to remove, and its content is unverified. Dropped.

For no signal in an emergency, approach 1 gets one addition: "Simpan sebagai gambar" saves the card as an
image on the patient's own phone, with the date printed on it and without the QR code. (Kept by dr. Dibya, 18 Dec 2026.)

## What the card shows

Order is fixed: what changes the first decision in an emergency room comes first.

| Block | Lines | Source |
|---|---|---|
| Identity | name, date of birth and age, patient id | `patients` |
| Headline, pregnant | usia kehamilan today (WIB), HPL, G P A | ongoing `pregnancies` row via `services/CurrentPregnancy.js` (`loadCurrentPregnancies`, `datingOf`); G/P/A from the pregnancy totals |
| Headline, not pregnant | newest diagnosis and its date | newest finalized record |
| Warnings (red outline, "Baca dulu") | drug allergy; operations (caesarean count, year, indication; other operations done); twins when present | allergy as `services/PreAnamnesaKnown.js` reads it (newest anamnesa, then `patients.allergy`); caesarean and twins from `pregnancies` and the newest USG |
| Pregnancy | number of fetuses, presentation, placenta, amniotic fluid, last blood pressure and weight | newest USG and physical examination of the ongoing pregnancy, same reading rules as `services/PregnancyTrackerDetails.js` |
| Gyn and promil | last operation and date, hari pertama haid terakhir, medicines of the newest visit | surgery schedule, newest gyn anamnesa, newest therapy |
| General | blood group and rhesus, medicines of the newest visit, diseases in the history | newest anamnesa (blood group also from the intake form), newest therapy |
| Footer | "Data dari kunjungan terakhir <date>, Klinik Privat" and the treating doctor | newest finalized Klinik Privat record |

Rules:

- Only finalized or amended records of Klinik Privat visits (`visit_location = 'klinik_private'`).
  Hospital visits are not read. The surgery schedule is still read for operations that took place (status `confirmed`, date before today; see Changes during the build).
- `medical_records` is always filtered by `patient_id` as well as `mr_id`.
- Each line carries the date of the record that last stated it (not the date of the event).
- "Data lama" marks only lines that change over time (blood pressure, weight, USG findings, medicines,
  headline diagnosis) when their record is older than 6 months. Allergy, operations, blood group and
  disease history are never marked old.
- Pregnant = an ongoing `pregnancies` row. A pregnancy that ended is never dated from HPHT.
- Words come from the form labels (`constants/usgLabels.js`), as the resume medis does (CLAUDE.md §74).
- The card never shows billing, phone number, address, NIK or saldo.
- Field numbers run 1, 2, 3 … in order on each card (no gaps). They are for pointing at a line, not a
  fixed code.

Empty and "none" (my calls, chosen so the card never claims more than the record):

- **Alergi obat** is always printed. A stored value of `-`, empty or missing is "Belum tercatat" with
  "Tanyakan langsung ke pasien". "Tidak ada (dicatat <date>)" only when the stored text itself says so
  (for example "tidak ada", "tidak"). Anything else is printed as written.
- **Riwayat operasi** is always printed. It lists caesareans from the `pregnancies` rows (count, year,
  indication) and operations in the surgery schedule with status `confirmed` and a date before today; a planned, cancelled
  or future operation is never shown. With nothing found the text is "Tidak ada yang tercatat di klinik",
  never "Tidak ada".
- **Kembar** is printed in the warning block only when the USG says `multiple`. `single` is shown as
  "Tunggal" in the grid only when that USG has measurements (the form pre-selects it).
- Every other line with no data is left out, except Golongan darah, which shows "Belum tercatat".
- There is no "routine medicines" field in the record, so the card shows "Obat dari kunjungan terakhir"
  (therapy of the newest visit) instead. Disease history comes from the anamnesa history fields.

## The QR code

- Button "Tunjukkan ke bidan/dokter jaga" (sheet title "Kode untuk bidan/dokter jaga"). It creates a link `https://sisiwanita.id/kartu.html#<token>` (the code sits in the address fragment, see Changes during the build) and shows it
  as a QR code. Only the logged-in patient can create it.
- Token: 32 random bytes. Only its SHA-256 is stored (new table `emergency_card_links`: patient id, token
  hash, created, expires, revoked, open count, last opened). One active link per patient; a new one
  revokes the old one.
- Valid 6 hours. "Cabut akses" ends it at once.
- The public page shows identity (name, date of birth) and the card only. No resume medis text.
  It is read-only, `noindex`, `no-store`, rate limited per token and per IP, and answers the same 404 for
  a wrong, expired or revoked token.
- The patient sees "Dibuka 2 kali, terakhir 01.14". No push or WhatsApp is sent.
- The public route is outside the patient token guard, like `GET /api/patient-documents/share/:token`.

## API

- `GET /api/patient/emergency-card` → the card (no-store).
- `POST /api/patient/emergency-card/link` → creates the link. `DELETE` on the same address revokes it.
- `POST /api/emergency-card/open` `{token}` → public view (the code is sent in the body, never in an address).
- Patient routes go into `security/patientRouteAccess.js`; `PortalApiAddresses.test.js` must stay green.

## Visual design ("European medicine")

Same family as the invoice (design B, `utils/invoice-layout.js`), so the portal's documents look like one
set. The reference is the European Health Insurance Card and the German Mutterpass: a white document,
thin rules, a numbered field on every line, one accent colour.

- **Colour:** paper `#ffffff` on the portal background `#f7f7f4`; ink `#111111`; label grey `#6e6e6e`;
  rule `#e3e3e3`; accent green `#1f6f64` (left strip, as on the invoice); signal red `#8a2f2f` only for
  the warning block.
- **Type:** Barlow Semi Condensed (500, 600) for values and headings. It comes from the DIN signage
  tradition, and a condensed face lets a long clinical value stay large on a phone. Inter (portal body
  face) for labels at 11px. Numbers are tabular.
- **Field numbers:** every line has a small number (1, 2, 3 …) as on the EHIC, so the midwife or doctor on duty and
  the patient can point to "nomor 6".
- **Layout:** left aligned, a 6px green strip on the left edge, heading "Kartu darurat." then identity,
  headline, warning block, two-column field grid, footer with the source. No cards inside the card, no
  shadows, radius 0 on the document, 10px on buttons only.
- **Motion:** none, except the QR sheet sliding up when the patient asks for it.
- Pinch-zoom lock and no dr. Dibya logo, as every page in `public/` (`WebHardeningPlan.test.js`,
  `PatientPortalNoDibyaLogo.test.js`).

## Where the patient finds it

A line on Beranda ("Kartu darurat") and an item in the Dokumen sheet. Markup lives in a module, not in
`patient-menu-shell.js` (byte budget).

## Rollout

Gate `EMERGENCY_CARD_LIVE=true` and pilot list `EMERGENCY_CARD_PATIENTS` (empty = everyone), off at
deploy. With the gate off (or the patient outside the pilot list) the public link answers 404 too, so
turning the gate off is the rollback. Review and demo accounts cannot create a link. One migration (`emergency_card_links`) before the code. Patient cache version bump.

## Tests

Unit: card builder (states of a warning line, old-data mark, ended pregnancy, no record at all), link
service (expiry, revoke, one active link, hash only), route access. Scratch-DB script on the VPS as the
other features. Browser check: save, close, open again as the patient in a fresh session (CLAUDE.md §9).

## Left to the builder

File and function names, the QR library (must render on the device, no third-party request with the
token), exact rate limits, the image export method.

## Decisions by dr. Dibya (18 December 2026)

1. The public page shows the card only, no resume medis text.
2. The QR link is valid 6 hours.
3. "Simpan sebagai gambar" stays in the first version.
4. Data comes from Klinik Privat visits only.
5. Wording: "Tunjukkan ke bidan/dokter jaga", "Kode untuk bidan/dokter jaga".

## Changes during the build (approved by dr. Dibya, 18 December 2026)

- **Link address.** `https://sisiwanita.id/kartu.html#<token>` with `POST /api/emergency-card/open {token}`,
  instead of `/kartu/<token>` with `GET /api/emergency-card/:token`. A fragment is never sent to a
  server, so the code cannot end up in an nginx log, a proxy log or a Referer header. The page removes
  the fragment from the address as soon as it has read it.
- **Operations from the schedule.** Approved on 18 Dec on a wrong statement by the builder ("the table
  has no done status"). The branch review found that `surgery_schedules.status` does have `completed`
  (set by staff and by the RSIA Melinda import). Corrected the same day: the card lists rows marked
  `completed` (dated today or earlier) as fact, source "Jadwal operasi, selesai <date>". Rows still
  `confirmed` with a date before today stay on the card, as approved, but with "(belum ditandai
  selesai)" after the name and the source "Menurut jadwal operasi <date>". Whether those unclosed rows
  should stay is open for dr. Dibya.

Fixes after the branch review (18 December 2026):

- A caesarean found only in the schedule (pregnancy not closed yet) is printed in "Riwayat operasi"; one
  already in the pregnancy history (ended within 14 days of it) is not repeated.
- "Obat dari kunjungan terakhir" = medicines prescribed through billing (name and cara pakai), then the
  typed therapy text.
- Allergy, blood group and disease history left blank or `-` at the newest visit are taken from the
  newest earlier Klinik Privat anamnesa that has them, with that visit's date.
- Blood group also comes from the intake form (as the first design said), printed with "Menurut pasien,
  formulir identitas <date>"; "Tidak tahu" is not a blood group.
- The pre-visit form lock never redirects `/kartu-darurat.html`.
- A server failure on the public page is a 503 "Kartu belum dapat dibuka. Coba lagi." with a retry
  button, not "Kode tidak berlaku".

Calls made by the builder (not asked):

- Dokumen sheet item and the Beranda line appear only when the server says the card is available for
  the patient. While the gate is off or in pilot, other patients see nothing.
- The QR picture is not shown again after the patient leaves the code sheet (only a hash of the code is
  stored). The card then shows "Kode Anda masih aktif" with the expiry time, the number of openings and
  "Cabut akses sekarang". "Tunjukkan ke bidan/dokter jaga" makes a new code and ends the old one.
- Placenta previa found on USG is printed in "Baca dulu". "Haid terakhir" and "Hari siklus" are printed
  only when the HPHT is 0 to 45 days old.
- Times are printed in WIB with the letters "WIB".
- A failing surgery-schedule query fails the whole card (error with "Coba lagi") instead of printing
  "Tidak ada yang tercatat di klinik", which would be a false statement.

## Not verified

How many patients have blood group and allergy recorded (no database in the design session). If few do,
"Belum tercatat" will be common until the anamnesa is filled in.
