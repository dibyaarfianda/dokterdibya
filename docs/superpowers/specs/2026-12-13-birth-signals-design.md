# Tanda "Mungkin Sudah Lahir" (design)

Parent specs: `2026-11-21-pregnancy-episodes-design.md`, `2026-11-22-pregnancy-episodes-stage2-design.md`,
`2026-11-22-patient-pregnancy-report-design.md`, `2026-12-12-patient-pre-anamnesa-design.md`.
Background rules: CLAUDE.md §46–49 and §63.

## Intent

A patient delivered by planned SC on 1 December, three weeks before her HPL. On 6 December staff wrote
"Post SC" and the baby's data in her visit, yet on 13 December her pregnancy was still `ongoing`
(shown as 38+5). Nothing had asked anyone to close it:

- the portal only asks after the HPL;
- "Sudah Lahir" exists only in Kelola Pasien, not on the visit page;
- the DocBoard SC schedule has no link to the pregnancy's status;
- "Siapkan Kunjungan" has no "after delivery" complaint for obstetri.

The system will notice signs of a birth, ask the right person, and let that person confirm.

## What the data says (production, 13 Dec 2026, read-only)

- 216 ongoing pregnancies. 8 are past the HPL (3 by more than 14 days); 4 have an SC schedule date that has
  passed. No sign is proof: one patient past her HPL came for a check the next day; one whose SC date was
  26 Nov visited on 6 Dec with an HPL in January.
- Diagnosis text: loose words misfire ("R/ TB post op", "PDA post koreksi", "Post Kistektomi", "Post Date").
- 40 of 57 visits with a post-delivery diagnosis have no `pregnancy_id`, and 28 are not in the obstetri
  category. A sign must be looked up by patient, never through `sunday_clinic_records.pregnancy_id`.
- "Sudah Lahir" stores the day the button is pressed as the birth date: 18 of 18 since 23 Nov. 85 of 88
  live births since 1 Sep have no delivery method, so "bekas SC" is missed in the next pregnancy.

## Goals

1. Catch a birth before the HPL, at the first visit or portal open after it.
2. Record the real birth date and delivery method.
3. List the patients who never come back.

## Non-goals

- Correcting births already recorded with a wrong date.
- Changing the status of DocBoard schedules, or matching schedules without a patient link by name
  (134 completed SC schedules since October have only a name; name matching caused the USG photo mix-up).
- Any new patient push notification.
- Signs before 20 weeks (losses keep the existing "Kehamilan Berakhir" flow).

## Anti-goal

**No sign ever closes a pregnancy by itself.** Only a dokter/bidan, or the patient through her own report, closes it.

## Approaches

| Approach | Trade-off |
|---|---|
| A. Close automatically on a sign | No work for staff, but it would have wrongly closed pregnancies that are still running: the tracker disappears and G/P/A is wrong. Rejected. |
| **B. Signs raise a question, a person confirms (chosen by the user, 13 Dec 2026)** | One extra tap, and an unanswered question stays open. |
| C. Only a list in Kelola Pasien | Smallest change, but staff must open the list; it would not have helped at the 6 December visit. Kept as part 4 of B. |

## The signs

One pure module, `services/BirthSignals.js`, decides; every screen uses it. It reads the patient's newest
`ongoing` pregnancy dated by `datingOf` (undated = no sign). Days are WIB calendar days.

| Code | True when | Used by |
|---|---|---|
| `sc_passed` | an SC schedule of this patient has `surgery_date` < today and ≥ HPHT + 140 days, status `planned`, `confirmed`, `in_progress` or `completed`, and she has no `planned`/`confirmed` SC schedule dated today or later (a rescheduled operation) | visit, portal, list |
| `past_hpl` | HPL < today | visit, portal (as today) |
| `past_hpl_14` | HPL < today − 14 days | list |
| `postnatal_text` | at ≥ 20 weeks, the diagnosis (`diagnosis_utama`) or complaint (`keluhan_utama`) of a visit matches the pattern below | visit (that visit only), list (visits in the last 60 days) |
| `postnatal_form` | at ≥ 20 weeks, the visit's sent pre-visit form has `pasca_salin`, or `pasca_operasi` with `jenis_operasi = sesar` and `waktu_operasi` at most 6 weeks ago | visit (that visit only), list (last 60 days) |

- **"Visit" means every DRD at every location**, hospitals included, both for the text and form signs and for "newest visit".

- **SC schedules:** the same patient link and the same operation test as
  `SurgeryService.getPlannedScByMrId` (own `patient_id`, else an `mr_id` belonging to her; never a name).
  Share the test, do not copy it. The operation is classified, never the diagnosis.
- **Pattern** (case-insensitive, whole words): `post` or `pasca`, then optional spaces/hyphen, then `sc`, `partum`,
  `salin`, `persalinan`, `melahirkan` or `spontan`; or `nifas`. A match directly preceded by `riwayat`, `r/` or
  `bekas` does not count. `post op`, `post date`, `post koreksi`, `post kuretase` must not match. Unit tests use
  the real wordings above.
- **Snooze:** `report_snoozed_until >= today` hides every sign on every screen. "Masih hamil", from the patient or
  from staff, sets it to today + 7 days (existing column and helper). No migration is needed in this project.

## Part 1: the visit page (DRD)

- A line above the section content, on every section and for every visit category:
  **"Kehamilan masih tercatat berjalan. Sudah lahir?"** followed by the reason, e.g. "Rencana SC 1 Desember 2026 di
  RSIA Melinda sudah lewat." or "HPL 22 Desember 2026 sudah lewat." or "Kunjungan ini tercatat setelah persalinan."
- Only on the patient's newest DRD (any location); opening an older one shows nothing.
- Loaded without blocking the page; an error shows nothing. Re-checked after a section save and after closing.
- **Dokter/bidan** get "Isi data kelahiran" and "Masih hamil". Other staff see "Beri tahu dokter atau bidan." instead.
- "Isi data kelahiran" opens the birth form of part 3, prefilled from the SC sign: date, place and SC. It never
  saves by itself. It closes through the same service as "Sudah Lahir", so the congratulation card behaves the same.
- After closing, the history card reloads and the visit's own HPHT/HPL/usia kehamilan are left to staff.

Server: `GET /api/pregnancies/patient/:patientId/birth-signal?mr_id=` (`medical_records.view`) returns
`null` or `{ pregnancy_id, hpht, hpl, signals: [{code, text}], prefill: {ended_on, delivery_method, delivery_place} }`.
`POST /api/pregnancies/patient/:patientId/still-ongoing` with `{ pregnancy_id }` (`patients.edit`, and
`assertCanClose`) sets the snooze; 409 when that pregnancy is no longer ongoing.

## Part 2: the patient portal

**Earlier question.** `GET /api/patient/pregnancy-report/status` also asks on `sc_passed`, so from the day after the
SC date. It adds `reason: 'sc' | 'hpl'`; the sentence under the title becomes "Tanggal rencana operasi di catatan
kami sudah lewat." for `sc`. Answers, plausibility rules (20–45 weeks), summary step, closing and the
"Dilaporkan pasien" flag are unchanged.

**New complaint in Siapkan Kunjungan** (obstetri): code `pasca_salin`, label **"Kontrol setelah melahirkan"**,
one question "Apa keluhan Anda sekarang?" (text, "Tidak ada" allowed), no danger marks (same decision as
`pasca_operasi`), sentence "Kontrol setelah melahirkan, keluhan: …".

- When it is picked, the HPHT question is not asked.
- When she has an ongoing pregnancy, picking it opens the existing report form at "Lahir sehat" inside the page,
  with the way back to the other answers. "Nanti saja" closes it; the visit form can still be sent, and part 1
  catches it. The report's summary step is kept.
- The page must not reload and lose answers after a report; it refreshes its own data.
- `PreAnamnesaRecorder`: with `pasca_salin`, HPHT, HPL and usia kehamilan stay empty and the saved anamnesa carries
  `pasca_salin: true`. The obstetri anamnesa form keeps that flag on save and does not prefill the three fields from
  USG while it is set. Any other form is unchanged: a returning mother who is newly pregnant is still asked her HPHT,
  and it still starts the new pregnancy.
- `pasca_operasi` (gynecology) does not open the report; it is only a sign for staff.

**Server guard.** `POST /api/patient/pregnancy-report` is accepted when the ongoing pregnancy is past its HPL, or has
`sc_passed`, or the patient's form (draft or sent) for an active booking contains `pasca_salin` at ≥ 20 weeks. Otherwise 409 as today. Nothing is trusted from the request for this.

## Part 3: "Sudah Lahir" asks for the facts

- The button in Kelola Pasien (both places) and part 1 open one form: **tanggal lahir** (required, empty unless
  prefilled, not in the future, 20–45 weeks of this pregnancy), **cara lahir** (required), **indikasi**
  (required for SC/vakum/forceps, as `normalizeEnd` already demands), tempat and bayi (optional).
- It reuses the end form of `pregnancy-history-card.js`, moved to a module both pages can load, fixed to a live birth.
  "Kehamilan Berakhir" stays the way to record a loss.
- `POST /api/patients/:id/mark-delivered` takes `{ ended_on, delivery_method, delivery_indication, delivery_place, babies }`.
  Missing date or method → 400 "Isi tanggal dan cara lahir. Muat ulang halaman bila formulir tidak muncul."
  The only callers are the two staff buttons.
- `ended_on` is written to the pregnancy and to a newly created `birth_congratulations.birth_date`. A card the patient
  already filled in keeps its own date. `delivery_place` is saved on the pregnancy.
- Without an ongoing pregnancy the present behaviour stays (twin within 3 days attaches, 409 on a patient report);
  the 20–45 week check then does not apply.

## Part 4: the watch list

`GET /api/pregnancies/needs-review` also returns ongoing pregnancies with `sc_passed`, `past_hpl_14`,
`postnatal_text` or `postnatal_form`, reason e.g. "Rencana SC 1 Des sudah lewat", listed first, one row per pregnancy, computed on read
(nothing stored). Those rows get "Sudah Lahir" and "Masih hamil" for dokter/bidan.
On 13 Dec 2026 that is 7 patients.

## Privacy and wording

Patient responses never name an outcome. Reasons shown to staff contain no other patient's data. Logs hold ids and
sign codes only.

## Testing

- Pure tests for every sign, including the misfiring wordings, rescheduled SC, snooze, undated and < 20 weeks.
- Services and routes: roles, 409s, the portal guard, one transaction for pregnancy + birth card, old clients get 400.
- Every new route in the access registry; patient routes are unchanged paths.
- Full unit suite on base and head, then a live check with the test patient: portal question from an SC date,
  "Masih hamil", report from Siapkan Kunjungan, visit line for a dokter and for another role.

## Rollout

One release, no migration, no gate. Bump staff and patient asset versions, stage the staff release before the merge.
Rollback = the previous release; data written stays valid for older code.

## Left to the builder

File layout, query shape, exact placement and style of the line, and how the list query stays fast.
