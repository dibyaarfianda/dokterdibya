# Clinic Bill in the Portal After Invoice Print — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Klinik Privat bill reaches the patient's phone at the first invoice print; the patient opens an invoice-like modal, taps Bayar and picks Virtual Account, QRIS or cash; the cashier is passive and sees the choice; the portal keeps a transaction history with invoices; patients and staff get an in-app guided tour.

**Architecture:** Two new marker columns (`portal_shown_at`, `patient_cash_chosen_at`) on both bill tables plus `payment_method` on the main bill drive every rule. Backend rules live in the existing services (`CheckupPrepayService`, `PatientVisitHistory`, `ClinicBillAutoPay`, `services/sunday-clinic/billing.js`); the portal gets one new module (`clinic-bill-modal.js`) used by the home pop up and Riwayat Kunjungan, and the existing pay page keeps showing the VA number / QR. Guided tours are small self-made modules.

**Tech Stack:** Node/Express, MySQL (mysql2), Jest, pdfkit + `qrcode@1.5.4` (both already in `staff/backend/package.json`), vanilla JS portal and AdminLTE staff panel.

**Spec:** `docs/superpowers/specs/2026-12-10-clinic-bill-portal-after-invoice-design.md` (read it; sections 1–7 and 4a copy are binding).

## Global Constraints

- Schema changes only in `staff/backend/migrations/20261210_clinic_bill_portal_shown.sql`; no `CREATE/ALTER` in backend `.js` (StaffPanelWave6StartupSchema test).
- Patient routes take the patient id from `req.patient.id` only, send no-store headers, and must be whitelisted in `staff/backend/security/patientRouteAccess.js` (the test checks every route of a patient router).
- Byte budgets: `staff/public/index-adminlte.html` < 315000, `public/scripts/patient-menu-shell.js` < 176000 (29 bytes left: do not touch it; load new code from separate modules).
- Lock order unchanged: bill row → `lockLiveBalances` → ledger.
- Copy exactly as spec 4a/6/7; patient copy never says "order", "gateway", "callback".
- Pop up / push title: `Tagihan Klinik Privat dr. Dibya`; additional: `Tagihan Tambahan Klinik Privat dr. Dibya`; no amount sentence.
- QRIS expiry 60 min, VA 180 min (unchanged).
- Version bumps at the end only (Task 9): staff `v535` or next free (check `/var/www/dokterdibya-staff-releases` first), patient `20261210bayar1`.
- Commit messages: no `Co-Authored-By` line (CLAUDE.md).
- Local jest: junction `staff/backend/node_modules` → `D:\DAF-PROJECT\DOKTERDIBYA\staff\backend\node_modules` (`cmd //c "mklink /J node_modules D:\DAF-PROJECT\DOKTERDIBYA\staff\backend\node_modules"` in `staff/backend`), run `JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false <pattern>`, remove the junction with `cmd //c "rmdir node_modules"` before committing.

## Review Focus

1. A bill confirmed before the deploy (no print yet) must stay visible: migration backfill covers every confirmed/paid/cancelled row — test the SQL in Task 1.
2. Reprinting an invoice must never notify again, and printing a cancelled bill must never set `portal_shown_at` — Task 2 tests.
3. A patient choosing cash while an online payment is open must be warned, and a later online checkout must clear the cash choice — Task 3 tests.
4. Another patient's MR on the cash and invoice routes must answer 404, not 403/500 — Tasks 3 and 5 tests.
5. A QR must never be printed or shown for an expired or paid QRIS order — Task 6 test.

---

### Task 1: Migration and visibility rule

**Files:**
- Create: `staff/backend/migrations/20261210_clinic_bill_portal_shown.sql`
- Modify: `staff/backend/services/CheckupPrepayService.js` (`findBillRow` ~540, `findAdditionalBillRow` ~741, `getBillForPatient` ~641, `getAdditionalBillForPatient` ~804)
- Modify: `staff/backend/services/PatientVisitHistory.js` (`listVisits`, `loadMainBill`, `mainBillDetail`, `getVisitBill`)
- Test: `staff/backend/tests/unit/CheckupPrepayService.test.js`, `staff/backend/tests/unit/PatientVisitsRoutes.test.js` (or a new `PatientVisitHistory.test.js`), new `staff/backend/tests/unit/ClinicBillPortalMigration.test.js`

**Interfaces:**
- Produces: columns `sunday_clinic_billings.portal_shown_at DATETIME NULL`, `.patient_cash_chosen_at DATETIME NULL`, `.payment_method VARCHAR(20) NULL`; `sunday_clinic_additional_billings.portal_shown_at DATETIME NULL`, `.patient_cash_chosen_at DATETIME NULL`.
- Produces: SQL predicate constant `PORTAL_VISIBLE_SQL` exported from new `staff/backend/constants/clinicBillPortal.js`: `"(status = 'paid' OR (status IN ('confirmed','cancelled') AND portal_shown_at IS NOT NULL))"` (alias-free; callers prefix the table alias by using a function `portalVisibleSql(alias)` returning the same with `alias.` before each column). Also exports `TITLE_MAIN = 'Tagihan Klinik Privat dr. Dibya'`, `TITLE_ADDITIONAL = 'Tagihan Tambahan Klinik Privat dr. Dibya'`.
- Produces: bill views gain `portal_shown_at` (ISO or null) and `cash_chosen_at` (ISO or null).

- [ ] **Step 1:** Write the migration: idempotent column adds (follow the `information_schema` + prepared-statement pattern of `migrations/20261205_additional_billing_saldo.sql` or a recent idempotent migration), then backfill `UPDATE sunday_clinic_billings SET portal_shown_at = COALESCE(confirmed_at, NOW()) WHERE portal_shown_at IS NULL AND status IN ('confirmed','paid','cancelled')` and the same for additional bills using their confirmed time column (check the table: `confirmed_at` if present, else `updated_at`).
- [ ] **Step 2:** Test `ClinicBillPortalMigration.test.js`: reads the SQL file; asserts it contains the five column names, both backfill UPDATEs with `status IN ('confirmed','paid','cancelled')`, and no `DROP`.
- [ ] **Step 3:** Failing tests in `CheckupPrepayService.test.js`: `getBillForPatient` on a confirmed bill with `portal_shown_at = null` → rejects `BILL_NOT_FOUND` 404; with `portal_shown_at` set → returns `portal_shown_at` and `cash_chosen_at`; paid bill with null `portal_shown_at` → visible. Same three for `getAdditionalBillForPatient`. Assert the query text includes `portal_shown_at IS NOT NULL`.
- [ ] **Step 4:** Implement: `findBillRow` selects `portal_shown_at, patient_cash_chosen_at` and filters with `portalVisibleSql()` (statuses `confirmed`,`paid` only, as today, plus the shown rule); `findAdditionalBillRow` same with alias `ab`. Views add the two fields.
- [ ] **Step 5:** Failing tests for `PatientVisitHistory`: list hides a confirmed unshown main bill (`bill: null`… but a draft-like `{status:'draft'}` is not needed in the list; expect `bill === null`) and counts only shown additional bills; `getVisitBill` returns `main: {status:'draft'}` for a confirmed unshown bill (portal text "Tagihan sedang disiapkan").
- [ ] **Step 6:** Implement in `PatientVisitHistory` (both list queries and `loadMainBill` select `portal_shown_at`; treat confirmed/cancelled without it as draft).
- [ ] **Step 7:** Run `CheckupPrepay PatientVisit ClinicBillPortal` tests → PASS. Commit `feat(clinic-bill): portal_shown_at marker and portal visibility rule`.

### Task 2: Notify at first invoice print (not at confirm)

**Files:**
- Modify: `staff/backend/services/sunday-clinic/billing.js` (`postBillingByMrIdConfirm` ~769, additional confirm ~1867, `postBillingByMrIdPrintInvoice` ~1486, additional print ~2205, `postBillingByMrIdApproveChanges` ~3002)
- Modify: `staff/backend/services/ClinicBillAutoPay.js` (`notifyBillConfirmed` ~315, `notifyAdditionalBillConfirmed` ~358)
- Test: `staff/backend/tests/unit/SundayClinicBillingConfirmNotify.test.js`, `staff/backend/tests/unit/ClinicBillAutoPay.test.js`

**Interfaces:**
- Consumes: `TITLE_MAIN`, `TITLE_ADDITIONAL` (Task 1).
- Produces: print handlers' internal payload gains `firstShown: boolean`; the HTTP response gains `portal_sent: boolean` (true only on the print that sent it).
- Produces: `notifyBillConfirmed(mrId)` / `notifyAdditionalBillConfirmed(mrId, id)` keep their names; they now send whenever the bill is confirmed **and shown**, title-only, `message: ''`, `link: '/riwayat-kunjungan.html?tagihan=<mr>'` (additional: `&tambahan=<id>`), `popup_on_open: true`, `send_push: true`. They no longer depend on `va_allowed`.

- [ ] **Step 1:** Failing tests: confirm (main and additional) no longer calls the notifier; print of a confirmed bill with `portal_shown_at` null runs `UPDATE ... SET portal_shown_at = NOW() WHERE ... AND portal_shown_at IS NULL AND status = 'confirmed'` inside the lock and calls the notifier once after commit, response `portal_sent: true`; second print (UPDATE affectedRows 0) → no notify, `portal_sent: false`; cancelled/paid bill print → no UPDATE of `portal_shown_at`, no notify; approve-changes notifies only when the row has `portal_shown_at` (select it after the UPDATE).
- [ ] **Step 2:** Failing tests in `ClinicBillAutoPay.test.js`: notification payload is exactly `{ title: 'Tagihan Klinik Privat dr. Dibya', message: '', link: '/riwayat-kunjungan.html?tagihan=DRD1', popup_on_open: true, send_push: true, type: 'system' }` even when `va_allowed` is false; not sent when `portal_shown_at` is null; additional title and link with `&tambahan=12`.
- [ ] **Step 3:** Implement. The `portal_shown_at` UPDATE uses `affectedRows === 1` as `firstShown`. Check `createPatientNotification` accepts `message: ''` (column NOT NULL? `''` is fine) and that the push sender tolerates an empty body; if push needs a body, pass the title as push body only (look at `routes/patient-notifications.js` ~469–535).
- [ ] **Step 4:** Run `SundayClinicBillingConfirmNotify ClinicBillAutoPay` → PASS. Commit `feat(clinic-bill): send the portal bill at first invoice print, title-only`.

### Task 3: Patient cash choice

**Files:**
- Modify: `staff/backend/services/CheckupPrepayService.js` (new `chooseCash`, clear in `insertBillOrderLocked` on a new order)
- Modify: `staff/backend/routes/patient-checkup-prepay.js` (two POST routes next to `/bill/:mrId/checkout`)
- Modify: `staff/backend/security/patientRouteAccess.js` (POST rule ~93)
- Test: `CheckupPrepayService.test.js`, `PatientCheckupPrepayRoutes.test.js`, `patientRouteAccess.test.js`

**Interfaces:**
- Produces: `chooseCash({ patientId, mrId, additionalId = null }) -> Promise<{ cash_chosen_at: string, open_order: PublicOrder|null }>`; errors `BILL_NOT_FOUND` 404 (not visible / not hers), `BILL_NOT_PAYABLE` 409 with message `Tagihan ini sudah lunas.` when paid, or `Tidak ada yang perlu dibayar.` when amount due ≤ 0.
- Routes: `POST /api/patient/checkup-prepay/bill/:mrId/cash`, `POST /api/patient/checkup-prepay/bill/:mrId/additional/:id/cash` → `{ success: true, cash_chosen_at, open_order }`.

- [ ] **Step 1:** Failing service tests: sets `patient_cash_chosen_at = COALESCE(patient_cash_chosen_at, NOW())` on the right table/row with patient id in the WHERE; returns the open order when one exists (so the portal can warn); paid → 409; other patient → 404; creating a new bill order (not a reused one) runs `UPDATE ... SET patient_cash_chosen_at = NULL` for that bill inside the same transaction.
- [ ] **Step 2:** Failing route tests (200 shape, 404 passthrough) and whitelist test for both paths.
- [ ] **Step 3:** Implement. Reuse `findBillRow` / `findAdditionalBillRow`, `billAmounts`/`additionalAmounts`, `loadBillOrders` + `pickBillOrders`.
- [ ] **Step 4:** Run → PASS. Commit `feat(clinic-bill): patient can choose to pay cash at the cashier`.

### Task 4: Main bill payment method and history labels

**Files:**
- Modify: `staff/backend/services/sunday-clinic/billing.js` (`markMainBillingPaid` ~840, paid UPDATE ~1106)
- Modify: `staff/backend/services/PatientVisitHistory.js`
- Test: new `staff/backend/tests/unit/PatientVisitHistoryLabels.test.js`; existing mark-paid tests

**Interfaces:**
- Produces: main bill paid UPDATE writes `payment_method = ?` = `'online'` when `requireFullSaldo` is true (system auto-lunas), else `'cash'`.
- Produces: each bill in `getVisitBill` (main and every additional) and each list row's `bill` gains `payment_label: string|null` built by `paymentLabel({ status, paymentMethod, saldoUsed, paidOrderLabel, paidByOrder })`, exported from `PatientVisitHistory.js`:
  - not paid → `null`;
  - main `online` or paid by order (`billPaidByVa`) → order label (e.g. `Virtual Account BNI`, `QRIS`): map `VA X` labels to `Virtual Account X`, `QRIS` stays;
  - `cash` → `Tunai`; additional `debit` → `Kartu debit`, `transfer` → `Transfer bank`, `saldo` → `Saldo`;
  - main with NULL method and no order → `Dibayar di kasir`;
  - when `saldoUsed > 0` and the rest is not saldo → `Saldo Rp50.000 + <label>`; fully saldo → `Saldo`.
- Produces: status words via `statusLabel(status)`: paid `Lunas`, confirmed `Belum dibayar`, cancelled `Dibatalkan`.

- [ ] **Step 1:** Failing tests for `paymentLabel` cases above (use Rp formatting `Rp50.000`), and for mark-paid writing `'cash'` / `'online'`.
- [ ] **Step 2:** Implement; keep `payment_method_label` field for compatibility, add `payment_label` and `status_label`.
- [ ] **Step 3:** Run → PASS. Commit `feat(clinic-bill): record main bill payment method and label it in the history`.

### Task 5: Patient invoice PDF route

**Files:**
- Modify: `staff/backend/services/PatientVisitHistory.js` (new `getVisitInvoice`)
- Modify: `staff/backend/routes/patient-visits.js`
- Modify: `staff/backend/security/patientRouteAccess.js` (GET rule ~95)
- Test: `PatientVisitsRoutes.test.js`, `patientRouteAccess.test.js`

**Interfaces:**
- Produces: `getVisitInvoice(patientId, mrId, additionalId = null) -> Promise<{ downloadUrl: string, filename: string }>`; 404 `VISIT_NOT_FOUND`/`BILL_NOT_FOUND` when not hers or not visible (spec rule 2) or draft.
- Routes: `GET /api/patient/visits/:mrId/invoice`, `GET /api/patient/visits/:mrId/additional/:id/invoice`.
- Behaviour: builds the PDF with `pdfGenerator.generateInvoice` from current data, the same inputs the staff print uses (main: items + `forBilling(prepay)`; additional: title `Invoice Tagihan Tambahan`, `invoiceReference`), never writes `invoice_url`/`printed_at`/`portal_shown_at`, never adds a QR. Cache: in-process `Map` keyed `${kind}:${billId}:${status}:${updated_at}` → `r2Key`, so a repeat view reuses the uploaded file; signed URL 3600 s.

- [ ] **Step 1:** Failing tests: own visible bill → 200 `{downloadUrl, filename}` and generator called once for two calls with the same key; other patient → 404; confirmed unshown → 404; additional route passes `invoiceTitle`.
- [ ] **Step 2:** Implement (extract the shared "load billing + items + record" code from the staff print handlers into a helper in `services/sunday-clinic/billing.js` if that avoids duplicating queries; export it).
- [ ] **Step 3:** Run → PASS. Commit `feat(portal): patient invoice PDF for main and additional bills`.

### Task 6: Staff panel — patient choice, QR on card, QR on reprinted invoice

**Files:**
- Modify: `staff/backend/services/sunday-clinic/billing.js` (`loadBillVaPayment` ~116 and the billing view ~194; additional bills list view)
- Modify: `staff/backend/utils/pdf-generator.js` (`generateInvoice` option `qris`)
- Modify: `staff/public/scripts/sunday-clinic/components/shared/billing.js` (VA status block ~1959; additional bill rows ~1035)
- Test: `SundayClinicBillingVaStatus.test.js`, new `staff/backend/tests/unit/InvoiceQrisPdf.test.js`, `CheckupPrepayCashierUi.test.js` (UI string tests)

**Interfaces:**
- Produces: `billing.va_payment` gains `method_type` (`'va'|'qris'`), `qr_string` (only when pending, unexpired, QRIS), `expires_at`; billing view gains `portal_shown_at`, `patient_cash_chosen_at`. Additional bills in the staff list gain the same `va_payment`, `portal_shown_at`, `patient_cash_chosen_at`.
- Produces: `generateInvoice(billing, patient, record)` accepts `record.qris = { qrString, amountIdr, expiresAt }`; when present (and bill not cancelled/paid) it draws the QR (`qrcode.toBuffer`, ~140 px) with `Rp…`, `Berlaku sampai HH.MM` (WIB) and `Scan dengan aplikasi bank atau e-wallet`.
- Print handlers pass `qris` only when the bill's newest order is pending, `expires_at > now`, method type `qris`.

- [ ] **Step 1:** Failing backend tests: `va_payment.qr_string` present for a pending unexpired QRIS order, absent for expired/paid/VA; print passes `qris` only in that case; `InvoiceQrisPdf.test.js` generates a PDF buffer with `qris` set and asserts it is larger than without and that `qrcode.toBuffer` was called with the string.
- [ ] **Step 2:** Failing UI string tests (read the JS file as text like `CheckupPrepayCashierUi.test.js` does): contains the exact copy lines of spec 4a staff list and section 6 (`Belum terlihat di HP pasien. Cetak invoice untuk mengirim tagihan ke pasien.`, `Invoice dicetak. Tagihan sudah dikirim ke HP pasien.`, `Pasien belum memilih cara bayar. Minta pasien membuka portal dan memilih cara bayar.`, `Pasien memilih bayar tunai (`, `Pasien sedang membayar online (`, `belum masuk. Tanyakan dulu sebelum menerima tunai.`, `Lunas otomatis, dibayar online (`).
- [ ] **Step 3:** Implement. Status line rules on the card (main and additional): confirmed & not shown → "Belum terlihat…"; shown & no cash choice & no open order → "Pasien belum memilih…"; cash chosen (and no newer open order) → "Pasien memilih bayar tunai (HH.MM)"; open order → "Pasien sedang membayar online (VA BNI / QRIS), belum masuk…" plus, for QRIS, the QR drawn with the existing staff QR approach (check for a vendored `qrcode` script in `staff/public/scripts/vendor/`; otherwise reuse `/scripts/vendor/qrcode-1.5.4.min.js` from the portal by copying it into the staff vendor folder); paid by online → "Lunas otomatis, dibayar online (…) HH.MM". After a print response with `portal_sent: true` show toast "Invoice dicetak. Tagihan sudah dikirim ke HP pasien." Keep the existing late-VA warnings.
- [ ] **Step 4:** Run → PASS. Commit `feat(staff): show the patient's payment choice and QRIS on the bill card and reprinted invoice`.

### Task 7: Portal bill modal, payment choice, VA copy and Unduh QRIS

**Files:**
- Create: `public/scripts/clinic-bill-modal.js`
- Modify: `public/scripts/patient-shell/features/notification-controller.js` (`showPendingPopup`, `markRead`)
- Modify: `public/riwayat-kunjungan.html` (bill rows open the modal; `?tagihan=&tambahan=` auto-opens it; "Lihat Invoice" calls the new invoice route; remove the `dokumen-medis.html?type=invoice` link)
- Modify: `public/scripts/checkup-prepay.js` (auto-checkout when `?method=` is given for a bill; "Unduh QRIS"; copy-amount; missing VA text)
- Modify: `public/bayar-estimasi.html` (script `?v=` only if needed)
- Test: new `staff/backend/tests/unit/ClinicBillModalUi.test.js` (text checks of the JS), existing `CheckupPrepayContract.test.js`

**Interfaces:**
- Consumes: `GET /api/patient/checkup-prepay/bill/:mrId(/additional/:id)`, `POST .../cash` (Task 3), `GET /api/patient/visits/:mrId(/additional/:id)/invoice` (Task 5), `payment_label`/`status_label` (Task 4), `GET /api/patient/checkup-prepay/status` for the enabled method list (check what the pay page uses today to list banks and reuse it).
- Produces: `window.ClinicBillModal.open({ mrId, additionalId })` (plain script, no module export needed), and `window.ClinicBillModal.openFromQuery()` reading `tagihan`/`tambahan`.

Modal screens (copy from spec 4a):
1. Details: visit date, MR / reference, items table (name, qty, price, line total), Total tagihan, Dipotong dari saldo, **Yang perlu dibayar**, status words; buttons **Bayar** (confirmed & amount due > 0) and **Lihat Invoice (PDF)**; paid → "Tagihan sudah lunas. Terima kasih." + payment label; not shown → "Tagihan sedang disiapkan. Silakan tunggu dipanggil kasir."
2. Choice: three cards with the exact labels; when `va_allowed` is false, VA and QRIS cards disabled with the reason text the pay page already uses (`checkup-prepay.js` ~365–426 mapping — move that mapping into the modal or duplicate the strings); open order present → show it ("Lanjutkan pembayaran {label}") instead of new choices, plus the cash card with the double-pay warning.
3. VA → bank list (enabled `va` methods) → `location.href = '/bayar-estimasi.html?tagihan=MR[&tambahan=ID]&method=<key>'`; QRIS → same with `method=qris`. The pay page, seeing `method` and no open order, starts checkout at once (the patient never picks twice).
4. Tunai → POST cash → "Silakan bayar di kasir." / "Sebutkan nama Anda ke kasir. Jumlah yang dibayar: Rp…" / button "Bayar online saja" (back to 2); if `open_order` returned → the warning "Anda sudah membuat pembayaran {label} untuk tagihan ini. Kalau membayar tunai, jangan bayar {label} itu, supaya tidak terbayar dua kali."

Pop up: in `showPendingPopup`, when `item.link` starts with `/riwayat-kunjungan.html?tagihan=`, render the title only with a primary button **Lihat tagihan** that dismisses the pop up and calls `ClinicBillModal.open(...)` (load `/scripts/clinic-bill-modal.js` on demand with a `<script>` tag if `window.ClinicBillModal` is missing). `markRead` follows such links to Riwayat Kunjungan.

Pay page: VA block keeps the number + "Salin nomor"; add "Salin" next to the amount; when `va_number` is empty show "Nomor VA belum tersedia. Muat ulang halaman."; QRIS block gets button **Unduh QRIS** that draws a white canvas (QR, `Rp…`, `Berlaku sampai HH.MM`, `Klinik Privat dr. Dibya`) and downloads `qris-<mr>.jpg` via `canvas.toBlob(…, 'image/jpeg', 0.92)`, with the text "Unduh, lalu buka aplikasi bank atau e-wallet Anda dan pilih QRIS dari galeri."

- [ ] **Step 1:** Failing text tests: modal file contains every copy string above; `notification-controller.js` contains `Lihat tagihan` and `clinic-bill-modal.js`; `checkup-prepay.js` contains `Unduh QRIS`, `Nomor VA belum tersedia. Muat ulang halaman.`, `image/jpeg`, and reads the `method` query param; `riwayat-kunjungan.html` no longer contains `dokumen-medis.html?type=invoice`.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Browser check with the local staff/portal harness (memory: local UI harness) or a mock API: open the modal from a fake pop up, go through details → choice → cash, and → VA hand-off URL; QR download produces a JPG.
- [ ] **Step 4:** Run tests → PASS. Commit `feat(portal): bill modal with Virtual Account, QRIS or cash, Unduh QRIS and invoice history`.

### Task 8: Guided tours (portal and staff)

**Files:**
- Create: `public/scripts/guided-tour.js`, `staff/public/scripts/shell/guided-tour.js` (same code, two copies)
- Modify: `public/scripts/clinic-bill-modal.js`, `public/scripts/checkup-prepay.js`, `public/riwayat-kunjungan.html`, `staff/public/scripts/sunday-clinic/components/shared/billing.js`
- Test: new `staff/backend/tests/unit/GuidedTourUi.test.js`

**Interfaces:**
- Produces: `window.GuidedTour.start(tourId, steps, { force = false })` where `steps = [{ selector, text }]`; shows once per `tourId` (seen flag `localStorage['tour:' + tourId]`, wrapped in try/catch; storage failure → show again, never throw); skips steps whose selector matches nothing or a hidden element; overlay + highlight ring + bubble with "Lanjut", "Lewati", "N dari M"; Escape closes. `window.GuidedTour.link(container, tourId, steps)` adds a small "Lihat panduan" link that calls `start(..., { force: true })`.
- Tour ids and steps: exactly the texts of spec section 7 — `bill-modal` (steps 1–3), `bill-choice` (4), `bill-va` (5), `bill-qris` (6), `riwayat` (7) in the portal; `staff-bill` (1–6) in the staff panel. Give the targeted elements stable `data-tour="…"` attributes and use those as selectors.

- [ ] **Step 1:** Failing text tests: both tour files define `GuidedTour.start` and `Lewati`, `Lanjut`; each host file contains its `data-tour` attributes, its tour id and every step text of spec 7.
- [ ] **Step 2:** Implement (no external library; CSS injected by the module; z-index above AdminLTE modals and the portal topbar modal).
- [ ] **Step 3:** Browser check of one portal tour and the staff tour in the local harness.
- [ ] **Step 4:** Run → PASS. Commit `feat: guided tours for the clinic bill flow (portal and staff)`.

### Task 9: Versions, docs, full suite, deploy, open to all patients

**Files:**
- Modify: `staff/public/index-adminlte.html` and `staff/public/sw.js` (every `v534` → new version), patient files with `20261210qris1` → `20261210bayar1` (`git grep -l 20261210qris1 -- public` then replace), new script tags with `?v=20261210bayar1`
- Modify: `CLAUDE.md` (§54/§55: QRIS for bills since 10 Dec, notification at first print, cash choice, payment_method, history, tours; versions), memory file `duitku_checkup_prepay_status.md`
- Modify: `docs/operations/pembayaran-tagihan-klinik-privat/*.md` (replace `[tanggal fitur live]` with the live date)

- [ ] **Step 1:** Full unit suite on head vs a base worktree at the commit before Task 1; failing lists must match (CLAUDE.md §56 lesson).
- [ ] **Step 2:** Whole-branch review by a fresh reviewer.
- [ ] **Step 3:** Deploy (CLAUDE.md §42 deploy note + memory "Staff asset release staging"): stage the staff release before the merge, run the migration as root BEFORE the ff-merge, merge, `pm2 reload ecosystem.config.js --only dibyaklinik-backend --update-env`, run the staff asset verifier on both origins, `/api/health` 200.
- [ ] **Step 4:** Open online bill payment to all patients: back up `.env`, remove the `CLINIC_BILL_PAY_PATIENTS` line, reload with `--update-env`; check `GET /api/patient/checkup-prepay/bill/...` for a non-pilot patient reports `va_allowed` where appropriate (read-only, short-lived patient JWT minted on the VPS is the established method for live patient API checks; staff impersonation is not allowed).
- [ ] **Step 5:** Live check with Test Pasien: confirm (not visible), print (pop up), modal, choose cash (cashier label), reprint shows nothing new; Boss pays a second small bill by QRIS; verify order, callback V2, saldo, auto-lunas, `payment_method='online'`, history label, invoice PDF, closing line.
- [ ] **Step 6:** Commit docs and versions; push; tell Boss the launch announcement (draft B) can now be published.
