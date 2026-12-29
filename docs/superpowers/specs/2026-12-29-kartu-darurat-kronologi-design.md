# Kartu Darurat: Kronologi dan Kondisi Saat Ini — Design

Date: 2026-12-29. Status: approved by the user on 2026-12-29 ("Setuju"); the AI's role was narrowed the same day, see "Change after review". Extends `2026-12-18-kartu-darurat-design.md`.

## Change after review (2026-12-29)

A review showed that checking AI sentences word by word lets false statements through ("Tidak ada keluhan" for a
patient with bleeding, doses swapped between two drugs, a dropped "suspek"). So the AI no longer writes anything that
is printed. Each filled field of a visit gets a number and is printed whole or not at all (cutting it
into lines separated a heading like "menyangkal keluhan berikut" from its list), Haiku answers with the numbers that matter,
and the card prints those parts in the doctor's words under fixed labels and dates. Where the text below says that
Haiku writes a sentence or a paragraph, read: Haiku chooses the parts. Danger signs are printed whether chosen or not,
medicines of a visit are printed all or not at all, and nothing about earlier pregnancies is sent.

## Change after the first 20 real patients (2026-12-29)

- "Kondisi saat ini" always has the last pressure, and the highest earlier one from 140/90 on. A fall is no longer mentioned.
- An earlier visit is labelled "(kehamilan yang sudah berakhir)" or "(sebelum kehamilan sekarang)", never "kehamilan sebelumnya".
- Advice about intercourse is judged per line, in the short forms the staff types.
- A history copied from visit to visit is shown once, where it was first written (medical history also at the last visit).
- "Tidak ada" in the patient form is not treated as identity.
- Sensitive diagnoses stay on the card (dr. Dibya: "Tetap dicetak").

## Why

The card shows only the newest value of each line. A midwife or doctor on duty cannot see how the patient got
here: blood pressure that has been rising, when a therapy started, what was planned. The card gets a short
chronology from the first Klinik Privat visit to the newest one, and a short paragraph "Kondisi saat ini".

## Goals

- One row per finalized Klinik Privat visit, oldest first: date, gestational age, blood pressure, diagnosis, one short sentence.
- "Kondisi saat ini": 2 to 4 sentences, written by Claude Haiku from the record, labelled as AI.
- The reader never waits for the AI. No AI, or an outdated summary: the chronology from the system is still there.

## Non-goals

- No advice, no triage, no new diagnosis. No hospital visits (the card's data rule stays). No editing screen for staff.

## Anti-goals

- A number, medicine or diagnosis on the card that is not in the record.
- "Normal" or "tidak ada" where the record is empty.
- A summary that describes an earlier state of the record as the current one.
- Identity of the patient sent to the AI.

## Approaches

1. **System facts, AI sentences (chosen).** Date, gestational age, blood pressure and diagnosis are printed by the system.
   Haiku writes one sentence per visit and the paragraph. Every AI text is checked against the record.
2. **No AI.** Safest, but gives rows and no picture of the condition.
3. **All AI.** Dates and numbers can be wrong in a document a stranger acts on.

## Data (measured 29 Dec 2026)

683 patients with a finalized visit: 382 have one visit, the most is 13. Records start 28 Nov 2025.

## Flow

1. The doctor saves the resume medis (this finalizes the visit).
2. After the save, in the background: build the facts, send them without identity to Haiku, check the answer, store it.
3. The card reads the stored summary only when its hash equals the hash of the facts now. Different: the system text
   is shown and a new summary is made in the background.

## Rules for the AI (all enforced in code where possible)

- Only what is written. No added diagnosis, guess or advice. Empty data is not mentioned.
- Every number in a visit sentence must be in that visit; in the paragraph, in any visit.
- Medicine names and clinical terms must be in the same source, with the same negation.
- Words of judgement or advice (normal, stabil, sebaiknya, kemungkinan, ...) are refused unless the record has them.
- A sentence that fails is dropped and the system text is printed. A paragraph that fails is not printed.
- Allergy and operations stay with the system, above everything else. The AI is not given the allergy.
- The paragraph never states a gestational age as of today (it would go stale); the headline does that.

## Privacy

Sent: visit dates, gestational age, clinical fields listed in the code. Never sent: name, birth date, patient number,
visit number, phone, address, NIK, e-mail, husband's name. Names of the patient and husband, long numbers and e-mail
addresses are also removed from the free text. The privacy policy of the portal names the AI processing.
Summaries are stored in `emergency_card_timelines` and deleted with the patient.

## Gates (all OFF at deploy)

`EMERGENCY_TIMELINE_LIVE=true` prints the chronology, `EMERGENCY_TIMELINE_PATIENTS` limits it (empty = everyone),
`EMERGENCY_TIMELINE_AI_LIVE=true` allows Haiku. `EMERGENCY_TIMELINE_AI_MODEL` default `claude-haiku-5-5`.
Before opening: dr. Dibya reads about 20 summaries (report made by the script).

## Calls made by the builder (not asked)

- The diagnosis is printed as written by the doctor, above the AI sentence.
- Gestational age is written "31 minggu 2 hari", not "31 mg" (reads as milligram).
- The saved picture carries the chronology too.

# Plan

Built natively, test first, one commit per task. Tests: `staff/backend/tests/unit/EmergencyTimeline*.test.js`.

1. **Rules** `services/EmergencyTimelineRules.js` (pure): `buildVisits(input)`, `aiInput(visits, context, names)`, `scrub(text, names)`,
   `checkOutput(output, facts, drugNames)`, `timelineView(visits, stored)`, `factsHash(text, model)`.
2. **Haiku** `services/EmergencyTimelineAi.js`: `summarize(text) -> { visits: [{id, ringkasan}], kondisi }`, structured output.
3. **Store and trigger** `services/EmergencyTimeline.js`, migration `20261229_emergency_card_timelines.sql`, patient deletion,
   hook in `SundayClinicSaveEffects.js` (never awaited, never fails a save), `EmergencyCard.getCard` adds `card.timeline`.
4. **View**: `emergency-card-view.js`, CSS, saved picture, browser check.
5. **Privacy policy, script** `scripts/build-emergency-timelines.js` (dry run, backfill, review report), verifier, CLAUDE.md, version bump.

## Review focus

- A record edited after it was summarized: the old summary must not be shown.
- A pregnancy that ended after the last visit: the paragraph must not still say she is pregnant.
- A visit with no diagnosis, no blood pressure, no plan: the row still prints and says nothing false.
- Haiku down, slow, refusing or answering nonsense: save and card both keep working.
- Instructions typed inside a complaint: treated as data.
