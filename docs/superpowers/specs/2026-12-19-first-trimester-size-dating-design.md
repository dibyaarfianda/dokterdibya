# Trimester 1: GS and CRL as sizes, automatic gestational age

Date: 2026-12-19. Approved by the user in chat (HPL stays manual).

## Why

Staff copy the sizes from the USG screen. They should not work out or type the gestational age.

## What changes

Obstetri USG form, tab Trimester 1, single embryo and each twin embryo (A, B):

- **GS** is the mean sac diameter in **cm** (was weeks). Saved as `gs_cm`.
- **CRL** stays in **cm** (`crl`).
- **Usia Kehamilan** is read-only and computed:
  - CRL filled: from CRL. GS is ignored.
  - Only GS filled: from GS.
  - Shown as `7 minggu 0 hari (dari CRL)` or `5 minggu 5 hari (dari GS)`.
  - Size outside the formula range: `Di luar rentang rumus`, nothing saved.
- **HPL stays manual.** Nothing here writes HPL, HPHT or the pregnancy dating.

## Formulas

- CRL (Hadlock 1992, CRL in cm, result in weeks):
  `exp(1.684969 + 0.315646 c − 0.049306 c² + 0.004057 c³ − 0.000120456 c⁴)`.
  Days = round(weeks × 7). Used for CRL 0.2 to 8.4 cm.
  Source of the coefficients: PMC4387083 table 1 (seen 2026-12-19); the original Radiology paper was not read.
- GS: days = mean sac diameter in mm + 30. Used for GS 0.2 to 3.3 cm (up to 9 weeks).
  Widely used rule; its original author was not verified.

## Saved data (`usg.trimester_1`, and each of `embryos.a|b`)

- `gs_cm`, `crl` (sizes), `ga_days` (number as text), `ga_source` (`crl` | `gs`),
  `ga_weeks` (weeks with one decimal, for older readers).
- Old records keep `gs` (weeks) and a typed `ga_weeks`. The form carries the old `gs` in a hidden
  field and shows it as a note, so saving an old visit again does not lose it.

## Resume medis

- `gs_cm`: `Kantung Kehamilan (GS): 1.2 cm`. Old `gs`: `… minggu`, as before.
- With `ga_days`: `Usia Kehamilan (dari CRL): 7 minggu 0 hari` (or `dari GS`).
  Without: the old line `Usia Kehamilan (by CRL): N minggu`.

## Baca dari Foto

- The reader returns the GS size in cm into `t1_gs_cm`; it no longer fills the Trimester 1 gestational age.
  The form computes the age after the values are applied.

## Approaches considered

1. Compute in the form and save the result (chosen): the resume prints what staff saw; one formula in one place.
2. Compute again on the server for the resume: two copies of the formula, and old records would change.
3. Fill HPL from the computed age: rejected by the user; it would move the pregnancy dating.

## Not in scope

Trimester 2 and 3 fields, the portal tracker, HPL, the old `sections/usg.js` form.
