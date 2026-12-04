# Bayar Tagihan Klinik Privat dengan VA — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A patient at the clinic gets a portal notification when her Private Clinic bill is confirmed, pays the amount due by Duitku VA, and the bill becomes paid automatically through the cashier's own mark-paid logic.

**Architecture:** "Saldo route". A bill VA is a `checkup_prepay` payment order (`product_code = 'tagihan_klinik'`, snapshot `kind: 'clinic_bill'`). The paid callback credits live saldo (category `tagihan`) through the existing fulfiller; after commit an auto-lunas hook calls the extracted mark-paid core with a system actor and `requireFullSaldo`. Failures leave the money as saldo and alert staff.

**Tech Stack:** Node/Express, MySQL (mysql2), Jest, plain-JS patient portal (`public/`), AdminLTE staff panel (`staff/public/`), Duitku API v2.

**Spec:** `docs/superpowers/specs/2026-12-05-clinic-bill-va-design.md` (approved by Boss 2026-12-05).

## Global Constraints

- VA amount = amount due = bill `total` − usable live saldo (live − pending withdrawal hold); **no fee added** (clinic bears the Duitku fee). Duitku minimum Rp10.000: below it, no VA ("Silakan bayar di kasir").
- Bill VA expiry: **180 minutes** (do not use `VA_EXPIRY_MINUTES`).
- Gate: prepay availability for the patient (live: `CHECKUP_PREPAY_LIVE=true`; sandbox: active review account) **AND** in live mode `CLINIC_BILL_PAY_LIVE === 'true'` **AND**, when env `CLINIC_BILL_PAY_PATIENTS` is non-empty, the patient id is in that comma-separated list. Sandbox ignores the two new envs (review accounts only).
- Only `gateway_mode = 'live'` saldo pays a bill: a sandbox bill order is credited as "saldo uji" and auto-lunas is skipped (logged).
- Lock order unchanged: bill row → `lockLiveBalances(patient)` → ledger rows. The callback transaction only credits the ledger.
- Cashier mark-paid behaviour must not change: all existing mark-paid tests pass unmodified.
- Ledger category `tagihan`, label "Bayar tagihan"; never added to `CONSULTATION_CATEGORIES`.
- Bill orders share `MAX_PENDING_ORDERS_PER_PATIENT` (5) and are not counted in the top-up Rp5.000.000 cap.
- Patient routes: `verifyPatientToken`, no-store headers, whitelisted in `security/patientRouteAccess.js`; a patient only sees/pays a bill whose `patient_id` is her own; the amount is computed by the server, never taken from the request.
- Copy: "Klinik Privat" (never "Sunday Clinic"); never "dompet" / "e-money"; times in WIB.
- Staff asset bump (every `vNNN` in `staff/public/index-adminlte.html` + `STAFF_PWA_VERSION`), patient asset bump (one canonical version across `public/`, incl. `public/sw.js` `CACHE_VERSION`).
- Commits without a Co-Authored-By line.

## Review Focus

1. Bill paid in cash before the VA callback arrives → VA money becomes saldo, auto-lunas is a quiet no-op (no staff alarm, no second paid update). Test in Task 4.
2. Duitku repeats the callback / patient page polls after paid → auto-lunas runs at most once and never double-deducts stock or saldo. Test in Task 4.
3. Patient requests another patient's `mr_id` or an RS visit → 404 with no data. Test in Task 3.
4. Bill total raised after the VA was paid → saldo short → bill stays `confirmed`, staff alerted with reason, patient page shows the shortfall copy. Tests in Tasks 4 and 6.
5. Amount due below Rp10.000 or fully covered by saldo → no VA order, clear copy. Tests in Tasks 3 and 6.

---

### Task 1: Extract the mark-paid core

**Files:**
- Modify: `staff/backend/services/sunday-clinic/billing.js` (`postBillingByMrIdMarkPaid`, ~760-1113; exports ~2910)
- Test: `staff/backend/tests/unit/SundayClinicMarkPaidSystemActor.test.js` (new); existing `SundayClinicMarkPaidSaldo.test.js`, `SundayClinicMarkPaidPerObat.test.js`, `sundayClinicBillingAudit.test.js` must pass unchanged

**Interfaces:**
- Produces: `markMainBillingPaid({ mrId, user, body, requireFullSaldo = false }) -> Promise<{ status: number, body: object, code?: string }>` exported from `services/sunday-clinic/billing.js`. `status`/`body` are exactly what the handler sends today. Thrown errors propagate (the handler passes them to `next`).
- `postBillingByMrIdMarkPaid(req, res, next)` becomes: call `markMainBillingPaid({ mrId: req.params.mrId, user: req.user, body: req.body || {} })`, then `res.status(r.status).json(r.body)`; `catch (e) { next(e) }`.
- Inside the core, build `const req = { user, body, params: { mrId } }` and keep every existing `req.*` use (`writeBillingAudit(db, req, …)`, `activityLogger.logFromRequest(req, …)`, `req.user.name`) so the diff stays minimal.
- `requireFullSaldo: true` (system path only): skip the `expected_prepay_idr` comparison; instead refuse with `{ status: 409, code: 'SALDO_SHORT', body: { success:false, message:'Saldo pasien tidak cukup untuk melunasi tagihan.' } }` when the saldo plan is below `total`, and with `{ status: 409, code: 'PENDING_CHANGES', body:{ success:false, message:'Tagihan sedang menunggu persetujuan perubahan.' } }` when `pending_changes` is true — both checked after the saldo lock and BEFORE any stock movement. Refusal codes for the existing early returns: `NOT_FOUND` (404), `LOCK_BUSY` (409 lock), `ALREADY_PAID` (400), `NOT_CONFIRMED` (400), `STOCK` (400/500 stock and mapping returns), `STATUS_CHANGED` (409).
- System actor shape (used by Task 4): `{ id: null, new_id: null, name: 'Sistem (VA BNI)', role: 'system' }`. Verify `activity_logs` (or whatever table `activityLogger.log` writes) and `sunday_clinic_records.finalized_by` accept a null user id; if a column is NOT NULL, skip that write for `user.role === 'system'` and say so in the report.

- [ ] **Step 1: Write failing tests** in `SundayClinicMarkPaidSystemActor.test.js` (reuse the mock setup style of `SundayClinicMarkPaidSaldo.test.js`):
  - `markMainBillingPaid` with system user and `requireFullSaldo:true`, saldo plan = total → `status 200`, paid update executed, `writeBillingAudit` actor req has `user.name === 'Sistem (VA BNI)'`.
  - same with plan < total → `{status:409, code:'SALDO_SHORT'}`, `InventoryService.deductStockFIFO` not called, no paid update.
  - `pending_changes: 1` with `requireFullSaldo` → `code:'PENDING_CHANGES'`, no stock call.
  - bill `status:'paid'` → `code:'ALREADY_PAID'`.
  - handler path unchanged: `postBillingByMrIdMarkPaid` with a mismatching `expected_prepay_idr` still answers 409 "Saldo pasien berubah. Muat ulang tagihan.".
- [ ] **Step 2: Run** `node node_modules/jest/bin/jest.js --coverage=false --runInBand --forceExit SundayClinicMarkPaid sundayClinicBillingAudit` (from `staff/backend`, see Task 1 note below) → new tests FAIL.
- [ ] **Step 3: Implement** the extraction as described.
- [ ] **Step 4: Run** the same command → all PASS (existing suites unmodified).
- [ ] **Step 5: Commit** `refactor(billing): callable mark-paid core with system actor and full-saldo mode`.

Test runner note (all tasks): this PC has Node. In `staff/backend`: `cmd //c "mklink /J node_modules D:\DAF-PROJECT\DOKTERDIBYA\staff\backend\node_modules"` once, run jest with `JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false --runInBand --forceExit <patterns>`, remove the junction with `cmd //c "rmdir node_modules"` before committing (never `rm -r` it). Puppeteer suites run only on the VPS.

### Task 2: Bill order constants, ledger credit and labels

**Files:**
- Create: `staff/backend/constants/clinicBillPay.js`
- Modify: `staff/backend/services/PatientCreditLedger.js` (`creditFromPaidOrder`), `staff/backend/constants/saldoTopup.js` (`saldoCategoryLabel`), `staff/backend/constants/checkupPrepayProducts.js` (`orderLabel`, lazy-require pattern as for saldoTopup), `staff/backend/services/PrepayPackageRepository.js` (reserve code)
- Test: `staff/backend/tests/unit/ClinicBillPayConstants.test.js` (new), `SaldoTopup.test.js`, `PatientCreditLedger*.test.js`

**Interfaces:**
- `clinicBillPay.js` exports: `BILL_PRODUCT_CODE = 'tagihan_klinik'`, `BILL_CATEGORY = 'tagihan'`, `BILL_LABEL = 'Bayar tagihan'`, `BILL_EXPIRY_MINUTES = 180`, `BILL_MIN_IDR = 10000`, `isClinicBillOrder(order) -> boolean` (product code AND snapshot `kind === 'clinic_bill'`), `clinicBillCredit(order) -> number|null` (integer in (0, amount_idr], from snapshot `credit_idr`), `clinicBillMrId(order) -> string|null`.
- `creditFromPaidOrder`: a `tagihan_klinik` order that is not a valid clinic bill throws `'Order bayar tagihan tanpa nominal yang valid'`; a valid one inserts one ledger row (`category 'tagihan'`, `entry_type 'prepay'`, `amount_idr = clinicBillCredit`, order's `gateway_mode`, note `Bayar tagihan <mr_id> <order_ref>` ≤255) and returns `{ category:'tagihan', product:'tagihan_klinik', credit_idr, gateway_mode, mr_id }`.
- `saldoCategoryLabel('tagihan') === 'Bayar tagihan'`; `orderLabel(order)` for a bill order returns `Bayar tagihan <mr_id>`.
- `savePackage` refuses code `tagihan_klinik` with `RESERVED_CODE` (like `isi_saldo`).

- [ ] **Step 1: Failing tests:** constants/predicates (valid snapshot, wrong kind, credit 0, credit > amount → null); ledger inserts 100000 into `tagihan` for `{product_code:'tagihan_klinik', amount_idr:100000, item_snapshot:'{"kind":"clinic_bill","mr_id":"DRD1700","credit_idr":100000}'}`; invalid bill snapshot throws; labels; reserved package code.
- [ ] **Step 2: Run** `... jest ... ClinicBillPayConstants SaldoTopup PatientCreditLedger PrepayPackage` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(prepay): clinic bill order kind, saldo credit and labels`.

### Task 3: Gate, bill read and VA order in CheckupPrepayService

**Files:**
- Modify: `staff/backend/services/CheckupPrepayService.js`, `staff/backend/.env.example`
- Test: `staff/backend/tests/unit/CheckupPrepayService.test.js`

**Interfaces:**
- `getBillPayAvailability(patientId) -> { available, mode, reason }`: `getAvailability(patientId)` first; then in live mode `reason:'bill_pay_not_open_yet'` unless `CLINIC_BILL_PAY_LIVE === 'true'`, and `reason:'bill_pay_pilot_only'` when `CLINIC_BILL_PAY_PATIENTS` is set and lacks the id. No Duitku call.
- `getBillForPatient(patientId, mrId) -> { mr_id, status, total_idr, items:[{name, quantity, total_idr}], saldo_used_idr, amount_due_idr, pending_changes, va_allowed, va_reason, open_order, paid_order }`: only a `sunday_clinic_billings` row with that `mr_id` AND `patient_id = patientId` AND status in (`confirmed`,`paid`); else throw `PremiumError('BILL_NOT_FOUND', 'Tagihan tidak ditemukan', 404)`. `saldo_used_idr = min(total, max(0, live − hold))` from `getLiveBalances` + `getPendingRefundHold` (non-locking). `va_reason` one of `null`, `'paid'`, `'pending_changes'`, `'covered_by_saldo'`, `'below_minimum'`, `'not_available'`. `open_order`/`paid_order` = the newest pending-unexpired / paid bill order for this `mr_id` (public shape via `toPublicOrder`).
- `createBillOrder({ patient, mrId, paymentMethod }) -> publicOrder`: refuses `BILL_PAY_NOT_AVAILABLE` 403, `BILL_NOT_FOUND` 404, `BILL_NOT_PAYABLE` 409 (paid / pending_changes / covered / below minimum, message from `va_reason`), `INVALID_METHOD` 400, `TOO_MANY_PENDING` 429. Reuses a pending, unexpired bill order with the same `mr_id`, method and amount. Inserts before calling Duitku (expiry `BILL_EXPIRY_MINUTES`, `returnUrl .../bayar-estimasi.html?tagihan=<mr_id>&order=<ref>`, product detail `Tagihan Klinik Privat <mr_id>`), marks `failed` on refusal — same tail as `createTopupOrder`. Snapshot `{kind:'clinic_bill', billing_id, mr_id, credit_idr: amount, bill_total_idr, saldo_used_idr}`; `fee_idr` left to the callback.
- `toPublicOrder` adds `kind: 'clinic_bill'` and `mr_id` for bill orders; `credit_idr = amount_idr`, `fee_charged_idr = 0`.
- `.env.example`: `CLINIC_BILL_PAY_LIVE=false` and `# CLINIC_BILL_PAY_PATIENTS=` with a two-line comment (pilot list; empty = everyone once live).

- [ ] **Step 1: Failing tests:** gate matrix (live+flag off → `bill_pay_not_open_yet`; live+flag on+pilot list without the id → `bill_pay_pilot_only`; with the id → available; sandbox review account → available regardless of flags); another patient's mr → 404; total 300000 with usable saldo 100000 → `amount_due_idr 200000`; saldo 295000 → `below_minimum`; saldo ≥ total → `covered_by_saldo`; `pending_changes` → refused 409; order created with amount 200000, expiry +180 min, snapshot as above, no fee added; same call twice → same `order_ref`; sixth pending → 429.
- [ ] **Step 2: Run** `... jest ... CheckupPrepayService` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `... jest ... CheckupPrepay PatientCreditLedger` → PASS.
- [ ] **Step 5: Commit** `feat(prepay): bill VA availability, bill read and bill order`.

### Task 4: Auto-lunas after the paid callback

**Files:**
- Create: `staff/backend/services/ClinicBillAutoPay.js`
- Modify: `staff/backend/services/PremiumPaymentService.js` (`getPremiumPaymentService` `onPrepayPaid`)
- Test: `staff/backend/tests/unit/ClinicBillAutoPay.test.js` (new)

**Interfaces:**
- `createClinicBillAutoPay({ markMainBillingPaid, realtime, logger, sleep = ms => new Promise(r => setTimeout(r, ms)) })` returns `{ handlePaidOrder(order) -> Promise<{ outcome: 'paid'|'skipped'|'failed', code?: string }> }`; `getClinicBillAutoPay()` default instance.
- `handlePaidOrder`: not a clinic bill order → `skipped`; `gateway_mode !== 'live'` → `skipped` (logger.info); else call `markMainBillingPaid({ mrId, user: { id:null, new_id:null, name:'Sistem (VA <method label>)', role:'system' }, body: { payment_method: 'saldo (VA <method label>)', notes: 'Lunas otomatis dari VA <order_ref>' }, requireFullSaldo: true })`. Code `LOCK_BUSY` → wait 5000 ms, call once more. `ALREADY_PAID` → `skipped` with no staff alert (Review Focus 1). Any other non-200 → `failed`, and `realtime.broadcast({ type: 'clinic_bill_autopay_failed', mrId, orderRef, reason: <body.message>, timestamp })`. Thrown errors are caught, logged and treated as `failed` (broadcast too). Never throws.
- `PremiumPaymentService` default `onPrepayPaid` becomes: run `notifyPrepayPaid(order, grant)` (unchanged) and, for clinic bill orders, `getClinicBillAutoPay().handlePaidOrder(order)`; each guarded so one failing never blocks the other.
- Register `clinic_bill_autopay_failed` wherever realtime event types are permitted for staff (check `security/realtimePermissions.js`), same audience as the prepay paid toast.

- [ ] **Step 1: Failing tests:** live bill order + core returns 200 → `paid`, called with `requireFullSaldo:true` and actor name `Sistem (VA BNI)`; sandbox order → `skipped`, core not called; core `LOCK_BUSY` then 200 → two calls, `paid`, `sleep(5000)` called once; `ALREADY_PAID` → `skipped`, no broadcast; `SALDO_SHORT` → `failed`, broadcast with reason; core throws → `failed`, no throw; second `handlePaidOrder` for the same already-paid bill → `ALREADY_PAID` path (Review Focus 2); `onPrepayPaid` calls both notifier and auto-pay and survives either throwing.
- [ ] **Step 2: Run** `... jest ... ClinicBillAutoPay PremiumPayment CheckupPrepayNotifier` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(prepay): mark a clinic bill paid automatically after its VA is paid`.

### Task 5: Patient notification on confirm and approve-changes

**Files:**
- Modify: `staff/backend/services/ClinicBillAutoPay.js` (add `notifyBillConfirmed`), `staff/backend/services/sunday-clinic/billing.js` (`postBillingByMrIdConfirm` after commit; `postBillingByMrIdApproveChanges` after a successful update)
- Test: `ClinicBillAutoPay.test.js`, `staff/backend/tests/unit/SundayClinicBillingConfirmNotify.test.js` (new)

**Interfaces:**
- `notifyBillConfirmed(mrId) -> Promise<{ sent: boolean, reason?: string }>` (method of the auto-pay object, deps `db`, `createPatientNotification`, `prepay` = CheckupPrepayService): load the bill (status `confirmed`, patient_id); `prepay.getBillPayAvailability(patient_id)` not available → `{sent:false, reason}`; else `createPatientNotification({ patient_id, type:'clinic_bill', title:'Tagihan Klinik Privat', message:'Total Rp<total>. Bayar sekarang dari portal sebelum meninggalkan klinik.', link:'/bayar-estimasi.html?tagihan=<mr_id>', icon:'fa fa-file-invoice', popup_on_open:true, send_push:true })`. Rupiah format with dots (`formatThousands` style). Never throws (logs warn).
- Confirm and approve-changes call it without awaiting the result in the response path (`Promise.resolve().then(...).catch(warn)`), after their commit/update succeeded. Their responses are unchanged.

- [ ] **Step 1: Failing tests:** available patient → one `createPatientNotification` call with the exact title/link/popup values; gate closed → not called, `{sent:false}`; notification throws → resolves `{sent:false}`; confirm handler success still answers 200 when notify rejects; approve-changes success triggers notify; approve-changes 404 path does not.
- [ ] **Step 2: Run** `... jest ... ClinicBillAutoPay SundayClinicBillingConfirmNotify sundayClinicBillingAudit` → FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(billing): notify the patient in the portal when her bill is confirmed`.

### Task 6: Patient routes and cashier VA status

**Files:**
- Modify: `staff/backend/routes/patient-checkup-prepay.js`, `staff/backend/security/patientRouteAccess.js:92-93`, `staff/backend/services/sunday-clinic/billing.js` (`getBillingByMrId` response), `staff/public/scripts/sunday-clinic/components/shared/billing.js` (bill panel line), `staff/public/index-adminlte.html` + `staff/public/sw.js` (staff assets: next unused version after checking `/var/www/dokterdibya-staff-releases` and `origin/main`; at plan time v513 is live → v514)
- Test: `PatientCheckupPrepayRoutes.test.js`, `patientRouteAccess.test.js`, `staff/backend/tests/unit/SundayClinicBillingVaStatus.test.js` (new), `WebHardeningPlan.test.js`

**Interfaces:**
- `GET /api/patient/checkup-prepay/bill/:mrId` → `{ success:true, available, bill: <getBillForPatient result>, methods }` (when not available: `available:false`, `bill:null`, no bill query).
- `POST /api/patient/checkup-prepay/bill/:mrId/checkout` body `{ payment_method }` → 201 `{ success:true, order }`; errors through the existing `fail()`.
- Whitelist: GET `bill/[^/]+`, POST `bill/[^/]+/checkout`; `bill/x/other` stays refused.
- `getBillingByMrId` response gains `va_payment: null | { status:'pending'|'paid'|'expired'|'failed', method_label, amount_idr, created_at, paid_at, order_ref }` = newest bill order for this `mr_id` (read-only query on `payment_orders` with `product_code = 'tagihan_klinik'` and `JSON_UNQUOTE(JSON_EXTRACT(item_snapshot,'$.mr_id')) = ?`).
- Staff panel: under the bill total, a muted line — pending: `VA <bank> dibuat <HH:mm>, menunggu pembayaran Rp<amount>`; paid and bill paid: `Dibayar via VA <bank> <HH:mm> (lunas otomatis)`; paid but bill still confirmed: `VA <bank> dibayar <HH:mm> — masuk saldo, tandai lunas di kasir` (warning colour). Values escaped. Staff shell shows a toast on `clinic_bill_autopay_failed` ("Pembayaran VA diterima untuk <mr_id>, tagihan belum lunas otomatis: <reason>. Tandai lunas di kasir.") — reuse the prepay-paid toast handler location.

- [ ] **Step 1: Failing tests:** route returns the service bill for the token patient and passes `req.patient.id`; another patient's bill → 404 body; checkout returns 201 and never reads an amount from the body; whitelist allow/deny cases; `getBillingByMrId` includes `va_payment` for a bill with a paid order and `null` without; staff version sync test.
- [ ] **Step 2: Run** `... jest ... PatientCheckupPrepayRoutes patientRouteAccess SundayClinicBillingVaStatus WebHardeningPlan` → FAIL.
- [ ] **Step 3: Implement**, bump staff assets in every place the version tests require.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(billing): patient bill routes and VA status on the cashier panel; staff assets v514`.

### Task 7: Portal bill payment page

**Files:**
- Modify: `public/scripts/checkup-prepay.js` (a `?tagihan=<mr_id>` mode), all patient asset version references in `public/` (current `20261205isi1` → `20261205tagihan1`)
- Test: `CheckupPrepayContract.test.js`, `WebHardeningPlan.test.js`

**Interfaces:**
- `?tagihan=<mr_id>` (validated `/^[A-Za-z0-9-]{3,20}$/`) loads `GET /bill/:mrId` and renders: title "Tagihan Klinik Privat", items (name, qty, total), "Total Rp…", "Dipotong dari saldo Rp…" when > 0, **"Sisa yang dibayar Rp…"**, method cards (from `methods`), note "VA berlaku 3 jam. Bayar sebelum meninggalkan klinik.", button "Bayar Rp…" → `POST /bill/:mrId/checkout` → existing VA screen and polling (`/orders/:ref`).
- `va_reason` copy: `paid` → "Tagihan ini sudah lunas. Terima kasih."; `pending_changes` → "Tagihan sedang diperbarui. Silakan tanyakan ke kasir."; `covered_by_saldo` → "Saldo Anda cukup untuk tagihan ini. Silakan konfirmasi ke kasir."; `below_minimum` → "Sisa tagihan di bawah Rp10.000. Silakan bayar di kasir."; not available → "Pembayaran tagihan dari portal belum tersedia. Silakan bayar di kasir."
- After a paid bill order: if the bill is `paid` → "Tagihan lunas. Terima kasih." with "Ke portal"; if still `confirmed` → "Pembayaran diterima. Kasir sedang menyelesaikan tagihan Anda." and, when `amount_due_idr > 0` after the payment (total went up), "Pembayaran Rp<credit> sudah masuk ke saldo Anda. Sisa tagihan Rp<due> dapat dibayar di kasir." The paid screen re-reads `GET /bill/:mrId` every 5 s for up to 2 minutes to switch to "Tagihan lunas".
- Package and top-up modes unchanged; every value escaped; fetches keep `?_t=` + `Cache-Control: no-cache`; no `vh` units; works at 375 px.

- [ ] **Step 1: Failing contract tests:** script calls `/bill/` and `/checkout` under `/bill/`, contains each `va_reason` copy above, the "Sisa yang dibayar" label, the 3-hour note, and handles `tagihan=`; no `20261205isi1` remains in `public/`.
- [ ] **Step 2: Run** `... jest ... CheckupPrepayContract WebHardeningPlan` → FAIL.
- [ ] **Step 3: Implement**; bump the patient version.
- [ ] **Step 4: Run** `... jest ... CheckupPrepay SaldoSaya WebHardeningPlan Patient` → PASS (known pre-existing failure only: `PatientBirthDateWheelNavigation`).
- [ ] **Step 5: Browser check** with a local stub server (Python, like the top-up check): bill 300000 with saldo 100000 → "Sisa yang dibayar Rp200.000", pick Mandiri → VA screen Rp200.000; paid + bill paid → "Tagihan lunas"; `covered_by_saldo` and `pending_changes` copies; 375 px without horizontal scroll.
- [ ] **Step 6: Commit** `feat(portal): pay a Klinik Privat bill by VA; patient assets 20261205tagihan1`.

### Task 8: Full suite, deploy (switch off), docs

**Files:**
- Modify: `CLAUDE.md` (section 54), memory `duitku_checkup_prepay_status.md`

- [ ] **Step 1:** Full suite on the VPS for base (`origin/main`) and head; compare failing lists → no new failures.
- [ ] **Step 2:** Final whole-branch review before deploy (controller).
- [ ] **Step 3:** Push to `main`; deploy via git bundle + `www-data` ff-merge; stage staff assets before the merge (memory `staff_asset_release_staging`); `pm2 reload ecosystem.config.js --only dibyaklinik-backend --update-env` from `staff/backend`. No migration. Leave `CLINIC_BILL_PAY_LIVE` unset.
- [ ] **Step 4: Verify live:** health 200; for P2026669 `getBillPayAvailability` → `bill_pay_not_open_yet`; confirming a bill sends no notification while closed (service-level check, no real bill change); staff assets verified on both origins; `sw.js` serves the new patient version (recheck after 60 s).
- [ ] **Step 5:** Commit docs `docs: record Klinik Privat bill VA payment (CLINIC_BILL_PAY_LIVE off)`; tell Boss the pilot steps (set `CLINIC_BILL_PAY_LIVE=true` + `CLINIC_BILL_PAY_PATIENTS=P2026669`, reload, create a small real bill for a test visit, pay it, check bill paid + ledger + closing, then clear the pilot list).
