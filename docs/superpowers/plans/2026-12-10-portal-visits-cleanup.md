# Portal Riwayat Kunjungan Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** This plan makes four changes:
- Past bookings become "Tidak hadir" and leave "Jadwal Mendatang".
- The patient portal shows only SISIwanita branding.
- Each Klinik Privat visit gets one invoice PDF, with a LUNAS stamp on paid bills.
- Riwayat Kunjungan is rebuilt on the native home shell.

**Architecture:**
- A nightly cron in `appointmentScheduler.js` marks unattended past bookings `no_show`.
- A small UMD helper holds the portal's upcoming/status rules, so jest can test them.
- `pdf-generator.js` gets a shared `drawPaidStamp` and a new `generateVisitInvoice`.
- `PatientVisitHistory.getVisitInvoice` builds the combined sections.
- The page is rebuilt from the `saldo-saya.html` shell.

**Tech Stack:** Node/Express, mysql2, node-cron, pdfkit 0.17, jest; static HTML/JS patient portal.

**Spec:** `docs/superpowers/specs/2026-12-10-portal-visits-cleanup-design.md`

## Global Constraints

- **Timezone and dates:**
  - All dates are WIB.
  - Never use `toISOString()` for date-only values. Use local Y-M-D (CLAUDE.md §14).
  - Cron jobs use `{ timezone: 'Asia/Jakarta' }`.
- **No-show job:**
  - It sends **no patient notification**.
  - It touches only `status IN ('confirmed','pending')` with `appointment_date < CURDATE()`.
- **Patient responses:**
  - Patient-facing responses keep the no-cache headers.
  - Patient routes stay whitelisted in `security/patientRouteAccess.js`. No new route is added, so no whitelist change is expected.
- **Invoice:**
  - The invoice is read-only. It never writes `invoice_url` or `printed_at`.
  - It includes only portal-visible bills: paid, or confirmed/cancelled with `portal_shown_at`. Use `isPortalShown` from `constants/clinicBillPortal.js`. Cancelled bills are left out of the combined PDF.
- **Copy:**
  - Badge text is "Tidak hadir".
  - The stamp text is "LUNAS". Unpaid section note: "Belum dibayar".
  - Hero title "Kunjungan saya.", right button "Booking" → `/booking-klinik.html`.
- **Visit card:** Klinik Privat visit card has no logo. The badge reads "Klinik Privat". Hospital logos stay.
- **Logos:**
  - Replacements: icon `/images/pwa-icons/sw2v8-any-192x192.png`, wordmark `/images/bg/sisiwanita.svg` (light backgrounds), `/images/swlogowhite.svg` (dark backgrounds).
  - The staff panel (`staff/public`) is not touched.
- **Pinch-zoom:** every patient page keeps `maximum-scale=1.0, user-scalable=no` (`WebHardeningPlan.test.js`).
- **Size budget:** `patient-menu-shell.js` is < 176000 bytes. Do not add to it.
- **Patient cache version:**
  - New version string: `20261210riwayat4`.
  - Replace the previous one (`20261210judul1`) in every file under `public/` and in tests that pin it.
- **Commits:** never add a "Co-Authored-By" line (CLAUDE.md).
- **Tests:**
  - Run them from `staff/backend`: `JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false <pattern>`.
  - Full-suite baseline: 14 failing suites / 87 tests (Puppeteer, visual and perf suites). Compare the failing list base vs head.

## Review Focus

1. **A visit already happened but the booking has no `appointment_id` link** (the visit was made from Kelola Pasien). The job must not mark it no_show. Task 1 covers this with the same-patient-same-date check.
2. **A booking dated today** must stay upcoming all day, including after midnight UTC (07:00 WIB). Task 2 has a test with today = the booking date.
3. **A visit whose only bills are unshown or cancelled** must not show "Lihat Invoice". The endpoint returns 404, not an empty PDF. Covered in Tasks 4 and 5.
4. **A visit with more bills than fit on one page.** The combined PDF must flow onto a new page instead of drawing off-page. Task 4 has a 12-section test that asserts page count > 1.
5. **Old deep links.** `?tagihan=<mr>&tambahan=<id>` still opens the bill modal, and `?mr=<mr>` scrolls to the card without errors. Task 5 covers both.

---

### Task 1: Nightly no-show job

**Files:**
- Modify: `staff/backend/services/appointmentScheduler.js` (new function after `startPracticeConfirmationExpiryJob`, registered in `initSchedulers`, exported)
- Test: `staff/backend/tests/unit/NoShowScheduler.test.js` (copy the mock header of `ClinicConfirmationScheduler.test.js`)

**Interfaces:**
- Produces: `markPastBookingsNoShow(): Promise<number>` (rows updated). Cron `'30 0 * * *'`, `{ timezone: 'Asia/Jakarta' }`, registered as `startNoShowJob()` from `initSchedulers`.

- [ ] **Step 1: Write the failing tests**

```js
test('no-show job is scheduled 00:30 WIB', () => {
    initSchedulers();
    expect(cron.schedule.mock.calls.map(([e, , o]) => [e, o && o.timezone]))
        .toContainEqual(['30 0 * * *', 'Asia/Jakarta']);
});

test('marks only past confirmed/pending bookings without a visit, no notification', async () => {
    db.query.mockResolvedValueOnce([{ affectedRows: 3 }]);
    await expect(markPastBookingsNoShow()).resolves.toBe(3);
    const sql = db.query.mock.calls[0][0];
    expect(sql).toMatch(/UPDATE sunday_appointments\s+sa\s+SET sa\.status = 'no_show'/);
    expect(sql).toMatch(/sa\.appointment_date < CURDATE\(\)/);
    expect(sql).toMatch(/sa\.status IN \('confirmed', 'pending'\)/);
    expect(sql).toMatch(/NOT EXISTS[\s\S]*scr\.appointment_id = sa\.id/);
    expect(sql).toMatch(/NOT EXISTS[\s\S]*scr\.patient_id = sa\.patient_id[\s\S]*DATE\(scr\.created_at\) = sa\.appointment_date/);
    expect(createPatientNotification).not.toHaveBeenCalled();
});

test('a failing query is logged, never thrown from the cron callback', async () => {
    initSchedulers();
    const cb = cron.schedule.mock.calls.find(([e]) => e === '30 0 * * *')[1];
    db.query.mockRejectedValueOnce(new Error('db down'));
    await expect(cb()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false NoShowScheduler`. Expected: FAIL (`markPastBookingsNoShow` is not a function).

- [ ] **Step 3: Implement `markPastBookingsNoShow` and `startNoShowJob`**

- The function is one `UPDATE sunday_appointments sa SET sa.status = 'no_show', sa.updated_at = NOW() WHERE ...` matching the test.
- It needs two `NOT EXISTS (SELECT 1 FROM sunday_clinic_records scr ...)` subqueries:
  - one on `appointment_id`
  - one on `patient_id` + `DATE(scr.created_at)`
- First check that `sunday_appointments.updated_at` exists in `migrations/` and that `sunday_clinic_records` has `created_at`. If `updated_at` is missing, drop it from the SET and the test.
- `startNoShowJob` wraps the call in try/catch and logs `[Scheduler] No-show job marked N booking(s)`.

- [ ] **Step 4: Run the tests again**

Run the same command. Expected: PASS. Also run `ClinicConfirmationScheduler`: PASS.

- [ ] **Step 5: Commit**

`git add services/appointmentScheduler.js tests/unit/NoShowScheduler.test.js && git commit -m "feat(booking): nightly job marks unattended past bookings no_show (no notification)"`

---

### Task 2: Upcoming/status rules helper

**Files:**
- Create: `public/scripts/visit-booking-rules.js` (UMD: `window.VisitBookingRules` and `module.exports`)
- Test: `staff/backend/tests/unit/VisitBookingRules.test.js`

**Interfaces:**
- Produces:
  - `todayWib(now?: Date): 'YYYY-MM-DD'`: local components; the server and phones run in WIB.
  - `isUpcomingBooking(booking, today: string): boolean`: true when status ∈ {confirmed, pending, pending_confirmation} and `String(booking.appointment_date).slice(0,10) >= today`.
  - `bookingStatusInfo(status): { label, tone, icon }`. Map:

    | status | label | tone |
    |---|---|---|
    | confirmed | Dikonfirmasi | info |
    | pending | Menunggu Konfirmasi | warning |
    | pending_confirmation | Menunggu Konfirmasi | warning |
    | cancelled | Dibatalkan | danger |
    | completed | Selesai | success |
    | no_show | Tidak hadir | muted |
    | unknown | the status itself | muted |

- [ ] **Step 1: Write the failing tests**

```js
const R = require('../../../../public/scripts/visit-booking-rules.js');
test('a booking dated today is upcoming, yesterday is not', () => {
    expect(R.isUpcomingBooking({ status: 'confirmed', appointment_date: '2026-12-10' }, '2026-12-10')).toBe(true);
    expect(R.isUpcomingBooking({ status: 'confirmed', appointment_date: '2026-12-08' }, '2026-12-10')).toBe(false);
    expect(R.isUpcomingBooking({ status: 'confirmed', appointment_date: '2026-12-10T00:00:00.000+07:00' }, '2026-12-10')).toBe(true);
});
test('no_show and cancelled are never upcoming', () => {
    expect(R.isUpcomingBooking({ status: 'no_show', appointment_date: '2026-12-20' }, '2026-12-10')).toBe(false);
});
test('no_show shows as Tidak hadir', () => {
    expect(R.bookingStatusInfo('no_show')).toMatchObject({ label: 'Tidak hadir', tone: 'muted' });
    expect(R.bookingStatusInfo('weird')).toMatchObject({ label: 'weird', tone: 'muted' });
});
test('todayWib uses local date parts', () => {
    expect(R.todayWib(new Date(2026, 11, 10, 0, 30))).toBe('2026-12-10');
});
```

Before writing the helper, check how `/api/sunday-appointments/my-bookings` serializes `appointment_date` (`routes/sunday-appointments.js:603-642`). If it is a JS Date serialized as UTC ISO (`2026-12-09T17:00:00.000Z`), the helper must parse it with `new Date()` and take local parts instead of `slice(0,10)`. Add a test for that exact shape.

- [ ] **Step 2: Run the tests and confirm they fail.** Expected: FAIL (module not found).
- [ ] **Step 3: Implement the helper** (plain ES5-compatible, no dependencies).
- [ ] **Step 4: Run the tests again.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(portal): booking upcoming/status rules with date check and Tidak hadir`

---

### Task 3: SISIwanita logos in the patient portal

**Files:**
- Modify:
  - `staff/backend/constants/visitLocations.js`: `klinik_private.logo: null`
  - every `public/**` reference listed in the spec §2 table (favicon/apple-touch links in about 17 pages, the visible `<img>`s, `antrian.html:1646`, `scripts/vitamin-notifications.js`, `sw.js` precache)
- Test: `staff/backend/tests/unit/PatientPortalNoDibyaLogo.test.js`

**Interfaces:**
- Produces: `VISIT_LOCATION_CONFIG.klinik_private.logo === null`. Readers must already treat a falsy logo as "badge only"; check `PatientVisitHistory.listVisits` (`location_logo`) and the staff visit list before relying on that.

- [ ] **Step 1: Write the failing test.** It walks `public/` (`*.html`, `*.js`, `*.webmanifest`; skip `node_modules`, `vendor`, `*.min.js`). It asserts that no file content matches:

  `/(logo-dokter-dibya|dibya-logo|dokterdibya-logo|dokterdibya-white|logo-dibya|dibyablacklogo|DIBYA\.svg|dokterDIBYA\.svg|db-logo\.png|db-black\.svg|db-white\.svg|images\/logo-white\.svg)/`

  A second test: `require('../../constants/visitLocations').VISIT_LOCATION_CONFIG.klinik_private.logo` is `null`.
- [ ] **Step 2: Run the test and confirm it fails.** The failure lists the offending files.
- [ ] **Step 3: Replace each reference.**
  - Icon links become `/images/pwa-icons/sw2v8-any-192x192.png`. Apple-touch-icon becomes `/images/pwa-icons/sw2v8-any-180.png`; confirm the file exists, else use the 192 icon.
  - A logo `<img>` on a dark or colored background becomes `/images/swlogowhite.svg`; on a light background, `/images/bg/sisiwanita.svg`.
  - Any `alt` naming Dibya becomes `alt="SISIwanita"`.
  - Visible text "Dr. Dibya Private Clinic" next to a replaced logo becomes "SISIwanita".
  - Do not change text that refers to dr. Dibya as the doctor.
  - Remove the dropped files from the `sw.js` precache list and add none.
- [ ] **Step 4: Run the tests again.** Run the new test plus `PatientPortalHeaderBranding|WebHardeningPlan|PatientVisitHistory`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(portal): SISIwanita logos replace dr. Dibya logos on every patient page`

---

### Task 4: LUNAS stamp and combined visit invoice PDF

**Files:**
- Modify: `staff/backend/utils/pdf-generator.js`
- Modify: `staff/backend/services/PatientVisitHistory.js` (`getVisitInvoice`, new `loadVisitInvoiceSections`)
- Modify: `staff/backend/routes/patient-visits.js` (both invoice routes call the combined path; update the header comment)
- Test: `staff/backend/tests/unit/VisitInvoicePdf.test.js`; extend `PatientVisitHistoryLabels.test.js` or the existing PatientVisitHistory suite for the service

**Interfaces:**
- Produces `PdfGenerator#drawPaidStamp(doc, { x, y, size = 28 })`:
  - red (`#c62828`) bordered rounded box with "LUNAS"
  - rotated −15° around its centre
  - opacity 0.85, saved/restored with `doc.save()`/`doc.restore()`
- `generateInvoice` calls `drawPaidStamp` once when `billingData.status === 'paid'`, near the totals. Unpaid and cancelled output is unchanged.
- Produces `PdfGenerator#generateVisitInvoice(visit, patientData) → Promise<{ filename, r2Key, url, size }>`:
  - `visit = { mrId, visitDate, sections: [{ title, reference, items:[{name,qty,subtotal}], total, saldoUsed, paymentLabel, paidAt, status }], grandTotal }`
  - A5 (`size: 'A5'`, margin 28).
  - Header: "SISIwanita", the clinic address line and SIP as in `generateInvoice`, title "Invoice Kunjungan", MR id, visit date.
  - Per section: title (`Tagihan Utama` / `Tagihan Tambahan T01`…), item rows, total, "Saldo dipakai" when > 0, payment label.
  - A paid section gets `drawPaidStamp`; otherwise the italic note "Belum dibayar".
  - Before each section, if `y + estimatedHeight > page.height - margin`, call `doc.addPage()` and reset `y`.
  - Footer: "Total kunjungan" = grandTotal.
  - Filename: `${mrId}-kunjungan-inv-${Date.now()}.pdf`, uploaded to `invoices/${getDateFolder()}`.
- Produces `PatientVisitHistory#getVisitInvoice(patientId, mrId)`. The old `additionalId` argument is accepted and ignored; the result is always the combined PDF.
  - Sections: main bill, then additional bills ordered by `id`, excluding `cancelled` and bills that are not portal-shown.
  - Each section reuses the existing per-bill loaders, the saldo/online labels (`billPaymentLabel`) and `parseItem`.
  - Zero sections → `billNotFound()` (404).
  - Cache key: `['visit', mrId, ...sections.map(s => [s.id, s.status, s.updated_at, s.saldoUsed, itemsHash(s.items)].join('/')), localDateKey(now())].join(':')`.

- [ ] **Step 1: Write the failing tests**

Mock `r2Storage.uploadFile` to capture the buffer. Count `/Type /Page\b` occurrences to get pages, and search the uncompressed text with `doc` `compress: false` (pass an option to the constructor through an env/test flag only if needed, or assert via a `doc.text` spy).

```js
test('paid section gets a LUNAS stamp, unpaid gets Belum dibayar', async () => {
    const textSpy = jest.spyOn(PDFDocument.prototype, 'text');
    await gen.generateVisitInvoice(visit([{ status: 'paid' }, { status: 'confirmed' }]), patient);
    const texts = textSpy.mock.calls.map(c => c[0]);
    expect(texts.filter(t => t === 'LUNAS')).toHaveLength(1);
    expect(texts).toContain('Belum dibayar');
    expect(texts).toContain('Invoice Kunjungan');
});
test('12 sections flow onto more than one page', async () => {
    const addPage = jest.spyOn(PDFDocument.prototype, 'addPage');
    await gen.generateVisitInvoice(visit(Array.from({ length: 12 }, () => ({ status: 'paid' }))), patient);
    expect(addPage).toHaveBeenCalled();
});
test('cashier invoice of a paid bill is stamped, unpaid is not', async () => {
    const stamp = jest.spyOn(gen, 'drawPaidStamp');
    await gen.generateInvoice({ ...bill, status: 'paid' }, patient, { mrId: 'DRD1' });
    await gen.generateInvoice({ ...bill, status: 'confirmed' }, patient, { mrId: 'DRD1' });
    expect(stamp).toHaveBeenCalledTimes(1);
});
```

Service tests, with fake db rows:
- main paid + additional paid + additional cancelled + additional confirmed but not shown → `generateVisitInvoice` gets 2 sections.
- only unshown or cancelled bills → rejects with status 404.
- the same call twice on the same day → `generateVisitInvoice` is called once (cache).
- `getVisitInvoice(p, mr, 31)` gives the same sections as `getVisitInvoice(p, mr)`.

- [ ] **Step 2: Run the tests and confirm they fail.**

Run `VisitInvoicePdf|PatientVisitHistory`. Expected: FAIL.

- [ ] **Step 3: Implement** `drawPaidStamp`, the stamp in `generateInvoice`, `generateVisitInvoice`, `loadVisitInvoiceSections`, the new `getVisitInvoice`, and the route wiring. Keep the existing per-bill loaders and add none.

- [ ] **Step 4: Run the tests again.**

Run the same plus `CancelledInvoicePdf|InvoiceOnlinePaymentLine|InvoiceQrisPdf|PatientVisit`. Expected: PASS.

Then generate one real PDF locally with a stubbed `r2Storage` that writes the file into the scratchpad. Open it with Read and check the stamp position and page flow by eye.

- [ ] **Step 5: Commit** `feat(invoice): one invoice per visit with LUNAS stamp; cashier reprint of a paid bill stamped too`

---

### Task 5: Riwayat Kunjungan on the native shell

**Files:**
- Rewrite: `public/riwayat-kunjungan.html` (base it on `public/saldo-saya.html`: same `<head>` links, `data-trial-nav="off"`, `__patientTrialHeaderInstalled`, topbar markup, bottom nav markup and the scripts that drive them; copy the bottom nav and its scripts from `saldo-saya.html`)
- Tests to keep passing (update their string expectations where the markup legitimately moved):
  - `PatientWalkInPortal`
  - `ClinicBillModalUi`
  - `GuidedTourUi`
  - `PatientPopupNotifications`
  - `PatientPortalHeaderBranding`
  - `displayDateTimeContract`
  - `ClinicBillAutoPay`
- Test: new `staff/backend/tests/unit/RiwayatKunjunganPage.test.js` (source assertions)

**Interfaces:**
- Consumes:
  - `VisitBookingRules` (Task 2), loaded via `<script src="/scripts/visit-booking-rules.js?v=20261210riwayat4">`
  - `location_logo` can be null (Task 3)
  - `GET /api/patient/visits/:mrId/invoice` returns the combined PDF (Task 4)

- [ ] **Step 1: Write the failing test**

```js
const src = read('public/riwayat-kunjungan.html');
test('native shell, no legacy retrofit', () => {
    expect(src).toMatch(/id="home-topbar"/);
    expect(src).toMatch(/id="home-bottom-nav"/);
    expect(src).not.toMatch(/legacy-tool-retrofit|patient-tool-retrofit\.js|class="nav-bar"/);
    expect(src).toMatch(/<h1 class="hero-title">Kunjungan saya\.<\/h1>/);
    expect(src).toMatch(/href="\/booking-klinik\.html"[\s\S]{0,200}Booking/);
});
test('upcoming uses the date rule and no_show renders', () => {
    expect(src).toMatch(/VisitBookingRules\.isUpcomingBooking\(/);
    expect(src).toMatch(/VisitBookingRules\.bookingStatusInfo\(/);
});
test('card is not tappable, one Lihat Invoice per visit, Bayar only when unpaid', () => {
    expect(src).not.toMatch(/Ketuk untuk melihat tagihan|data-open-bill|openBillSheet/);
    expect(src).toMatch(/Lihat Invoice/);
    expect(src).toMatch(/Bayar tagihan/);
});
test('deep links still work', () => {
    expect(src).toMatch(/get\('tagihan'\)/);
    expect(src).toMatch(/get\('tambahan'\)/);
    expect(src).toMatch(/get\('mr'\)[\s\S]{0,400}scrollIntoView/);
});
test('zoom lock kept', () => {
    expect(src).toMatch(/maximum-scale=1\.0, user-scalable=no/);
});
```

- [ ] **Step 2: Run the tests and confirm they fail.**

- [ ] **Step 3: Rebuild the page.**

Hero: status chip "Riwayat", title "Kunjungan saya.", note "Jadwal booking dan tagihan kunjungan Anda.", right button "Booking".

Keep:
- the tabs Semua / Akan Datang / Selesai
- the two fetches
- `renderBookingCard`, with status from `bookingStatusInfo` and the walk-in rules
- `renderVisitCard`
- the "Dibatalkan" list
- the guided tour hook
- the `ClinicBillModal` script

Bookings:
- Upcoming = `isUpcomingBooking(b, todayWib())`.
- Past `no_show` bookings appear in "Riwayat Selesai", newest first, with the grey "Tidak hadir" badge.
- Past bookings still `confirmed`/`pending` (before the job runs) appear there too, with their status badge.

Klinik Privat visit card:
- Remove the tappable class, the hint text and the bill sheet code.
- "Lihat Invoice" (one button, `window.viewInvoice(mrId)`) shows when the visit has a paid bill or a confirmed portal-visible bill. Use the fields `/api/patient/visits` already returns for the card today; read `listVisits` and reuse them.
- "Bayar tagihan" shows when a bill is confirmed and unpaid. It opens `ClinicBillModal` for the first unpaid bill (main, then additional by id) through the same `openBillModal` call the deep link uses.
- If `listVisits` does not expose which additional bill is unpaid, add `unpaid_bill: { mr_id, additional_billing_id|null } | null` to its visit rows in `PatientVisitHistory.listVisits`, with a unit test.

Deep links:
- `?tagihan=&tambahan=` opens the modal as today.
- `?mr=` scrolls to `[data-visit-card="<mr>"]` and briefly highlights it.

Bump the patient version: `20261210judul1` → `20261210riwayat4` across `public/` and the tests that pin it (grep both).

- [ ] **Step 4: Run the tests again.**

Run the new test plus every suite listed under Files plus `WebHardeningPlan|PatientVisitHistory|VisitBookingRules`. Expected: PASS.

Then serve `public/` locally (Python server on a free port, as in memory `local_staff_ui_harness`) with mocked API responses. Check the page in the built-in browser at 375 px and 1280 px:
- the topbar and bottom nav match `saldo-saya.html`
- the past booking is not under Jadwal Mendatang
- no Dibya logo appears

- [ ] **Step 5: Commit** `feat(portal): Riwayat Kunjungan on the native shell, one invoice button, past bookings out of upcoming; patient 20261210riwayat4`

---

### Task 6: Deploy and verify live

**Files:** CLAUDE.md (new §60), memory files.

- [ ] **Step 1:** Run the full unit suite on base `3e6321d88` and on head, and compare the failing lists. Only the 14 baseline suites may fail.
- [ ] **Step 2:** Push the branch, ff-merge to `main`, deploy by bundle (CLAUDE.md §42), then reload the backend as root.
- [ ] **Step 3:** Verify live:
  - `curl -s https://sisiwanita.id/riwayat-kunjungan.html | grep -c home-topbar` ≥ 1, and the live `sw.js` carries `20261210riwayat4`.
  - pm2 logs show the no-show job registered.
  - With a short patient JWT for P2026669:
    - `GET /api/patient/visits/DRD1780/invoice` → 200, and the PDF has "LUNAS" on 5 sections (main + T01–T04).
    - `/api/sunday-appointments/my-bookings` still returns the 08-12 walk-in.
- [ ] **Step 4:** Run the job once by hand on the VPS:
  - First, a dry-run SELECT with the same WHERE. It must list only the walk-in booking 2160 (or other unattended past rows), with no patient that has a record on that date.
  - Then run `node -e "require('./services/appointmentScheduler').markPastBookingsNoShow().then(console.log)"` and confirm the portal shows "Tidak hadir".
  - Report the dry-run list to Boss before the UPDATE if it contains more than Test Pasien rows.
- [ ] **Step 5:** Write CLAUDE.md §60 (job rule, logo rule, combined invoice, page shell, versions), commit, push.
