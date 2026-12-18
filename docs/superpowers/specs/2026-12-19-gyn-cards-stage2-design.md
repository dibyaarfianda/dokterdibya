# Kesehatan Saya, Stage 2: Cervical Screening, KB (IUD + Implant) and HPV Vaccine

Status: built on branch claude/gynecology-cards-non-pregnant-f1268d (19 December 2026; plan docs/superpowers/plans/2026-12-19-gyn-cards-stage2.md, CLAUDE.md section 91), not yet deployed; schedule unapproved (HEALTH_SCHEDULE_APPROVED false), reminders off. Written as a draft on 19 December 2026. The design summary was approved by the user ("ok") on 19 December 2026; this document writes it out. Builder-check questions answered by the user the same day: the staff card also sits in the obstetri anamnesa; confirming a patient entry and voiding are dokter/bidan only (both "A").
Stage 1: `docs/superpowers/specs/2026-12-19-gyn-cards-stage1-design.md` (CLAUDE.md section 89). Its cross-stage decisions (section 2 there) bind this stage.

## 1. Intent

A non-pregnant patient should know, without asking, when her next cervical screening is due, when her IUD needs its yearly check, when her IUD or implant must be replaced, and when her next HPV vaccine dose is due. Today the clinic cannot tell her: the forms hold no dates for any of these.

The work therefore has two halves:

1. **Recording.** Staff record dated events at the visit; the patient may add events from outside the clinic.
2. **Showing and reminding.** Three new cards on Kesehatan Saya (and lines on Beranda), plus one portal reminder about a month before each due date.

## 2. What exists today (checked on production 19 Dec 2026)

- Gyn anamnesa (`gyn_repro`, `gyn_special`): "Skrining Mulut Rahim" is three checkboxes (IVA, Pap Smear, Kolposkopi) and a free-text result, **no date**. 13 anamnesa records have a box ticked.
- "Riwayat KB": `metode_kb` select (tidak_pernah, pil, suntik_1bln, suntik_3bln, implant, iud, kondom, steril), **no insertion date, no IUD type**. 23 records say `iud`, 4 `implant`.
- No HPV vaccine field anywhere.
- Tariffs exist and bills are dated: Papsmear, IVA, Pasang / Lepas / Lepas Pasang IUD, Pasang / Lepas / Lepas Pasang Implan, Injeksi Vaksin HPV. Use on bills so far: HPV vaccine 6 visits, Papsmear 3, Pasang IUD 2, Lepas IUD 2, Lepas Pasang IUD 1, Pasang Implan 1. Tariff codes were renumbered over time (bill item `S12` once meant Papsmear, now IVA), so bill items are matched by **name**, never by code.
- The resume medis prints the existing checkboxes and `metode_kb` (`routes/medical-records.js`); Siapkan Kunjungan (pre-anamnesa) fills them from patient answers (`PreAnamnesaRecorder.js`).

Consequence: the new cards start almost empty. They fill as staff record and patients add history. This is accepted.

## 3. Goals, non-goals, anti-goals

**Goals**
- Dated, per-patient records of cervical screening, IUD/implant insertion, check and removal, and HPV vaccine doses, kept across visits.
- Cards that show the latest record and the next due date.
- One portal reminder per due date.
- Patient-added history from outside the clinic, labelled "Menurut pasien".

**Non-goals (this stage)**
- Pill, injection, condom or sterilisation cards (the KB card covers IUD and implant only; injection reminders are a later idea).
- WhatsApp reminders (WhatsApp stays limited to the three notices of CLAUDE.md section 76).
- Age-group cards (stage 3), breast screening (never).
- Changing or removing the existing anamnesa checkboxes and `metode_kb` select.

**Anti-goals (would make this a failure even if it works)**
- A due date shown to a patient for an abnormal screening result. An abnormal result never gets an automatic next date.
- A patient entry that overwrites, hides or deletes a staff record.
- A reminder sent twice for the same due date, or sent to a patient with an ongoing pregnancy.
- Any interval shown to patients before dr. Dibya approves it.

## 4. Approaches considered

1. **New dated fields inside the anamnesa form** (saved with "Simpan" in `record_data`). Fits the form, but the data is per visit: the card would have to search every visit's anamnesa, patient entries need a second store anyway, and old visits cannot be corrected without editing their anamnesa.
2. **One patient-level table of health events, with its own card in the anamnesa** (same pattern as "Riwayat Kehamilan Sebelumnya", which reads and writes `/api/pregnancies` and is not part of the anamnesa save). One place for staff and patient entries, history across visits, cards read one query.
3. **Bills only** (derive dates from tariff items). No staff work, but too few bills, no result, no IUD type, and wrong for anything done elsewhere.

**Chosen: 2, with bills as suggestions** (my call; the user decided outcomes, not the how). Bill items of the patient that have no matching event are offered to staff as one-click suggestions on the card.

## 5. Data

Migration `2026122x_patient_health_events.sql` (exact date set at build time), run before the code.

Table `patient_health_events`:

| column | meaning |
|---|---|
| `id` | |
| `patient_id` | `patients.id` |
| `kind` | ENUM `skrining_serviks`, `kb_pasang`, `kb_kontrol`, `kb_lepas`, `hpv_dosis` |
| `event_date` | DATE (calendar day, WIB) |
| `date_precision` | ENUM `day`, `month` (patient entries may give month + year only; then `event_date` is the 1st) |
| `detail` | JSON, per kind (below) |
| `source` | ENUM `staff`, `patient` |
| `mr_id` | visit the staff entry was made in (NULL for patient entries); `mr_id` is not unique per patient, always read together with `patient_id` |
| `place` | free text for patient entries ("Puskesmas …"); NULL for staff |
| `created_by`, `updated_by` | staff id or patient id |
| `created_at`, `updated_at` | |
| `voided_at`, `voided_by`, `void_reason` | soft delete; voided rows are never shown or counted |

`detail` per kind:

- `skrining_serviks`: `{method: 'pap'|'iva'|'hpv_dna'|'kolposkopi', result: 'normal'|'tidak_normal'|'belum_keluar'|'tidak_tahu', note}` (`tidak_tahu` only from patients) (`note` staff only, never shown to the patient).
- `kb_pasang`: `{device: 'iud_tembaga'|'iud_hormonal_52'|'iud_hormonal_lain'|'implan_1'|'implan_2', life_years}`. `life_years` comes from the device (section 7.2) except `iud_hormonal_lain`, where staff type it (1-10).
- `kb_kontrol`: `{}` (an IUD or implant check, any finding).
- `kb_lepas`: `{replaced: boolean}`. "Lepas Pasang" is recorded as `kb_lepas` with `replaced:true` plus a new `kb_pasang` on the same date.
- `hpv_dosis`: `{dose_no: 1|2|3, planned_doses: 2|3}`. `planned_doses` defaults from the age at dose 1 (9-14: 2, 15 and older: 3; product label, needs approval with 7.2); staff may change it.

The existing anamnesa checkboxes and `metode_kb` are not copied into events (they have no dates); they only drive the empty KB card (7.3). [my call]

A second table `patient_health_reminders` (`patient_id`, `reminder_key`, `due_date`, `sent_at`, UNIQUE(`patient_id`, `reminder_key`, `due_date`)) makes each reminder once-only.

## 6. Recording

### 6.1 Staff: card "Skrining, KB & Vaksin HPV"

A card in the `gyn_repro`, `gyn_special` and `obstetri` anamnesa (user decision 19 Dec 2026: an IUD fitted after birth or an HPV dose at a postnatal visit must be recordable), under "Riwayat KB" (obstetri: under the KB field of that form). It saves on its own, like the pregnancy history card; it does not join the anamnesa "Simpan" and never changes `record_data`.

- Three lists: Skrining leher rahim, KB (IUD/implan), Vaksin HPV. Each row: date, what, result/type, source ("Klinik, DRDxxxx" or "Menurut pasien, <place>").
- "+ Tambah" per list opens a small form with the fields of section 5. Date defaults to the visit date, may be changed (past only; never later than today).
- Staff may edit or void any row of source `staff`. A row of source `patient` shows "Konfirmasi": it creates a staff row with the same data (staff may correct it first) and voids the patient row with reason "Dikonfirmasi klinik".
- **Bill suggestions:** for every bill item of this patient (main and additional bills, confirmed or paid, any visit) whose name matches the table below and that has no live staff event of that kind on the bill's visit date (±1 day), the card shows "Dari tagihan DRDxxxx <date>: <item name> · Catat". "Catat" opens the form prefilled (kind, date, method or dose number left for staff when unknown). Suggestions are never saved automatically. "Abaikan" hides one suggestion for good (table `patient_health_bill_dismissals`: `patient_id`, bill item id, item table, `dismissed_by`, `dismissed_at`). [my call]

| bill item name contains (case-insensitive) | suggested kind |
|---|---|
| `papsmear`, `pap smear` | `skrining_serviks`, method `pap` |
| `iva` (word) | `skrining_serviks`, method `iva` |
| `pasang iud` (not `lepas pasang`) | `kb_pasang`, IUD |
| `pasang implan` (not `lepas pasang`) | `kb_pasang`, implant |
| `lepas pasang iud` / `lepas pasang implan` | `kb_lepas` replaced + `kb_pasang` |
| `lepas iud` / `lepas implan` | `kb_lepas` |
| `vaksin hpv` | `hpv_dosis` |

- Permission (user decision 19 Dec 2026): adding a row and editing a staff row need the staff permission that saves an anamnesa (builder confirms the key in `accessControlCatalog.js`). "Konfirmasi" of a patient entry and voiding a staff row are **dokter/bidan only**, checked on the server with the same rule as closing a pregnancy (`assertCanClose`) and hidden in the UI with `isPregnancyCloserUser`. Every add, edit, confirm and void writes an `activity_logs` row (no patient data beyond the patient id and event id).
- The resume medis (all three categories) prints the events whose `mr_id` is the resume's visit, under "Skrining, KB & Vaksin HPV" (rule of CLAUDE.md section 74: the resume follows the form's words; `ResumeMatchesForms.test.js` extended).

### 6.2 Patient: "Tambah riwayat"

On `/kesehatan-saya.html`, each of the three cards has "Tambah riwayat" (also when the card is empty). Form: date (month and year allowed; a missing day is stored as the 1st and shown as month + year), what (same choices as staff, except the result is only "Normal" / "Tidak normal" / "Tidak tahu" and `kolposkopi` is not offered), place (free text, optional). Saved with `source='patient'`. The patient may edit or delete only her own entries; staff rows show no buttons. When a card is not shown (the response has it as `null`, see 7.3), the page shows one row under the cards with a "Tambah riwayat <name>" button for each such kind (skrining leher rahim, KB, vaksin HPV) that opens the same form, so the patient can always record. Not shown when `available` is false. Beranda does not get these buttons (it follows 7.3).

## 7. Rules (pure functions, one backend file)

All intervals live in one constants file and are **unapproved** until dr. Dibya confirms them: while `HEALTH_SCHEDULE_APPROVED` is false the cards show recorded dates only (no "berikutnya", no "masa pakai sampai") and no reminder is sent.

### 7.1 Which record counts ("staff wins")

Per kind, the card uses the newest live event. A month-precision date compares as the 15th of its month. [my call] A patient event and a staff event within 30 days of each other count as the same event and the staff one is used; for HPV doses only when both have the same dose number (a patient dose 1 and a staff dose 2 one month apart are two doses). A patient event newer than every staff event of that kind (by more than 30 days) is used and labelled "Menurut pasien".

### 7.2 Intervals (proposed, need approval)

| item | interval | source of the proposal |
|---|---|---|
| Pap or IVA, result normal | next 3 years after | WHO 2021 (VIA/cytology every 3 years where HPV testing is unavailable) [Medium confidence, from the stage 1 research notes] |
| HPV DNA, normal | next 5 years after | WHO 2021 (5-10 years) [Medium] |
| Kolposkopi, any result; any `tidak_normal`; `belum_keluar`; `tidak_tahu` | no date: "Ikuti anjuran dokter" / "Hasil belum keluar" / "Tanyakan hasilnya ke dokter" | anti-goal 3 |
| IUD check | yearly from the newer of the last `kb_pasang` and the last `kb_kontrol` | user decision (stage 1, decision 3) |
| IUD tembaga / hormonal 52 mg / hormonal lain | 10 / 8 / typed years | AAFP 2022 label figures [Medium] |
| Implan 1 batang / 2 batang | 3 / 5 years | label figures (Implanon / Jadelle) [Low: needs verification of the products the clinic uses] |
| HPV, plan 2 doses | dose 2 at 6 months after dose 1 | WHO 2022 / product label [Medium] |
| HPV, plan 3 doses | dose 2 at 2 months, dose 3 at 6 months after dose 1 (always counted from dose 1) | product label (0, 2, 6 months) [Medium] |
| HPV, all planned doses given | "Vaksinasi HPV lengkap", no date | |

A month-precision event gives a due date in that month (shown as month + year anyway).

Implant has no yearly check (only replacement). A `kb_lepas` after the last `kb_pasang` ends the KB card's schedule: the card shows "IUD dilepas <date>" and no dates ahead.

### 7.3 Who sees which card

Only patients the stage 1 endpoint already answers `available:true` for (no ongoing pregnancy, inside the `GYN_CARDS` gate).
- Skrining: shown when there is any screening event; otherwise, for age 30-65 only, an empty card "Belum ada catatan skrining leher rahim" with "Tambah riwayat" (age 30 = WHO start of HPV screening; [Medium]).
- KB: events always win over the anamnesa [my call]. Shown when there is any KB event, or (only when there is no KB event at all) when the newest gyn anamnesa says `metode_kb` `iud` or `implant` (then: "Tanggal pemasangan belum tercatat" + "Tambah riwayat").
- Vaksin HPV: shown when there is any dose; otherwise, for age 9-26 only, an empty card with "Tambah riwayat".

These rules decide the cards (and the Beranda lines). A kind whose card is `null` still gets a "Tambah riwayat <name>" button in one row under the cards on `/kesehatan-saya.html` only (6.2).

A `kb_lepas` ends a `kb_pasang` only when it falls on a strictly later day; a removal on the same day never ends that insertion.

## 8. Patient view

Endpoint: the stage 1 `GET /api/patient/gyn-cards` gains `screening`, `kb`, `hpv` (one endpoint, no new patient address except the entry routes below).

```
Skrining leher rahim
Pap smear · 12 Maret 2026 · Normal
Klinik Privat, DRD1702
Skrining berikutnya ± Maret 2029
[Tambah riwayat]

KB
IUD tembaga · dipasang 5 Juli 2026
Kontrol berikutnya ± Juli 2027
Masa pakai sampai ± Juli 2036
[Tambah riwayat]

Vaksin HPV
Dosis 1 · 7 Desember 2025 (Klinik Privat)
Dosis 2 diperkirakan ± Juni 2026
[Tambah riwayat]
```

Dates ahead are month + year with "±". Overdue: "Sudah waktunya skrining" / "Sudah waktunya kontrol IUD" / "Dosis 2 sudah waktunya", with the Booking button. Beranda "Kesehatan saya" adds one line per shown card ("Skrining leher rahim · ± Maret 2029"), linking to `/kesehatan-saya.html`; only when the card has a next date or is overdue.

Patient routes (whitelisted in `security/patientRouteAccess.js`): `POST /api/patient/health-events`, `PUT|DELETE /api/patient/health-events/:id` (own `source='patient'` rows only, id from the token, 404 otherwise). Staff routes: `GET|POST /api/health-events/patient/:patientId`, `PUT|DELETE /api/health-events/:id`, `POST /api/health-events/:id/confirm`, `GET /api/health-events/patient/:patientId/bill-suggestions`.

## 9. Reminders

- Daily job 07:30 WIB (`appointmentScheduler.js`). For every patient with a due date (7.2) between today and 30 days ahead, or up to 30 days past, with no row in `patient_health_reminders` for that key and due date: one `patient_notifications` row (type `reminder`, link `/kesehatan-saya.html`) plus push, then the reminder row.
- Texts: "Jadwal skrining leher rahim Anda sudah dekat." / "Jadwal kontrol IUD Anda sudah dekat." / "IUD Anda mendekati batas masa pakai." / "Implan Anda mendekati batas masa pakai." / "Dosis vaksin HPV berikutnya sudah dekat." No result, no diagnosis in the text.
- Skipped: patients with an ongoing pregnancy, patients outside the `GYN_CARDS` gate, any date from an unapproved schedule.
- At most one reminder per patient per day; a second due item waits for the next day (its reminder row is written only when it is sent). [my call]
- Go-live: due dates already past on the day `GYN_REMINDERS_LIVE` is first turned on are never reminded (the job only reminds a due date it first sees as today or ahead; the reminder row of a past one is written with `sent_at` NULL). [my call]
- Gate: `GYN_REMINDERS_LIVE=true` (off at deploy). Logs counts only.
- `patient_notifications.type` already has `reminder` (checked 19 Dec 2026); no ENUM change.

## 10. Gates and rollout

- Migration before the ff-merge. Staff card and patient entry go live with the code (recording is harmless).
- Patient cards follow the existing `GYN_CARDS_LIVE` / `GYN_CARDS_PATIENTS`.
- `HEALTH_SCHEDULE_APPROVED` (constant) false until dr. Dibya approves section 7.2; `GYN_REMINDERS_LIVE` (env) off until then.
- Versions: staff bump, patient bump.

## 11. Open items for dr. Dibya (before the schedule goes live)

1. The intervals of section 7.2, especially implant products and HPV dose plans used at the clinic.
2. The age windows for the empty screening (30-65) and HPV (9-26) cards.
3. The reminder texts.

## 12. Left to the builder

- Exact migration date, permission key, file names, staff card layout (follow the pregnancy history card).
- Matching bill items: only items of confirmed or paid bills; how to find them follows `sunday_clinic_billing_items` / `sunday_clinic_additional_billing_items` joined on the bill and the patient.
- Tests: rules (every interval, staff-wins, abnormal result, removal), routes (own rows only, whitelist), resume words, cards view, a scratch-DB verifier, a browser check of the staff card and the patient form.
