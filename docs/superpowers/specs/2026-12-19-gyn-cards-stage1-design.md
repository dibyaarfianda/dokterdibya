# Kartu Kesehatan untuk Pasien Tidak Hamil, Stage 1

Date: 2026-12-19. Status: approved by the user 19 December 2026.

## 1. Intent

A patient who is not pregnant sees almost nothing about her own health on Beranda: one tile that
says "Pregnancy Tracker: Belum ada". Pregnant patients get a full set of cards. This project gives
non-pregnant patients cards built from what the clinic already knows about them.

The whole project has three stages. This document designs stage 1 only.

| Stage | Cards | Needs |
|---|---|---|
| 1 (this document) | Kontrol berikutnya, Siklus haid, Hasil USG ginekologi | Only data that already exists |
| 2 | Skrining kanker leher rahim, Kartu KB (IUD, implan, suntik), Vaksin HPV | New dated fields in the staff forms, plus patient entry |
| 3 | Cards per age group: remaja, perimenopause, menopause | Menopause status, symptom notes, approved texts |

## 2. Decisions already made by the user (19 Dec 2026)

These hold for all stages.

1. **Age groups set the default cards; the patient's status sets the real cards.**
   Remaja 10-19, reproduktif 20-39, perimenopause 40-49, menopause 50 and older or a recorded
   menopause status. Status categories that ignore age: KB user, trying to conceive, early
   menopause, after gynaecological surgery, cyst or fibroid follow-up.
2. **Dates for screening, KB and vaccines come from both sides.** Staff record them at the visit.
   The patient may add history from outside the clinic, always labelled "Menurut pasien". A staff
   record always wins over a patient entry. (Stage 2.)
3. **IUD check: once a year.** (Stage 2.)
4. **No breast screening card.** Not in any stage.
5. **The USG result card is kept apart per DRD.** Every visit (DRD) is its own entry with its own
   date, place and DRD number; results of different visits are never merged into one (confirmed by
   the user: "Per kunjungan").
6. **The echo, septa and dinding of a mass are never shown to the patient.**
7. **IUD and implant share one card** (part of the KB card, stage 2).

## 3. Goals, non-goals, anti-goals

**Goals**
- A non-pregnant patient sees up to three cards on Beranda and on one page, with no input needed
  from her for two of them.
- Every value shown comes from a saved record and carries its date.
- Stage 2 and 3 cards can be added to the same page and the same endpoint without a redesign.

**Non-goals (stage 1)**
- No new field in any staff form. No migration.
- No screening, KB, HPV vaccine or menopause card.
- No reminder, push, pop up or WhatsApp message.
- No change for pregnant patients. No change to the Android native app.
- No change to Kalender Kesuburan itself.

**Anti-goals**
- A card that states a schedule or a "normal / not normal" judgement the clinic did not approve.
- A card that shows an empty field as "none" or "normal".
- A card that tells a patient she may be pregnant, in menopause, or ill.
- Fertile-window or intercourse content shown to a patient under 20.

## 4. Constraints found in the code

- `public/scripts/patient-menu-shell.js` has a byte budget (under 176000, about 1.7 KB left). New
  markup and logic go in modules, as `home-emergency-card.js` does.
- Every patient route must be allowed in `staff/backend/security/patientRouteAccess.js`.
- Patient endpoints send no-store headers and take the patient id from the token only.
- Words shown for form values must be the words of the forms (CLAUDE.md section 74). Gyn words come
  from `GYN_LABELS` in `staff/backend/routes/medical-records.js`.
- Dates are WIB calendar days; never `toISOString()` for a date.
- Text inside cards follows the tracker detail-card sizes (CLAUDE.md section 62).
- Patient pages must keep the pinch-zoom lock and must not use dr. Dibya logos.

## 5. Approaches

**A. One endpoint, one module (chosen).** `GET /api/patient/gyn-cards` returns all cards. Rules live
in one pure backend file. One browser module draws the cards on Beranda and on the page. Stage 2 and
3 add keys to the same response. One request, rules tested on the server, one place to gate.

**B. Compose in the browser.** The page calls `/api/patient/visits`, `/api/fertility-calendar` and a
new USG endpoint, then applies the rules in JavaScript. No new service, but three requests, rules
duplicated between Beranda and the page, and nothing to gate centrally.

**C. Extend the pregnancy tracker.** Reuse `pregnancy-tracker.html` for non-pregnant patients. It
mixes two different things: the tracker's logic all hangs on an ongoing `pregnancies` row.

The user left the "how" to me; A is my call.

## 6. Who sees the cards

- A logged-in patient with **no ongoing `pregnancies` row**. A patient with an ongoing pregnancy
  gets `available: false` and sees nothing new.
- Gate, same pattern as Kartu Darurat: `GYN_CARDS_LIVE=true`, optional pilot list
  `GYN_CARDS_PATIENTS` (comma-separated ids, empty = everyone). Gate off or patient outside the
  pilot: `available: false`.
- Each card appears only when its own rule below says so. With no card to show, the Beranda section
  stays hidden.
- Age is computed from `patients.birth_date` on today's WIB date. Unknown birth date: treated as
  20-39 for the cycle ranges, and the under-20 restrictions do not apply.

## 7. The three cards

### 7.1 Kontrol berikutnya

Source: the `planning` record (`kontrol_interval`, `kontrol_date`) of the patient's newest Klinik
Privat visit with status finalized or amended, of any category. An obstetri visit counts too: after
a delivery the postnatal check date is shown (my call). Visits at other hospitals are ignored, both
as a source and as "a visit since". This is stricter than the WhatsApp kontrol job, which reads the
newest visit of any status.

| State | Shown |
|---|---|
| `kontrol_date` is today or later | "Kontrol berikutnya" + the date written out + "N hari lagi" (or "Hari ini") + button "Booking" to `/booking-klinik.html` |
| She already has an active booking dated today or later | The same title, then "Sudah booking: <date>" and no button |
| `kontrol_date` passed 1 to 90 days ago and she has had no visit since | "Jadwal kontrol sudah lewat" + the date + button "Booking" |
| `kontrol_interval` is `tidak_perlu`, no date, or passed more than 90 days ago | Card hidden |

Active booking = `sunday_appointments` status confirmed, pending or pending_confirmation, dated
today or later, walk-ins included. The "Sudah booking" row applies only when the card would be shown
anyway (a date that is upcoming or 1 to 90 days past); a booking alone never creates the card.
No Kontrol card when its source visit is an obstetri visit dated on or before the `ended_on` of the
patient's newest ended pregnancy (controller ruling); a gyn source visit is unaffected.
"A visit since" = any Klinik Privat record of any status created after `kontrol_date`.

### 7.2 Siklus haid

Sources, in this order:
1. `fertility_cycles` rows the patient entered in Kalender Kesuburan.
2. Otherwise the newest gyn anamnesa of a finalized or amended visit: `hpht`, `siklus_mens`,
   `durasi_mens`. The card then says "Menurut catatan klinik <date>".

The newest last-period date wins: when the clinic HPHT is later than her newest logged cycle, the
clinic record is the source (my call).

Shown:
- "Haid terakhir <date>" and "Hari ke-N". "Hari ke-N" and the estimate are shown only while the
  last period is at most 60 days old. Older than that: the date only, plus the invitation to record
  a newer period. A clinic HPHT older than 6 months is not shown at all (my call).
- "Perkiraan haid berikutnya ± <date>" only with at least two logged cycles, or with a clinic
  `siklus_mens`. Never from a default of 28 days.
- "Rata-rata siklus N hari" with at least two logged cycles.

Not predicted (the card shows only the last period and no estimate) when her newest gyn anamnesa
says `metode_kb` is `suntik_3bln`, `suntik_1bln` or `implant`.

Hidden when:
- her newest `pregnancies` row ended less than 6 months ago and she has logged no period after that
  end date (no invitation either; my call, so a patient after a birth or a loss is not asked about
  her period);
- age is 50 or older and no period was recorded in the last 12 months;
- age is under 10;
- there is no data at all and age is 50 or older.

No data and age 10-49: the card invites her to record the first day of her last period.
- Age 20 and older: link to `/fertility-calendar.html`.
- Age under 20: no link to Kalender Kesuburan (it shows fertile windows and intercourse logging).
  Instead the card has its own small entry, "Hari pertama haid terakhir" (date, not in the future),
  saved through the existing `POST /api/fertility-calendar`. For this age the card never shows a
  fertile window.

Pattern notes ("siklus di luar rentang", "haid terlambat N hari", when to see a doctor) are
**written but hidden** behind `APPROVED_STATIC_CONTENT = false` until dr. Dibya approves the texts,
as the tracker's danger-sign cards are. The ranges the hidden notes use: age 20 and older 24-38
days and up to 8 days of bleeding (FIGO); age 10-19 21-45 days and up to 7 days (ACOG).

### 7.3 Hasil USG ginekologi

Source: the `usg` record of every finalized or amended visit with `mr_category` `gyn_repro` or
`gyn_special`, at any visit location. A record counts only when at least one finding field is
filled (`kesan`, a uterus size, `mioma`, `adenomyosis`, `endometrium_thickness`, an ovary size, a
mass size).

One entry per visit (DRD), newest first. Each entry is headed by its date, the place
(`constants/visitLocations.js`) and the DRD number. Entries are never merged.

Lines of an entry, each printed only when filled:
- Rahim: posisi, ukuran (panjang x lebar x tebal), volume.
- Mioma: Ada / Tidak ada; when Ada: jenis, ukuran, jumlah. Adenomiosis: Ada / Tidak ada.
- Endometrium: tebal (mm) and the ticked descriptions.
- Ovarium kanan, ovarium kiri: ukuran; folikel; PCO when ticked.
- Massa: jenis, ukuran. The echo, septa and dinding of a mass are never sent to the patient
  (user decision 19 Dec 2026: they are the lines most easily misread without the doctor).
- Kesan: the doctor's text as written.

Beranda shows only the newest entry in short form (date, place and DRD number) and "Lihat" to the page. The page shows the newest entry in full and the older ones below
it, each as its own block.

Comparison across visits: when an older entry has a value for the same line (mioma size, mass
size, endometrium), the newest entry adds one small line, "Sebelumnya: <value> (<date>, DRD…)".
No chart and no words such as "membesar" or "mengecil".

Photos are not shown; the entry links to Album USG.

## 8. Where the patient meets it

- **Beranda:** a section "Kesehatan saya" under the visit panel and the Kartu darurat line, drawn
  by a new module that `home-visits.js` loads with a dynamic import (the shell file is untouched).
  Up to three compact lines, same look as the existing status panels.
- **Page `/kesehatan-saya.html`:** on the native tool shell (as `saldo-saya.html`), the three cards
  in full and the USG history. It follows the normal Siapkan Kunjungan lock like other portal pages.
- **Dokumen sheet:** no new item in stage 1.

Sketch of Beranda:

```
Kesehatan saya
┌──────────────────────────────────────────────┐
│ Kontrol berikutnya                           │
│ Sabtu, 9 Januari 2027 · 21 hari lagi [Booking]│
├──────────────────────────────────────────────┤
│ Siklus haid                                  │
│ Hari ke-17 · perkiraan haid ± 31 Des  [Lihat]│
├──────────────────────────────────────────────┤
│ Hasil USG terakhir                           │
│ 3 Des 2026 · Klinik Privat · DRD1702  [Lihat]│
└──────────────────────────────────────────────┘
```

## 9. API

`GET /api/patient/gyn-cards` (patient token, no-store, whitelisted).

```
{ success: true, available: true, age_group: '20_39',
  kontrol: null | { date, state: 'upcoming'|'booked'|'overdue', days, booking_date },
  cycle:   null | { source: 'patient'|'clinic', source_date, last_period, cycle_day,
                    next_period, average_days, predict: true|false, can_log: 'page'|'inline'|null },
  usg:     { latest: null | Entry, history: [Entry] } }
Entry = { mr_id, date, location_label, lines: [{ label, value, previous }] , kesan }
```

`available: false` carries no other key. The response never holds another patient's data, staff
names, prices or free text other than `kesan`.

Backend: `routes/patient-gyn-cards.js`, `services/PatientGynCards.js` (reads),
`services/PatientGynCardsRules.js` (pure rules: age group, kontrol state, cycle, USG lines).
`medical_records` is always filtered by `patient_id` as well as `mr_id`; the newest version of a
record wins.

## 10. Testing

- Unit tests for every rule in `PatientGynCardsRules.js`, including each "hidden" case of section 7.
- `patientRouteAccess.test.js` covers the new route; `PortalApiAddresses.test.js` stays green.
- A scratch-database verifier on the VPS (pattern of `verify-emergency-card-isolated.js`).
- A browser script with a mocked API for Beranda and the page.
- The under-20 inline entry is tested by saving, closing the page and opening it again in a fresh
  session (CLAUDE.md section 9, rule 5).
- Full unit suite on base and on head before deploy.

## 11. Rollout

Deploy with the gate off. Pilot with Test Pasien `P2026669` and the user's own account, then open
to all on the user's word. Rollback = `GYN_CARDS_LIVE=false`.

## 12. Risks the user should weigh

1. **USG findings without the doctor's explanation.** A patient may read "massa padat" or "dinding
   irregular" alone at home. The resume medis already shows the same words, but a card on Beranda
   is more visible. Decided: all filled lines are shown except the echo, septa and dinding of a
   mass. Beranda shows only date, place and DRD number.
2. **Kontrol dates set long ago.** A date in Planning that was never meant as a promise now becomes
   a visible reminder. The 90-day limit keeps old ones away.
3. **Cycle data is thin.** Many patients have never used Kalender Kesuburan; their card rests on one
   HPHT from a visit that may be months old. The card always prints the source and its date.

## 13. Left to the builder

- Exact markup, class names and CSS, within the sizes of CLAUDE.md section 62.
- Query shapes and how many queries the service uses.
- Version strings for the patient assets and the service worker cache bump.
- Wording of small labels not quoted in this document, in plain Indonesian.

## 14. Clinical sources behind the ranges and later stages

Read on 2026-12-19; the texts shown to patients still need dr. Dibya's approval.

- WHO 2021 cervical screening: HPV DNA from age 30, every 5 to 10 years; VIA or cytology every 3
  years where HPV testing is not available.
- Kemenkes RAN Eliminasi Kanker Leher Rahim 2023-2030 (KMK HK.01.07/MENKES/2176/2023): women 30-69,
  HPV DNA with IVA. Read from ministry summaries, not the decree text.
- CDC US SPR 2024: no routine visit required after an IUD is placed. The yearly check is this
  clinic's policy (user decision).
- AAFP 2022: copper IUD 10 years (label), LNG 52 mg IUD 8 years, etonogestrel implant 3 years
  (label), DMPA every 13 weeks. Indonesian brands not checked.
- ACOG Committee Opinion 651: adolescent cycles 21-45 days; evaluate when no menarche by 15.
- FIGO: cycle 24-38 days, bleeding up to 8 days.
- STRAW+10, ESHRE 2024: menopause = 12 months without a period; before 40 = premature ovarian
  insufficiency; 40-44 = early menopause.
- WHO 2022 HPV vaccine: one or two doses age 9-20; two doses 6 months apart over 21.
- Not verified: a WHO or Kemenkes IUD follow-up schedule; the 12-month / 6-month infertility
  thresholds; a reported April 2026 update on postmenopausal bleeding.
