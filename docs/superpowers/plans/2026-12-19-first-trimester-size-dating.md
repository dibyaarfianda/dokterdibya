# Trimester 1 Size Dating Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the obstetri USG form, Trimester 1, GS and CRL are sizes in cm and the gestational age is computed from them (CRL wins over GS).

**Architecture:** Two pure functions at the top of `usg-obstetri.js` hold the formulas; the form computes on input and saves the result. The resume prints the saved result; nothing is recomputed on the server.

**Tech Stack:** Vanilla ES module (staff panel), Express/CommonJS backend, Jest.

**Spec:** `docs/superpowers/specs/2026-12-19-first-trimester-size-dating-design.md`

## Global Constraints

- HPL, HPHT and pregnancy dating are never written by this change.
- CRL range 0.2 to 8.4 cm; GS range 0.2 to 3.3 cm; outside = no age saved.
- Old records (`gs` in weeks, typed `ga_weeks`) print in the resume exactly as before.
- Staff version bump: every `v602` in `staff/public/index-adminlte.html` and `staff/public/sw.js` becomes `v603`.

## Review Focus

- Old visit opened and saved again without touching the sizes: old `gs` and `ga_weeks` survive (test in Task 1).
- CRL typed, then cleared, GS present: age falls back to GS (Task 1).
- Comma decimal or non-number in a size: no age, no crash (Task 1).
- Twins: hidden single-embryo fields never print in the resume (Task 2, existing behaviour kept).
- "Baca dari Foto" applied: age appears without typing (Task 1, `applyUSGData` calls the recompute).

---

### Task 1: Form

**Files:**
- Modify: `staff/public/scripts/sunday-clinic/components/obstetri/usg-obstetri.js`
- Test: `staff/backend/tests/unit/FirstTrimesterSizeDating.test.js` (new)

**Interfaces (produced):**
- Module-level `firstTrimesterAge(gsCm, crlCm) -> { days, source: 'crl'|'gs', text } | { outOfRange: true, source } | null`, also exposed as `usgForm.firstTrimesterAge`. `text` = `"7 minggu 0 hari"`.
- `window.updateFirstTrimesterAge(prefix)` where prefix is `t1`, `t1_a` or `t1_b`: reads `[name=<prefix>_gs_cm]`, `[name=<prefix>_crl]`; writes `[name=<prefix>_ga_text]` (visible, read-only: text + ` (dari CRL|GS)`, or `Di luar rentang rumus`), hidden `<prefix>_ga_days`, `<prefix>_ga_source`, `<prefix>_ga_weeks` (days/7, one decimal).
- Saved keys per embryo: `gs_cm, crl, ga_days, ga_source, ga_weeks, gs` (`gs` only from the hidden legacy field).

- [ ] Step 1: failing tests: `firstTrimesterAge('', '1.0')` → 49 days, crl; `('1.0', '')` → 40 days, gs; `('1.0', '1.0')` → crl; `('', '9')` and `('4', '')` → outOfRange; `('', 'abc')`, `('', '')` → null; `collectTrimester1Data` returns `gs_cm`, `ga_days`, `ga_source` and legacy `gs`; render of an old record (`gs: '6.5', ga_weeks: '7'`) contains hidden `t1_gs` value 6.5, shows `7 minggu`; no `name="t1_gs"` visible number input with unit `minggu`.
- [ ] Step 2: run, see fail.
- [ ] Step 3: implement; inputs `t1_gs_cm` / `t1_crl` get `oninput="window.updateFirstTrimesterAge && window.updateFirstTrimesterAge('t1')"`; twins likewise; `applyUSGData` calls it for `t1`, `t1_a`, `t1_b`; reader labels `t1_gs_cm: 'Kantung Kehamilan (GS)'`.
- [ ] Step 4: run, pass; run the 7 suites that load `usg-obstetri.js`.
- [ ] Step 5: commit.

### Task 2: Resume, photo reader, summary, version

**Files:**
- Modify: `staff/backend/routes/medical-records.js` (`twinLines`, trimester block ~1099-1149)
- Modify: `staff/backend/routes/usg-reader.js` (prompt `gs`, mapping)
- Modify: `staff/public/scripts/sunday-clinic/sections/usg.js` (`formatTwinEmbryoSummary`)
- Modify: `staff/public/index-adminlte.html`, `staff/public/sw.js` (v603), `CLAUDE.md` (section 93)
- Test: same new test file; `TwinPregnancyResume.test.js` unchanged and still green.

- [ ] Step 1: failing tests: resume of `{gs_cm:'1.2', crl:'1.0', ga_days:'49', ga_source:'crl'}` contains `Kantung Kehamilan (GS): 1.2 cm` and `Usia Kehamilan (dari CRL): 7 minggu 0 hari`, not `by CRL`; `ga_source:'gs'` → `dari GS`; twins the same per embryo; old record lines unchanged; twin resume drops single `gs_cm`/`ga_days`.
- [ ] Step 2: run, fail. Step 3: implement. Reader: `"gs"` = mean sac diameter raw value in cm → `formData.t1_gs_cm`; no `t1_ga_weeks` for the first trimester.
- [ ] Step 4: full unit suite, compare failures with base.
- [ ] Step 5: commit, push, deploy (stage v603 first), check live.
