# Buat Gambar (Tahap 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. The owner approved Stage 1 on 25 December 2026.

**Goal:** a test patient writes a request in Indonesian and gets one fictional baby or family picture in the portal.

**Architecture:** Haiku turns the request into fixed English fields; the server checks them, composes the prompt, calls BytePlus once, lets Haiku inspect the result, and stores it in private R2. Generation runs in the background and the page polls.

**Tech Stack:** Express, MySQL, `@anthropic-ai/sdk`, sharp, multer, R2, plain browser JS.

**Spec:** `docs/superpowers/specs/2026-12-25-portal-image-generation-design.md` (sections up to and including "Aturan server"; Stage 2 is not approved).

## Global Constraints

- Off by default: `PATIENT_IMAGE_LIVE`, `PATIENT_IMAGE_TRANSLATE_LIVE`; empty `PATIENT_IMAGE_PATIENTS` = nobody.
- Per account per day: 5 images, 3 failed attempts, 15 translations. All accounts: `PATIENT_IMAGE_DAILY_LIMIT` (20) attempts.
- The patient never sees a provider name, link or raw error. The patient's text is never stored, logged or sent to the image provider.
- Model `dola-seedream-5-0-flash-260915`, size `864x1152`, `b64_json`, watermark on. Never resend automatically.
- Texts, limits and rules as in the spec.

## Review Focus

- The backend restarts while a picture is being made: the row must not stay "generating" and block the patient.
- Two taps on "Buat gambar": one paid call.
- "telanjang kaki" and "mandi bola" are not refused by the word list.
- The result cannot be inspected: nothing is shown.
- Another patient's request id: 404.

## Tasks

### Task 1: table, limits and gate
Files: `migrations/20261225_patient_images.sql`, `constants/patientImage.js`, `services/patientDeletion.js`.
- [x] Test `PatientImageRules.test.js`: gate closed for an empty list, a missing key or either switch off.

### Task 2: pure rules
Files: `services/PatientImageRules.js`, `templates/patient-image-rules.md`, `tests/fixtures/patient-image-cases.json`.
Produces: `cleanRequest(text)`, `unsafeRequest(text)`, `fieldProblems(output)`, `composePrompt(output)`, `suggestionFrom(ringkasan)`, `OUTPUT_SCHEMA`.
- [x] Test each rule, and that no allowed request of the 72 cases is refused by the word list.

### Task 3: Haiku and image provider
Files: `services/PatientImageAi.js` (`translate({text, reference})`, `inspect(jpeg)`), `services/PatientImageProvider.js` (`generate(prompt)` -> JPEG buffer without metadata).
- [x] Test: one retry on a bad field, no retry on refusal, exact request body, moderation and timeout codes.

### Task 4: service, routes and registration
Files: `services/PatientImageService.js`, `routes/patient-images.js`, `server.js`, `security/patientRouteAccess.js`, `.env.example`.
Routes under `/api/patient/images`: `GET /status`, `POST /translate`, `GET /`, `GET /:id`, `POST /:id/generate`, `GET /:id/file`.
- [x] Test limits, ownership, double tap, stale rows and that no provider name leaves the server.

### Task 5: page
Files: `public/buat-gambar.html`, `public/scripts/buat-gambar.js`, `public/styles/buat-gambar.css`, `CACHE_VERSION`.
- [x] Check in a real browser at phone size with a fake API.

### Task 6: verify
- [x] Full unit suite on base and head: 7090 pass, the same 6 tests fail on both.
- [ ] On the server: `scripts/verify-patient-images-isolated.js`; `scripts/check-patient-image-rules.js` runs the 72 cases through the real API (needs the key, run on the server).
