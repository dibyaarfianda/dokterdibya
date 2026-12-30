# NIK Pasien (tahap 1 dan 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. The user asked for direct execution in this session.

**Goal:** Patients enter their NIK at registration, in Profil and before a Klinik Privat booking; staff see it masked and record the KTP check.

**Architecture:** One table `patient_identities` behind one service. Rules shared by portal and server in one UMD file. The portal form is one script used by three pages. Staff use a separate router and one panel in the patient detail window.

**Tech Stack:** Express, mysql2 (MariaDB 10.11), plain browser scripts, jest.

**Spec:** `docs/superpowers/specs/2026-12-30-patient-nik-design.md`

## Global Constraints

- No SATUSEHAT, BPJS or Medify call. The full NIK never leaves the server except through the logged staff "Lihat NIK".
- NIK never in logs, URLs, patient lists or AI text. Patient id only from the token.
- Gates: `PATIENT_NIK_LIVE`, `PATIENT_NIK_PATIENTS` (ids, empty = everyone), `PATIENT_NIK_BOOKING_LIVE`. All off at deploy; off = old behaviour.
- `patient-menu-shell.js` and `index-adminlte.html` have byte budgets: no markup there.
- Versions: patient `20261230nik1`, staff `v618`.

## Review Focus

- NIK pasted with spaces or dots → accepted. (Task 1)
- Patient turning 17 today with "NIK ibu" → asked for her own. (Task 1, 2)
- Patient without a birth date → asked in the same form; an existing date is never overwritten. (Task 2)
- Old open booking page without the form → a clear message, not "Slot sudah terisi" (never 409). (Task 3)
- Identity table or query fails → booking still works. (Task 3)

## Task 1: Shared rules

**Files:** create `public/scripts/nik-rules.js`; test `tests/unit/NikRules.test.js`.
**Produces:** `NikRules.cleanNik(value)`, `maskNik(nik)`, `ageOn(birthYmd, todayYmd)`, `birthDateMatches(nik, birthYmd)` → `true|false|null`, `validateIdentity({nik, owner, no_nik_reason}, {birthDate, today})` → `{valid, message, field, value}`, `NO_NIK_REASONS`.

- [ ] Tests: 16 digits, spaces/dots, letters, same digits, woman day+40, 2000s year, age exactly 17, `none` with and without reason. Run, fail, implement, pass.

## Task 2: Table, service, routes

**Files:** create `migrations/20261230_patient_identities.sql`, `services/PatientIdentity.js`, `routes/patient-identity.js` (`GET|PUT /api/patient/identity`), `routes/patient-identities.js` (staff: `GET /:id`, `POST /:id/reveal`, `PUT /:id`, `POST|DELETE /:id/check`); modify `server.js`, `security/patientRouteAccess.js`, `config/accessControlRegistry.js`, `services/patientDeletion.js`, `services/PatientMergeService.js`, `services/EmergencyCard.js`; tests `PatientIdentity.test.js`, `PatientIdentityRoutes.test.js`.
**Produces:** `createPatientIdentity({db, env, clock, reviewAccounts})` with `isOpenFor(id)`, `isRequiredFor(id)`, `getForPatient(id)`, `saveByPatient(id, body)`, `saveAtRegistration(id, value)`, `bookingBlocked(id)`, `getForStaff(id)`, `reveal(id)`, `saveByStaff(id, body, actor)`, `markChecked(id, method, actor)`, `clearCheck(id)`; `PatientIdentityError {status, code, field}`.

- [ ] Tests: masked view, 3 changes a day, check cleared on change, stale check after a name change, duplicates, birth date filled only when empty, gates. Run, fail, implement, pass.

## Task 3: Registration and booking on the server

**Files:** modify `routes/patients-auth.js` (`complete-profile`, `complete-profile-full`), `routes/patient-intake.js`, `routes/sunday-appointments.js`; test `PatientIdentityEnforcement.test.js`.

- [ ] `complete-profile` answers 400 `NIK_REQUIRED` / `field: 'nik'` when required and missing or invalid; `/book` answers 400 `NIK_REQUIRED` "Lengkapi NIK di sisiwanita.id sebelum booking."; a service failure lets the booking through.

## Task 4: Portal pages

**Files:** create `public/scripts/patient-nik-form.js`; modify `complete-profile.html`, `js/complete-profile-v3.js`, `profil.html`, `booking-klinik.html`, `privacy-policy.html`, versions; test `PatientNikFormUi.test.js`.
**Produces:** `PatientNikForm.fields(host, {getBirthDate})` → `{read(), refresh()}`, `PatientNikForm.load(token)`, `PatientNikForm.open({token, state, onSaved})`.

- [ ] Browser check with a local server and a mocked API at 390x844: registration, Profil, booking blocked then continued.

## Task 5: Staff panel

**Files:** create `staff/public/scripts/shared/patient-identity-panel.js`; modify `scripts/main.js` (host in the patient detail window), staff version `v618`; test `PatientIdentityPanel.test.js`.

- [ ] Browser check on a fixture page.

## Task 6: Verify, deploy, live check

- [ ] Full unit suite compared with the base list; scratch-DB verifier `scripts/verify-patient-identity-isolated.js` on the VPS; stage `v618` → migration → ff-merge → reload; gates on for the test accounts, live check, then for everyone.
