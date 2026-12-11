# Pregnancy Dating from USG (12 December 2026)

User decision (12 Dec 2026): for a returning pregnant patient, HPHT/HPL always follow the USG, not the anamnesa.

## Rule (ongoing pregnancy only)

Candidate visits = visits of this pregnancy: `sunday_clinic_records` of the patient with `pregnancy_id` = the pregnancy, plus
unlinked `obstetri` visits created on/after the pregnancy's HPHT − 14 days. Newest first (`created_at DESC, id DESC`).
Each visit uses its newest `usg` medical record (highest version).

1. **Trimester 1:** the newest candidate visit (any location) whose `trimester_1.edd` is a valid HPL.
2. **Else current trimester:** the newest candidate visit at `klinik_private` whose tab for `current_trimester`
   (`first` / `second` / `third`) holds a valid HPL. The `screening` tab has no HPL, so such a visit is skipped.
   No other tab of that visit is used (user decision).
3. **Else** nothing: the pregnancy keeps the anamnesa dating (new patients, as before).

Valid HPL: a real date and the visit day lies 0–315 days after HPL − 280. HPHT = HPL − 280.

## Where it applies

- **Pregnancy row:** `pregnancies.hpht/hpl` of the ongoing pregnancy are set from the rule:
  - after any visit resolve that links a visit to the ongoing pregnancy (anamnesa save), and after a new pregnancy starts;
  - after any `usg` medical record save/patch/reset (post-commit, never fails the save).
  The anamnesa HPHT still decides whether the visit starts a NEW pregnancy (`decideEpisodeAction`). When USG dating
  exists, the anamnesa HPHT never changes the dating; if it differs from the USG HPHT by more than 14 days the
  pregnancy is flagged `needs_review` with "HPHT anamnesa berbeda dengan USG".
- **Anamnesa form:** for a visit with no saved anamnesa HPHT, the obstetri form fills HPHT/HPL from
  `GET /api/pregnancies/patient/:patientId/usg-dating` and shows the source ("dari USG Trimester 1, DRDxxxx").
- **Existing data:** `scripts/recompute-pregnancy-usg-dating.js` (dry-run default, `--apply`) lists every ongoing
  pregnancy whose HPL would change, with the difference in days.

## Readers affected

Everything that reads `pregnancies.hpl/hpht` (portal tracker, HPL panels, DocBoard, prepay suggestion, diagnosis).
