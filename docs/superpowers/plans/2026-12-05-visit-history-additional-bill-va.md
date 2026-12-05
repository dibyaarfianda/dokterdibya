# Riwayat Kunjungan + Additional Bill VA Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Patients see every visit with its bill in Riwayat Kunjungan, get a pop up when an additional bill is confirmed, and can pay it by VA (VA → saldo `tagihan` → auto lunas from saldo).

**Architecture:** Extend the §54 main-bill VA path: the bill order snapshot gains `additional_billing_id`; `ClinicBillAutoPay` dispatches to a new core `markAdditionalBillingPaid` that spends live saldo (ledger `source_type 'sc_additional_billing'`). Closing counts that saldo. New patient routes serve visit history and bill detail.

**Tech Stack:** Node/Express, mysql2, Jest (run locally via node_modules junction; see memory "Local staff UI harness"), vanilla JS portal.

**Spec:** `docs/superpowers/specs/2026-12-05-visit-history-additional-bill-va-design.md`

## Global Constraints

- VA only, no fee, min Rp10.000 (`BILL_MIN_IDR`), expiry 180 min (`BILL_EXPIRY_MINUTES`), gate `CLINIC_BILL_PAY_LIVE` / `CLINIC_BILL_PAY_PATIENTS` via `getBillPayAvailability`.
- Only `gateway_mode = 'live'` saldo is spent; sandbox orders never touch a real bill.
- Lock order: bill row → `lockLiveBalances(patient)` → `getPendingRefundHold(..., {forUpdate:true})` → ledger writes.
- Ledger `source_type` for additional usage: `'sc_additional_billing'` (column is VARCHAR(30)); `source_id '<additionalId>:<category>'`.
- Patient id always from the token (`req.patient.id`), never from the URL/body. Every new patient route whitelisted in `security/patientRouteAccess.js`.
- Notification `type: 'system'` (ENUM), never throws, never awaited inside the Duitku callback or before the staff response.
- Copy: "Saldo pasien", "Silakan bayar di kasir.", "Selesaikan dulu pembayaran VA tagihan sebelumnya.", "Saldo pasien berubah. Muat ulang tagihan.", pop up title "Tagihan Tambahan Klinik Privat".
- Closing summary fields stay absent when 0 (old fingerprints unchanged).
- Version bumps: patient `20261205riwayat1` (`public/sw.js` CACHE_VERSION + changed page `?v=`), staff `v518` (every `v517` in `index-adminlte.html`, `STAFF_PWA_VERSION`, Sunday Clinic page versions that load `components/shared/billing.js`).

## Review Focus

1. A main bill VA order and an additional bill VA order of the same visit must never match each other (reuse, view, auto-pay). → Task 1 + Task 5 tests.
2. Patient A requesting `/api/patient/visits/<mr of patient B>/bill` → 404, no data. → Task 7 test.
3. Saldo smaller than the additional total with "Saldo pasien" → 409, nothing written, stock untouched. → Task 3 test.
4. VA paid after the visit day was closed → bill stays confirmed, money stays saldo, staff alert. → Task 6 test.
5. A closed day recomputed after deploy keeps the same fingerprint (no saldo on additional) → Task 4 test.

---

### Task 1: Bill order snapshot helpers

**Files:**
- Modify: `staff/backend/constants/clinicBillPay.js`
- Test: `staff/backend/tests/unit/ClinicBillPayConstants.test.js`

**Interfaces:**
- Produces: `clinicBillAdditionalId(order) -> number|null` (positive integer `snapshot.additional_billing_id`, else null); `isSameClinicBill(order, mrId, additionalId) -> boolean` (`clinicBillMrId(order) === mrId && clinicBillAdditionalId(order) === (additionalId || null)`).

- [ ] **Step 1: Write failing tests** `clinicBillAdditionalId` returns 7 for `{additional_billing_id:7}`, null for missing/0/'7'/-1; `isSameClinicBill` true for main order vs `(mr, null)`, false for main order vs `(mr, 7)`, false for additional 7 vs `(mr, null)`, true for additional 7 vs `(mr, 7)`.
- [ ] **Step 2: Run** `node node_modules/jest/bin/jest.js tests/unit/ClinicBillPayConstants.test.js` (from `staff/backend`) → FAIL.
- [ ] **Step 3: Implement** both helpers and export them.
- [ ] **Step 4: Run** same command → PASS.
- [ ] **Step 5: Commit** `feat(bill-va): snapshot helpers for additional bill orders`.

### Task 2: Migration + ledger usage for additional bills

**Files:**
- Create: `staff/backend/migrations/20261205_additional_billing_saldo.sql` (`ALTER TABLE sunday_clinic_additional_billings MODIFY payment_method ENUM('cash','debit','transfer','saldo') NULL;`)
- Modify: `staff/backend/services/PatientCreditLedger.js`
- Test: `staff/backend/tests/unit/PatientCreditLedgerAdditional.test.js` (new)

**Interfaces:**
- Produces: `SOURCE_ADDITIONAL_BILLING = 'sc_additional_billing'`; `recordAdditionalUsage(connection, {additionalBillingId, patientId, plan, actor}) -> Promise<number>` (same duplicate rule as `recordUsage`); `getUsageForAdditionalBillings(executor, ids, {forUpdate}) -> Promise<Map<string,{used_idr, rows}>>` (same `LIKE '<id>:%'` prefix rule as `getUsageForBillings`).

- [ ] **Step 1: Write failing tests** with a fake executor recording queries: `recordAdditionalUsage` inserts one row per plan entry with `source_type 'sc_additional_billing'`, `source_id '12:tagihan'`, amount negative, returns plan total; on `ER_DUP_ENTRY` returns saved total; `getUsageForAdditionalBillings([12])` groups rows by id and sums `-amount_idr` into positive `used_idr`; uses `source_id LIKE ?` with `'12:%'`, `FOR UPDATE` only when asked.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** by generalizing the existing internals (pass source type), keeping `recordUsage` / `getUsageForBillings` behavior unchanged.
- [ ] **Step 4: Run** new test + `CheckupPrepayCoverage.test.js` + `SundayClinicClosingSaldo.test.js` → PASS.
- [ ] **Step 5: Commit** `feat(ledger): saldo usage rows for additional bills`.

### Task 3: `markAdditionalBillingPaid` core + cashier "Saldo pasien"

**Files:**
- Modify: `staff/backend/services/sunday-clinic/billing.js` (handler `postBillingByMrIdAdditionalByAdditionalBillingIdMarkPaid` ~L1857-2085, `getBillingByMrIdAdditional` ~L1535), `staff/backend/services/sunday-clinic/shared.js:37` (methods set adds `'saldo'`)
- Test: `staff/backend/tests/unit/sundayClinicAdditionalBilling.test.js`

**Interfaces:**
- Consumes: Task 2 `recordAdditionalUsage`, `lockLiveBalances`, `planUsage`, `getPendingRefundHold`.
- Produces: `markAdditionalBillingPaid({mrId, additionalBillingId, user, body, requireFullSaldo=false}) -> Promise<{status:number, code?:string, body:object}>`, exported from `billing.js`. Codes: `NOT_FOUND`, `LOCK_BUSY`, `ALREADY_PAID`, `NOT_CONFIRMED`, `PARENT_NOT_PAID`, `INSUFFICIENT_SALDO`, `SALDO_CHANGED`, `INVALID_METHOD`, `STOCK`. Body on 200 = current route body.
- `body.payment_method === 'saldo'` (or `requireFullSaldo`): inside the existing transaction after locking bill rows: `lockLiveBalances` → hold (locking read) → usable = live − hold; usable < ceil(total) → 409 `INSUFFICIENT_SALDO` "Saldo pasien tidak cukup untuk tagihan tambahan ini."; when `body.expected_saldo_idr` is given and ≠ usable → 409 `SALDO_CHANGED` "Saldo pasien berubah. Muat ulang tagihan."; both checks run BEFORE stock deduction; then `recordAdditionalUsage(planUsage(balances_minus_hold, ceil(total), 'tagihan'))`, stored `payment_method 'saldo'`. System actor (`user.role === 'system'`) skips `activityLogger`.
- Route keeps its HTTP contract, delegates to the core, and keeps calling `requireOpenAccountingDate` middleware.
- `getBillingByMrIdAdditional` adds `saldo_usable_idr` (live − hold, plain read) and per bill `saldo_used_idr` (from Task 2 map).

- [ ] **Step 1: Write failing tests**: saldo method with usable 150000 ≥ total 120000 → 200, one usage insert of 120000 with category `tagihan` first, `payment_method 'saldo'`; usable 100000 < 120000 → 409 `INSUFFICIENT_SALDO`, no UPDATE, no `deductStockFIFO` call; `expected_saldo_idr` 90000 vs usable 150000 → 409 `SALDO_CHANGED`; cash path never calls `lockLiveBalances`; existing tests still pass.
- [ ] **Step 2: Run** `sundayClinicAdditionalBilling.test.js SundayClinicAdditionalBillingServices.test.js` → new tests FAIL.
- [ ] **Step 3: Implement** the core (move handler body, return result objects instead of `res`), route adapter, GET fields.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(billing): additional bill mark-paid core with saldo method`.

### Task 4: Closing counts additional saldo

**Files:**
- Modify: `staff/backend/services/SundayClinicClosingService.js` (`buildClosingPreview` ~L150-390, `loadFinancialSources` ~L555-580)
- Test: `staff/backend/tests/unit/SundayClinicClosingSaldo.test.js`

**Interfaces:**
- Consumes: Task 2 `getUsageForAdditionalBillings`.
- `buildClosingPreview` takes `additionalSaldoUsage = new Map()`; paid additional source gets `saldo_amount` when > 0; `saldoPaidTotal` sums main + additional.

- [ ] **Step 1: Write failing tests**: day with paid additional 120000 and usage 120000 → `summary.saldo_paid_total === 120000`, `cash_expected_total === grand_total - 120000`, source has `saldo_amount 120000`; same day without usage → no `saldo_paid_total` key and fingerprint equal to the value computed before this change (assert against a fixture built without the new param).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** (load with the same `forUpdate` option, ignore `ER_NO_SUCH_TABLE` like main). **Step 4: Run** closing tests → PASS.
- [ ] **Step 5: Commit** `feat(closing): count saldo used by additional bills`.

### Task 5: Prepay service — additional bill view/order, one open bill VA per patient

**Files:**
- Modify: `staff/backend/services/CheckupPrepayService.js` (L452-640)
- Test: `staff/backend/tests/unit/CheckupPrepayService.test.js`

**Interfaces:**
- Consumes: Task 1 helpers, Task 2 `getUsageForAdditionalBillings`, `assertSundayClinicAccountingDateOpen(db, {additionalBillingId})` (error code `SUNDAY_CLINIC_CLOSED` → reason `day_closed`).
- Produces: `getAdditionalBillForPatient(patientId, mrId, additionalId)` → `{mr_id, additional_billing_id, reference_number, status, paid_at, total_idr, items:[{name, quantity, price_idr, total_idr}], saldo_used_idr, amount_due_idr, va_allowed, va_reason, open_order, paid_order}`; `createAdditionalBillOrder({patient, mrId, additionalId, paymentMethod})` → public order. Reasons: `paid`, `not_confirmed`, `day_closed`, `not_available`, `covered_by_saldo`, `below_minimum`. `BILL_NOT_PAYABLE_MESSAGES` adds `not_confirmed: 'Tagihan tambahan belum dikonfirmasi.'`, `day_closed: 'Silakan bayar di kasir.'`.
- Snapshot: `{kind:'clinic_bill', billing_id: parent id, additional_billing_id, reference_number, mr_id, credit_idr, bill_total_idr, saldo_used_idr}`; `productDetails` `Tagihan tambahan ${reference_number}`; returnUrl `/bayar-estimasi.html?tagihan=<mr>&tambahan=<id>&order=<ref>`.
- Both `createBillOrder` and `createAdditionalBillOrder`: inside the patient-row lock, an open bill order (`isClinicBillOrder`, same gateway mode) that `isSameClinicBill` → return it; any other open bill order → 409 `BILL_VA_OPEN` "Selesaikan dulu pembayaran VA tagihan sebelumnya."; `getBillForPatient` filters with `isSameClinicBill(order, mr, null)`.

- [ ] **Step 1: Write failing tests**: additional amount due = ceil(total) − usable; reasons each; main open order not reused for additional (409 `BILL_VA_OPEN`); same additional order reused; main bill view ignores an additional order of the same mr; snapshot fields.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `CheckupPrepayService.test.js CheckupPrepayContract.test.js` → PASS.
- [ ] **Step 5: Commit** `feat(prepay): VA order for additional bills, one open bill VA per patient`.

### Task 6: Auto-pay dispatch + confirm notification

**Files:**
- Modify: `staff/backend/services/ClinicBillAutoPay.js`, `staff/backend/services/sunday-clinic/billing.js` (additional confirm handler ~L1770-1830; add `notifyAdditionalBillConfirmedSafely` next to `notifyBillConfirmedSafely` L673)
- Test: `staff/backend/tests/unit/ClinicBillAutoPay.test.js`, `staff/backend/tests/unit/SundayClinicBillingConfirmNotify.test.js`

**Interfaces:**
- Consumes: Task 3 `markAdditionalBillingPaid`, Task 5 `getAdditionalBillForPatient`.
- `createClinicBillAutoPay` gains deps `markAdditionalBillingPaid`, `readAdditionalPaidTimes(additionalId, orderRef)`. `run(order)`: when `clinicBillAdditionalId(order)` → guard `{mrId, additionalBillingId}`, call with `{mrId, additionalBillingId, user: system actor, body:{payment_method:'saldo', notes:'Lunas otomatis dari VA <ref>'}, requireFullSaldo:true}`; same LOCK_BUSY retry, broadcast, already-paid rule (`billPaidByVa`), alert reason names `reference_number`.
- Produces: `notifyAdditionalBillConfirmed(mrId, additionalId) -> Promise<{sent, reason?}>`: title "Tagihan Tambahan Klinik Privat"; `va_allowed` → message `Tagihan tambahan Rp<amount_due>. Bayar dari portal dengan virtual account.` link `/bayar-estimasi.html?tagihan=<mr>&tambahan=<id>`; else message `Tagihan tambahan Rp<total>. Silakan bayar di kasir.` link `/riwayat-kunjungan.html?mr=<mr>`; `icon 'fa fa-file-invoice'`, `popup_on_open: true`, `send_push: true`. Sent whenever the bill is confirmed (also when VA closed).

- [ ] **Step 1: Write failing tests**: additional order → `markAdditionalBillingPaid` called with `requireFullSaldo:true`, `markMainBillingPaid` not called; guard error `SUNDAY_CLINIC_CLOSED` → `alertFailed`, outcome failed; ALREADY_PAID cash-before-VA → alert kind `already_paid`; sandbox → skipped; notify sends VA link when allowed and cashier link when not; confirm handler calls the notifier after commit and its failure never changes the 200 response.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** both tests + `PremiumPaymentService` tests → PASS.
- [ ] **Step 5: Commit** `feat(bill-va): auto lunas and portal pop up for additional bills`.

### Task 7: Patient routes

**Files:**
- Create: `staff/backend/services/PatientVisitHistory.js`, `staff/backend/routes/patient-visits.js` (`createPatientVisitsRouter({service, verifyPatientToken, logger})`, pattern of `routes/patient-pregnancy-report.js`)
- Modify: `staff/backend/routes/patient-checkup-prepay.js`, `staff/backend/server.js` (mount `/api/patient/visits` next to L781), `staff/backend/security/patientRouteAccess.js`
- Test: `tests/unit/PatientVisitsRoutes.test.js` (new), `tests/unit/PatientCheckupPrepayRoutes.test.js`, `tests/unit/patientRouteAccess.test.js`

**Interfaces:**
- `PatientVisitHistory.listVisits(patientId)` → `[{mr_id, mr_category, visit_location, visit_date, location_name, location_short, location_logo, location_color, bill: null | {status, total_idr, amount_due_idr, paid_at, additional_count, additional_unpaid_count}}]` (location config moved from `visit-walk-in.js` into a shared const and reused there).
- `PatientVisitHistory.getVisitBill(patientId, mrId)` → 404 `VISIT_NOT_FOUND` unless the record belongs to the patient; `{mr_id, main: {status:'draft'} | {status, total_idr, items:[{name, quantity, price_idr, total_idr}], saldo_used_idr, amount_due_idr, paid_at, payment_method_label} | null, additional: [getAdditionalBillForPatient(...)]}` (confirmed/paid/cancelled only).
- Routes: `GET /api/patient/visits`, `GET /api/patient/visits/:mrId/bill`, `GET /api/patient/checkup-prepay/bill/:mrId/additional/:id`, `POST /api/patient/checkup-prepay/bill/:mrId/additional/:id/checkout` (body `payment_method` only).
- Whitelist: `GET ^/api/patient/visits(?:/[^/]+/bill)?$`; extend checkup-prepay GET with `bill/[^/]+/additional/\d+` and POST with `bill/[^/]+/additional/\d+/checkout`.

- [ ] **Step 1: Write failing tests**: other patient's mr → 404; no-store headers; draft main → `{status:'draft'}`; whitelist test iterates every route of both routers.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(portal-api): patient visit history and additional bill VA routes`.

### Task 8: Portal pages

**Files:**
- Modify: `public/riwayat-kunjungan.html`, `public/scripts/checkup-prepay.js`, `public/bayar-estimasi.html` (script `?v=`), `public/sw.js`

- [ ] **Step 1:** Riwayat Kunjungan loads `/api/patient/visits?_t=` (no profile call); card chip: `Lunas` / `Belum dibayar` / `Tagihan tambahan belum dibayar`; tap on a Klinik Privat card opens a bottom sheet from `/api/patient/visits/<mr>/bill` with main bill items (name, qty × price, total), saldo used, amount due, status, then each additional bill; unpaid additional with `va_allowed` → button "Bayar dengan VA" to `/bayar-estimasi.html?tagihan=<mr>&tambahan=<id>`, else `va_reason` copy; `?mr=<mr>` opens that sheet on load; "Lihat Invoice" kept for main bill.
- [ ] **Step 2:** `checkup-prepay.js`: `tambahan` query (digits) switches bill mode to the additional endpoints, hero "Bayar tagihan tambahan.", order summary label "Sisa tagihan tambahan", 409 `BILL_VA_OPEN` message shown as is.
- [ ] **Step 3:** Bump to `20261205riwayat1`.
- [ ] **Step 4: Verify** in the built-in browser with a local static server + read-only stubbed API (memory "Local staff UI harness"): list renders, sheet opens, VA button link correct, no console errors.
- [ ] **Step 5: Commit** `feat(portal): visit history with bills and additional bill VA`.

### Task 9: Cashier UI "Saldo pasien"

**Files:**
- Modify: `staff/public/scripts/sunday-clinic/components/shared/billing.js` (~L685-765 additional payment modal), version files listed in Global Constraints
- Test: `staff/backend/tests/unit/CheckupPrepayCashierUi.test.js` (string/DOM test pattern already used there)

- [ ] **Step 1: Write failing test**: modal has `<option value="saldo">Saldo pasien</option>`, shows "Saldo tersedia Rp…" from `saldo_usable_idr`, option disabled when saldo < total, POST body includes `expected_saldo_idr` only for saldo.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement + bump staff `v518`.** **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(cashier): Saldo pasien method for additional bills; staff v518`.

### Task 10: End-to-end verification and deploy

**Files:**
- Create: `staff/backend/scripts/verify-additional-bill-va-isolated.js` (pattern of `verify-checkup-prepay-usage-isolated.js`, scratch DB on the VPS)

- [ ] **Step 1:** Script: create patient + paid main bill + confirmed additional (one obat) → `createAdditionalBillOrder` (live mode, gateway stubbed) → `applyPaidOrder` → assert ledger credit `tagihan`, additional `paid` with `payment_method 'saldo'`, usage row `sc_additional_billing`, stock deducted, closing preview `saldo_paid_total`; second run: close the day first → bill stays confirmed, saldo intact.
- [ ] **Step 2:** Full unit suite locally; compare failing list with the base commit.
- [ ] **Step 3:** Deploy per CLAUDE.md §42: stage staff `v518`, run migration `20261205_additional_billing_saldo.sql`, bundle ff-merge, `pm2 reload ... --only dibyaklinik-backend`, run verifier on VPS scratch DB.
- [ ] **Step 4:** Live checks: `/api/health` 200, `sw.js` serves `20261205riwayat1`, Test Pasien P2026669 Riwayat Kunjungan shows DRD1650 with its bill.
- [ ] **Step 5:** Update CLAUDE.md (new section) + memory, commit, push.
