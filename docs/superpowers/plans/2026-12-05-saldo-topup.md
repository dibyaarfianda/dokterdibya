# Isi Saldo Nominal Bebas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Patients type a saldo amount, pay amount + the Duitku fee of the chosen VA, and receive exactly the typed amount as saldo labelled "Isi saldo".

**Architecture:** A top-up is a `checkup_prepay` order with `product_code 'isi_saldo'` and an `item_snapshot` of `{kind:'topup', category:'isi_saldo', credit_idr, fee_charged_idr, method, priced_at}`. `amount_idr` stays what Duitku charges (amount + fee), so callback/reconcile amount checks are unchanged; only the ledger credit, labels and the patient/staff displays read `credit_idr`. Its own switch `CHECKUP_TOPUP_LIVE` gates production.

**Tech Stack:** Node/Express, mysql2, jest (run on the VPS temp copy, see memory `vps_jest_runner_and_drug_audit_status`), vanilla JS portal (`public/`), staff panel (`staff/public/`).

**Spec:** `docs/superpowers/specs/2026-12-05-saldo-topup-design.md`

## Global Constraints

- Minimum top-up Rp50.000, whole rupiah, multiple of Rp1.000.
- Cap: all live saldo (held saldo included) + amounts (`credit_idr`) of open top-up orders ≤ Rp5.000.000; sandbox saldo not counted; checked after `lockLiveBalances(connection, patientId)` inside a transaction.
- Fee = Duitku `totalFee` for the method code from Get Payment Method at checkout, never from the request; on failure refuse checkout (503 "Biaya pembayaran belum dapat dihitung. Silakan coba lagi.").
- Package orders behave exactly as today (same ledger credit, labels, prices). The fee applies only to top-up.
- Production gate: top-up available only when `getAvailability` is available AND (`mode === 'sandbox'` OR env `CHECKUP_TOPUP_LIVE === 'true'`).
- Fee is not refunded on withdrawal; patient copy before paying: "Biaya pembayaran tidak dikembalikan bila saldo dicairkan."
- `isi_saldo` is a ledger-only category: never add it to `CONSULTATION_CATEGORIES`. Label "Isi saldo".
- Patient copy never says "dompet" or "e-money".
- Commits without a Co-Authored-By line (CLAUDE.md).
- Patient endpoints send no-cache headers; every new patient route is added to `security/patientRouteAccess.js`.

## Review Focus

1. A Duitku callback for a top-up order credits `credit_idr`, not `amount_idr` (Rp100.000, not Rp104.000), and a second callback does not double-credit → Task 2 test.
2. Two checkouts at once that each fit but together exceed Rp5.000.000 → the second is refused (lock) → Task 3 test with sequential calls on the same fake connection asserting the lock query ran before the sum.
3. Amount typed as "100.000", "1e5", 50000.5 or 49999 → 400 with a clear message, no order → Task 3 test.
4. A top-up when `CHECKUP_TOPUP_LIVE` is off in production → 403, packages still payable → Task 3 test.
5. An old/package order viewed after this change still shows `credit_idr` equal to `amount_idr` and its package label → Task 3 test.

---

### Task 1: Duitku fee lookup

**Files:**
- Modify: `staff/backend/utils/duitku-payment.js`
- Test: `staff/backend/tests/unit/DuitkuPayment.test.js`

**Interfaces:**
- Produces: `getPaymentFees(amount: number) -> Promise<Object<methodCode:string, fee:number>>` (exported). POST `${host}/webapi/api/merchant/paymentmethod/getpaymentmethod` with `{merchantcode, amount, datetime:'YYYY-MM-DD HH:mm:ss' (server local time), signature: HMAC_SHA256(merchantCode + amount + datetime, apiKey)}`; returns `{ I1: 3000, ... }` from `paymentFee[].paymentMethod/totalFee`. Throws when `responseCode !== '00'` or the request fails.

- [ ] **Step 1: Write the failing tests** in the existing `describe('payment methods offered to patients')` file:
  - `getPaymentFees posts the signed request to the active host and maps totalFee by method` — `axios.post` resolves `{data:{responseCode:'00', paymentFee:[{paymentMethod:'I1', totalFee:'3000'},{paymentMethod:'M2', totalFee:4000}]}}`; expect result `{I1:3000, M2:4000}`, URL ends `/paymentmethod/getpaymentmethod`, body `signature === hmac(MERCHANT + 100000 + body.datetime)`, `body.datetime` matches `/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/`.
  - `getPaymentFees throws on a non-00 answer and on a request error`.
- [ ] **Step 2: Run** `JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false --runInBand --forceExit DuitkuPayment` → FAIL (`getPaymentFees is not a function`).
- [ ] **Step 3: Implement** `getPaymentFees` in `utils/duitku-payment.js` next to `checkTransaction`, reusing `readConfig`, `hmacHex`, `describeError`, `REQUEST_TIMEOUT_MS`; host from `readConfig()` (add `paymentMethodUrl`).
- [ ] **Step 4: Run** the same command → PASS.
- [ ] **Step 5: Commit** `feat(duitku): read payment fees per method`.

### Task 2: Top-up constants, ledger credit and reserved code

**Files:**
- Create: `staff/backend/constants/saldoTopup.js`
- Modify: `staff/backend/constants/checkupPrepayProducts.js` (`orderLabel`), `staff/backend/services/PatientCreditLedger.js` (`creditFromPaidOrder`), `staff/backend/services/PrepayPackageRepository.js` (`savePackage`)
- Test: `staff/backend/tests/unit/SaldoTopup.test.js` (new), existing ledger/products tests

**Interfaces:**
- Produces from `constants/saldoTopup.js`: `TOPUP_PRODUCT_CODE = 'isi_saldo'`, `TOPUP_CATEGORY = 'isi_saldo'`, `TOPUP_LABEL = 'Isi saldo'`, `TOPUP_MIN_IDR = 50000`, `TOPUP_STEP_IDR = 1000`, `TOPUP_MAX_BALANCE_IDR = 5000000`, `isTopupOrder(order) -> boolean` (product_code `isi_saldo` AND snapshot `kind === 'topup'`), `topupCredit(order) -> number|null` (snapshot `credit_idr` when integer, > 0 and ≤ `amount_idr`), `saldoCategoryLabel(code) -> string` (`'Isi saldo'` for `isi_saldo`, else `CONSULTATION_CATEGORIES[code] || code`).
- `orderLabel(order)` returns `'Isi saldo'` for top-up orders.
- `creditFromPaidOrder` for a top-up: category `isi_saldo`, amount `topupCredit(order)`; throws `'Order isi saldo tanpa nominal saldo yang valid'` when null. Returns `{category:'isi_saldo', product:'isi_saldo', credit_idr, gateway_mode}`. Package orders unchanged.
- `savePackage` throws `Error` with `code = 'RESERVED_CODE'` when `input.code === 'isi_saldo'`.

- [ ] **Step 1: Write failing tests:**
  - `SaldoTopup.test.js`: `isTopupOrder` true only for code + kind; `topupCredit` returns 100000 for `{amount_idr:104000, item_snapshot:'{"kind":"topup","credit_idr":100000}'}` and null for credit 0, 104001, `"100000"`, missing; `saldoCategoryLabel('isi_saldo') === 'Isi saldo'`, `saldoCategoryLabel('obstetri') === 'Kehamilan (Obstetri)'`; `orderLabel(topupOrder) === 'Isi saldo'`.
  - Ledger test `a paid top-up credits credit_idr to isi_saldo` — fake executor records the INSERT; expect params `[patient, 'isi_saldo', 100000, 'live', 'payment_order', '<id>', ...]`; `a top-up without a valid credit_idr throws`; `a package order still credits amount_idr to its category` (existing test stays green).
  - Repository test `savePackage refuses the reserved code isi_saldo`.
- [ ] **Step 2: Run** `... jest ... SaldoTopup PatientCreditLedger CheckupPrepayProducts PrepayPackage` → new tests FAIL.
- [ ] **Step 3: Implement** the constants module, then the three modifications.
- [ ] **Step 4: Run** the same command → PASS, plus `PremiumPaymentService DuitkuWebhook` → PASS (a duplicate callback still hits ER_DUP_ENTRY → already paid).
- [ ] **Step 5: Commit** `feat(prepay): ledger credit and labels for saldo top-up orders`.

### Task 3: Top-up availability and order creation

**Files:**
- Modify: `staff/backend/services/CheckupPrepayService.js`
- Test: `staff/backend/tests/unit/CheckupPrepayService.test.js`

**Interfaces:**
- Consumes: Task 1 `duitku.getPaymentFees`, Task 2 constants and `isTopupOrder`/`topupCredit`, `ledger.lockLiveBalances(connection, patientId) -> [{category, balance_idr}]`.
- Produces:
  - `getTopupAvailability(patientId) -> {available:boolean, mode, reason}`; reason `'topup_not_open_yet'` when production and `CHECKUP_TOPUP_LIVE !== 'true'`, else the package reason.
  - `getTopupFees() -> Promise<Array<{key, label, type, fee_idr}>>` for the enabled methods (fees from `getPaymentFees(TOPUP_MIN_IDR)`), methods missing from Duitku's answer are left out.
  - `createTopupOrder({patient, amountIdr, paymentMethod}) -> publicOrder`. Errors (`PremiumError` code, status): `INVALID_AMOUNT` 400 "Nominal isi saldo minimal Rp50.000, kelipatan Rp1.000." (non-integer, < min, not multiple of 1000); `INVALID_METHOD` 400; `TOPUP_NOT_AVAILABLE` 403 "Isi saldo belum tersedia."; `FEE_UNAVAILABLE` 503 (Global Constraints copy); `SALDO_CAP` 409 "Saldo maksimal Rp5.000.000. Anda masih dapat mengisi Rp<sisa>." ; `TOO_MANY_PENDING` 429 (same rule as packages). Reuses an open top-up order with the same `credit_idr`, method, `amount_idr` and mode. Cap check + INSERT run in one transaction on `db.getConnection()` after `lockLiveBalances`; Duitku is called after commit, like `createOrder`. `productDetails: 'Isi saldo Klinik Privat'`, returnUrl `.../bayar-estimasi.html?order=<ref>`.
  - `toPublicOrder` adds `kind: 'topup'|'package'`, `credit_idr` (top-up: `topupCredit`, package: `amount_idr`), `fee_charged_idr` (top-up snapshot fee, package 0); `category_label`/`saldo_label` 'Isi saldo' for top-up.
  - `getStatus` adds `topup: {available, reason, min_idr:50000, step_idr:1000, max_balance_idr:5000000, room_idr:<max − live − open top-ups, ≥ 0>}`; balances labels via `saldoCategoryLabel`.
- `createOrder` (packages) rejects `category === 'isi_saldo'` with `INVALID_CATEGORY`.

- [ ] **Step 1: Write failing tests** (extend `setup()` with `topupLive` env, `duitku.getPaymentFees` mock `{I1:3000, BR:3000, M2:4000}`, and a fake `db.getConnection()` sharing state with `fakeDb`, recording `beginTransaction/commit/rollback/release` and the lock query):
  - `top-up of 100000 by va_mandiri charges 104000 and snapshots credit 100000 and fee 4000` (assert INSERT params and `createTransaction` amount 104000).
  - `amounts 49999, 50000.5, 50500, "100000", 1e7 are refused with INVALID_AMOUNT and no order` (string → 400; 1e7 → SALDO_CAP instead).
  - `production without CHECKUP_TOPUP_LIVE refuses top-up (403) while packages stay available`; with it → available.
  - `cap counts live saldo and open top-ups; the lock runs before the sum` (live 4.900.000 → 100.000 ok, 101.000 → SALDO_CAP with room 100.000; then an open top-up of 100.000 makes the next 1.000 fail).
  - `fee lookup failure refuses checkout with FEE_UNAVAILABLE and creates no order`.
  - `a second tap reuses the open top-up order`.
  - `package checkout with category isi_saldo is refused`.
  - `a package order exposes kind package, credit_idr = amount_idr, fee_charged_idr 0`.
  - `status exposes topup availability, limits and room`.
- [ ] **Step 2: Run** `... jest ... CheckupPrepayService` → new tests FAIL.
- [ ] **Step 3: Implement** in `CheckupPrepayService.js`; keep `createOrder` unchanged apart from the reserved-code check.
- [ ] **Step 4: Run** `... jest ... CheckupPrepay` → PASS.
- [ ] **Step 5: Commit** `feat(prepay): free-amount saldo top-up orders`.

### Task 4: Patient routes

**Files:**
- Modify: `staff/backend/routes/patient-checkup-prepay.js`, `staff/backend/security/patientRouteAccess.js:92-93`
- Test: `staff/backend/tests/unit/PatientCheckupPrepayRoutes.test.js`, `staff/backend/tests/unit/patientRouteAccess.test.js`

**Interfaces:**
- `GET /api/patient/checkup-prepay/topup-fees` → `{success:true, available, methods:[{key,label,type,fee_idr}]}` (when not available: `methods: []`, no Duitku call).
- `POST /api/patient/checkup-prepay/topup-checkout` body `{amount_idr, payment_method}` → 201 `{success:true, order}`; `amount_idr` must be a JSON number (else 400 "Nominal isi saldo wajib diisi").
- Both no-store, `verifyPatientToken`; whitelist regexes gain `topup-fees` (GET) and `topup-checkout` (POST).

- [ ] **Step 1: Write failing tests:** route returns 201 and passes `{amountIdr:100000, paymentMethod:'va_bni'}` + profile to `createTopupOrder`; string amount → 400 without calling the service; `topup-fees` returns the service list; `patientRouteAccess` allows both and still refuses `/api/patient/checkup-prepay/topup-other`.
- [ ] **Step 2: Run** `... jest ... PatientCheckupPrepayRoutes patientRouteAccess` → FAIL.
- [ ] **Step 3: Implement** the two handlers (same profile lookup and `fail()` as `/checkout`) and the regexes.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat(prepay): patient routes for saldo top-up`.

### Task 5: Staff display and paid toast

**Files:**
- Modify: `staff/backend/services/StaffPrepayService.js`, `staff/backend/services/PatientRefundRequestService.js:549`, `staff/backend/services/CheckupPrepayNotifier.js`, `staff/public/scripts/pages/prepay-page.js:141`, `staff/public/index-adminlte.html` (every `v511` → `v512`), `staff/public/sw.js` (`STAFF_PWA_VERSION`)
- Test: `StaffPrepayService.test.js`, `CheckupPrepayNotifier.test.js`, the staff version-sync test in `WebHardeningPlan.test.js`

**Interfaces:**
- Staff order rows add `kind`, `credit_idr`, `fee_charged_idr`; category labels via `saldoCategoryLabel`. Order table shows amount column = `credit_idr` and, for top-up, a muted line "+ biaya Rp<fee> dibayar pasien".
- Notifier event `amount_idr` = credited amount (`topupCredit` for top-up), `productLabel` 'Isi saldo'.

- [ ] **Step 1: Write failing tests:** staff order list maps a top-up row to `{product_label:'Isi saldo', amount_idr:104000, credit_idr:100000, fee_charged_idr:4000}`; balances with `isi_saldo` get label 'Isi saldo'; notifier sends 100000 for a top-up and `amount_idr` for a package.
- [ ] **Step 2: Run** `... jest ... StaffPrepayService CheckupPrepayNotifier PatientRefundRequest` → FAIL.
- [ ] **Step 3: Implement**; bump staff assets to `v512` in all places the existing version tests require.
- [ ] **Step 4: Run** `... jest ... StaffPrepay CheckupPrepayNotifier PatientRefundRequest WebHardeningPlan` → PASS.
- [ ] **Step 5: Commit** `feat(prepay): staff labels and toast for saldo top-up; staff assets v512`.

### Task 6: Portal top-up form

**Files:**
- Modify: `public/scripts/checkup-prepay.js`, `public/scripts/saldo-saya.js` (`renderPayCard`), all `20261205saldo3` references in `public/` → `20261205isi1` (incl. `public/sw.js` `CACHE_VERSION`)
- Test: `staff/backend/tests/unit/CheckupPrepayContract.test.js`, `SaldoSayaPage.test.js`, `WebHardeningPlan.test.js`

**Interfaces:**
- Consumes Task 4 routes and the Task 3 `status.topup` object and order fields `kind`, `credit_idr`, `fee_charged_idr`.
- `bayar-estimasi.html?isi=1` opens the top-up form; the form shows only when `status.topup.available`. Number input (inputmode numeric, min 50000, step 1000), method cards from `topup-fees`, breakdown lines: "Isi saldo Rp100.000", "Biaya <method label> Rp4.000", total "Rp104.000", "Saldo yang masuk Rp100.000", note "Biaya pembayaran tidak dikembalikan bila saldo dicairkan." Button "Bayar Rp104.000". Shows `room_idr` when smaller than Rp5.000.000. Server error messages shown as-is.
- Paid screen and order summary use `credit_idr` for "bertambah"; VA instructions keep `amount_idr` (what the bank charges).
- Saldo Saya `renderPayCard` adds a second link "Isi saldo" → `/bayar-estimasi.html?isi=1` (secondary style).

- [ ] **Step 1: Write failing contract tests:** script calls `/topup-fees` and `/topup-checkout`, contains the fee note copy, uses `credit_idr` in the paid copy (`/bertambah ' \+ escapeHtml\(rupiah\(order\.credit_idr/`), handles `isi=1`; Saldo Saya script contains `'/bayar-estimasi.html?isi=1'`.
- [ ] **Step 2: Run** `... jest ... CheckupPrepayContract SaldoSaya` → FAIL.
- [ ] **Step 3: Implement** in `checkup-prepay.js` (text nodes or `escapeHtml` for every value) and `saldo-saya.js`; bump patient version.
- [ ] **Step 4: Run** `... jest ... CheckupPrepay SaldoSaya WebHardeningPlan Patient` → PASS (only the known pre-existing `PatientBirthDateWheelNavigation` failure).
- [ ] **Step 5: Browser check** in the built-in browser with `?mockApi=1`-style local stubs or the local harness from memory `local_staff_ui_harness`: amount 100000 + Mandiri shows Rp104.000 total; 49000 shows the server error; 375 px width without horizontal scroll.
- [ ] **Step 6: Commit** `feat(portal): free-amount saldo top-up form; patient assets 20261205isi1`.

### Task 7: Config, deploy, docs

**Files:**
- Modify: `staff/backend/.env.example` (document `CHECKUP_TOPUP_LIVE=false`), `CLAUDE.md` (section 53), memory `duitku_checkup_prepay_status.md`

- [ ] **Step 1:** Full suite on the VPS temp copy for base `origin/main` and head; `comm` the failing lists → no new failures.
- [ ] **Step 2:** Push to `main`; deploy via git bundle + `www-data` ff-merge; stage staff assets `v512` before the merge (memory `staff_asset_release_staging`); `pm2 reload ecosystem.config.js --only dibyaklinik-backend` from `staff/backend`. Leave `CHECKUP_TOPUP_LIVE` unset.
- [ ] **Step 3: Verify live:** health 200; patient status for P2026669 shows `topup.available:false, reason:'topup_not_open_yet'`; `topup-checkout` → 403 with no new order; packages still available; `sw.js` serves `20261205isi1` (recheck after 60 s for nginx open_file_cache).
- [ ] **Step 4:** Commit docs `docs: record saldo top-up (CHECKUP_TOPUP_LIVE off until Duitku confirms)`.
