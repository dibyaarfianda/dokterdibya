# Pregnancy Tracker — Kartu Data Tambahan (design)

Date: 2026-12-12. Mockup: https://claude.ai/artifact/BTwuDZ3CNm4KkKDpsAGXcq (10 contoh; user chose a subset per trimester).

## Intent

The portal "Monitoring kehamilan" page (`public/pregnancy-tracker.html`) shows only week ring, baby size, HPL, days left, progress, a weekly tip and the latest USG photos. The user wants it "lebih lengkap dengan data penting": the patient sees her own clinic data for this pregnancy (USG results, growth, visits, weight and blood pressure), what comes next (next control, important checks) and what to watch for (danger signs), with prenatal yoga in trimester 2 and 3.

## User decisions (source of truth)

Cards per trimester (trimester = same rule as the tracker: < 14 wk = 1, 14–27 = 2, ≥ 28 = 3):

| Card | T1 | T2 | T3 |
|---|---|---|---|
| 1 Hasil USG terakhir | ✓ | ✓ | ✓ |
| 2 Grafik pertumbuhan (TBJ) | text only: "Grafik berat janin mulai tampil di trimester 2" | ✓ | ✓ |
| 3 Kontrol berikutnya | ✓ | ✓ | ✓ |
| 4 Linimasa pemeriksaan penting | ✓ | ✓ | ✓ |
| 5 Riwayat kunjungan kehamilan ini | ✓ | ✓ | ✓ |
| 6 Berat badan & tekanan darah ibu | ✓ | ✓ | ✓ |
| Yoga prenatal | — | video `k1dNL03Ic_8` (t=147s) | videos `cqdX0vKw4yw` (t=33s) and `k1dNL03Ic_8` (t=147s) |
| 9 Tanda bahaya | T1 list | T2 list | T3 list |

- Cards 7 (lab), 8 (gerakan bayi), 10 (persiapan persalinan) are NOT built.
- **Skrining kelainan kongenital = 21–26 minggu** everywhere (never 18–22).
- Approach A: a new patient endpoint; existing tracker endpoint unchanged.
- Only on `pregnancy-tracker.html`; Beranda (`patient-menu.html`) unchanged.
- The existing "Foto USG Terakhir" card stays exactly as now.
- **Which visits count (decision 1b):** visits linked by `pregnancy_id` to the ongoing pregnancy, PLUS the patient's unlinked (`pregnancy_id IS NULL`) obstetri visits dated on or after this pregnancy's HPHT. A visit linked to another pregnancy never counts.
- **Only finished visits (decision 2b):** only `sunday_clinic_records.status IN ('finalized','amended')` feed cards 1, 2, 5 and 6 and the USG ticks of card 4. Drafts never reach the patient.
- **Next control (decision 3):** the earliest upcoming booking from BOTH `sunday_appointments` (Klinik Privat) and `appointments` with `hospital_location` (RS bookings), with its location name.
- **Unapproved content (decision 4b):** the feature ships with cards 4 (linimasa) and 9 (tanda bahaya) hidden behind one switch; they are turned on in a later small release after dr. Dibya approves the texts in chat.

## Goals / non-goals / anti-goals

- Goals: the cards above, filled from the ongoing pregnancy's own visits; fail-soft (a failing details call hides only the new cards).
- Non-goals: Beranda, Android native app, staff panel changes, new data entry by patients, lab values.
- Anti-goals: showing data from another pregnancy or another patient; dating the pregnancy from USG (the tracker keeps dating from `pregnancies`, §48 of CLAUDE.md); naming a pregnancy outcome; any patient-visible text with the 18-week screening window; breaking the current tracker or USG photo card.

## Approaches considered

- **A (chosen): new endpoint `GET /api/patient/pregnancy-tracker/details`**, cards loaded after the main tracker, like the USG photo card. Isolated failure, no slowdown of the existing tracker. Cost: one more request and a whitelist entry.
- B: extend `/api/patients/pregnancy-tracker`. One request, but heavier queries on a shared endpoint and a failure would take the tracker down.
- C: assemble from existing endpoints. USG and vitals have no patient endpoint, so a new one is needed anyway; more requests.

## Data sources (verified in code 2026-12-12)

- Ongoing pregnancy: `findOngoingPregnancy(db, patientId)` (`services/PregnancyTrackerDates.js`). No ongoing row → `{success:true, data:null}`.
- Visits of this pregnancy: `sunday_clinic_records WHERE patient_id = ? AND status IN ('finalized','amended') AND (pregnancy_id = ? OR (pregnancy_id IS NULL AND mr_category = obstetri AND DATE(created_at) >= HPHT))`, ordered by `created_at` (confirm the obstetri category value in code). Medify-imported and RS visits are included through the second branch.
- RS bookings: `appointments WHERE patient_id = ? AND hospital_location IS NOT NULL`, columns `appointment_date`, `appointment_time`, `status`, `hospital_location`; location names from the `hospitalInfo` map in `routes/hospital-appointments.js` (move it to a shared constant rather than duplicate it). Confirm which statuses mean "upcoming" there.
- Section data: `medical_records` by `mr_id` (one row per `mr_id` + `record_type`), `record_data` JSON.
  - `record_type='usg'`: nested `{current_trimester: first|second|screening|third, trimester_1{date, embryo_count, crl, heart_rate, ga_weeks…}, trimester_2{date, fetus_count, presentation, afi, efw, heart_rate…}, screening{…}, trimester_3{…}}`. All four objects are saved, with `''` for empty fields: always pick by `current_trimester` (same as `generateMedicalResume`, `routes/medical-records.js:869-873`). Medify-imported visits are flat (`berat_janin`, `presentasi`, `ketuban`).
  - `record_type='physical_exam'`: flat `{tekanan_darah: "120/80", berat_badan, …}` (Medify: `tensi`).
- Values are strings: EFW grams (free text), AFI cm, CRL cm, heart_rate bpm.
- `pre_pregnancy_weight` is never saved by the clinic. **The patient enters it herself (user decision 2026-12-12)**: new nullable column `pregnancies.pre_pregnancy_weight_kg DECIMAL(5,1)` + `pre_pregnancy_weight_at DATETIME` (migration, run before the ff-merge). Per pregnancy, editable by the patient while the pregnancy is ongoing.
- Next booking: `sunday_appointments` of the patient, status confirmed|pending|pending_confirmation, `appointment_date >= today (WIB)`, earliest first (same rule as `pickHomeBooking`); walk-ins have NULL session/slot and label "Walk-in".

## Endpoint

`GET /api/patient/pregnancy-tracker/details` — new router `routes/patient-pregnancy-tracker.js` (factory like `patient-visits.js`), service `services/PregnancyTrackerDetails.js`, mounted in `server.js` next to `/api/patient/pregnancy-report`, whitelisted in `security/patientRouteAccess.js` (+ test). Patient id only from the token. No-store headers (CLAUDE.md §12).

Response (`data`, all parts nullable/empty when absent):

```
{
  trimester, ga_weeks,                       // from the pregnancy row, same as the tracker
  latest_usg: { date, trimester_key, ga_label, heart_rate, embryo_count|fetus_count, crl, efw, presentation, afi } | null,
  growth: [{ date, ga_days, efw_g }],        // T2/T3 USG with a parseable EFW, oldest first
  next_booking: { date, session_label, location_label, is_walk_in } | null,
  visits: [{ mr_id, date, ga_label, efw_g|null }],   // newest first
  vitals: [{ date, weight_kg|null, bp: "110/70"|null }],  // newest first
}
```

GA at a visit = days between the pregnancy's HPHT (or HPL − 280) and the visit date, in WIB calendar days (`trackerDates`-style, never `new Date('YYYY-MM-DD')`).

`PUT /api/patient/pregnancy-tracker/pre-weight` body `{weight_kg}` — validates 30–200 kg (one decimal), writes the patient's ongoing pregnancy only (404-style "Data kehamilan belum tersedia." when none), no-store, whitelisted. The GET adds `pre_pregnancy_weight_kg` (number|null).

## Frontend

- New module `public/scripts/pregnancy-tracker-details.js`: `loadTrackerDetails({token})`, `renderDetailCards(details, trimester, {linkAttrs})`, plus static content (timeline, danger signs per trimester, yoga videos).
- `pregnancy-tracker.html`: after `renderPregnancyTracker` (only when `data.source === 'server'`, like `loadTrackerUsg`), fetch details and append cards below the existing USG photo card. Failure or `data:null` → no new cards.
- Card order: 1 Hasil USG, 2 Grafik, 3 Kontrol, 4 Linimasa, 5 Riwayat, 6 BB & TD, Yoga, 9 Tanda bahaya. Styles in `pregnancy-tracker-view.css` under `.pt-view`, matching the mockup.
- Card 1 per trimester: T1 detak jantung, jumlah janin, CRL / usia menurut USG; T2/T3 TBJ, detak jantung, posisi bayi (Kepala / Bokong / Lintang), air ketuban (AFI in cm). Shown with the USG date. Missing value → "—"; no USG → card hidden.
- Card 2: SVG line of EFW points vs GA. T1 → the fixed text. Fewer than 1 point in T2/T3 → "Belum ada data berat janin".
- Card 3: next booking (date, session/Walk-in, location) + "Lihat" to `/riwayat-kunjungan.html`; none → "Belum ada jadwal kontrol" + "Booking" to the booking page.
- Card 6: latest weight and BP with small trend lines. With a pre-pregnancy weight: "+X kg sejak sebelum hamil" and a small "Ubah" link; without: "Isi berat sebelum hamil" (a number input in kg, 30–200, one decimal, + Simpan). No visit weight yet: show the entered pre-pregnancy weight alone.
- Yoga: YouTube thumbnail button opening the video (with its start time) in a new tab; no embedded player.
- All user-facing copy in Indonesian, no outcome wording.

## Static content (needs doctor approval before deploy)

- Card 4 timeline (ranges other than screening are proposals): Lab awal kehamilan (T1), USG trimester 1 (≤ 13 wk), **USG skrining kelainan kongenital 21–26 minggu**, Tes gula darah 24–28 wk, USG trimester 3 32–36 wk. "Sudah" ticks only for USG items, from saved USG of this pregnancy (trimester_1 date / screening date / trimester_3 date); other items show their window only.
- Card 9 danger signs per trimester: drafted by Claude, approved by dr. Dibya.

## Calls made by Claude (check these)

- Hide switch for cards 4 and 9 = one exported constant in `pregnancy-tracker-details.js` (`APPROVED_STATIC_CONTENT = false`); turning it on is a one-line release.
- Card 1 "latest USG" = the newest qualifying visit whose USG has a date in its `current_trimester` object (Medify flat shape: the visit date).
- EFW parsing: first number in the string, grams; values outside 50–6000 g are dropped from the chart (still shown as text on card 1).
- AFI shown as a number with "cm", no normal/abnormal label.
- Booking page link for "Booking": `/booking-appointment.html`.
- Weight change measured from the patient's pre-pregnancy weight; when she has not entered one, from the first qualifying visit with a weight ("sejak kunjungan pertama kehamilan ini").
- Pre-pregnancy weight is shown only to the patient in this release (not in the staff panel).

## Release

Bump `CACHE_VERSION` in `public/sw.js` and the module `?v=` on `pregnancy-tracker.html`. Unit tests for the service (trimester picking, flat Medify shape, empty strings, GA, booking pick, other-patient isolation) and the whitelist. Verify with Test Pasien P2026669 via a short JWT on the VPS before calling it done.

## Appendix: draft texts for dr. Dibya's approval (cards 4 and 9 stay hidden until approved)

Card 4, linimasa pemeriksaan:
- Lab awal kehamilan — trimester 1
- USG trimester 1 — sampai 13 minggu
- USG skrining kelainan kongenital — 21–26 minggu (user decision)
- Tes gula darah — 24–28 minggu
- USG trimester 3 — 32–36 minggu

Card 9, "Segera ke dokter atau rumah sakit bila":
- Trimester 1: perdarahan dari jalan lahir; nyeri perut hebat atau nyeri di satu sisi perut bawah; muntah terus-menerus sampai tidak bisa makan dan minum; demam tinggi.
- Trimester 2: perdarahan dari jalan lahir; keluar air ketuban; perut kencang teratur sebelum waktunya; demam tinggi; sakit kepala hebat dengan pandangan kabur atau bengkak di wajah dan tangan.
- Trimester 3: perdarahan dari jalan lahir; keluar air ketuban; gerakan bayi berkurang atau tidak terasa; sakit kepala hebat, pandangan kabur, bengkak di wajah dan tangan, atau kejang; kontraksi teratur sebelum 37 minggu; demam tinggi.

Basis: general antenatal danger signs as in the Indonesian Buku KIA [Medium confidence, from memory, not re-checked against the current edition]; final wording is dr. Dibya's.
