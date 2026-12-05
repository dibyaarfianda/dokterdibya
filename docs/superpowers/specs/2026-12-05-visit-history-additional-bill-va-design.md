# Riwayat Kunjungan + Rincian Tagihan + Bayar Tagihan Tambahan dengan VA — Design

Date: 2026-12-05. Status: draft, waiting for user approval.

## Intent

Patients open **Riwayat Kunjungan** in the portal and see nothing under "Riwayat Selesai", even for visits they already paid. The user wants:

1. The visit list to show every visit.
2. Opening a visit to show that visit's bill in detail (main bill and any additional bills).
3. When staff confirm an **additional bill** (tagihan tambahan), the portal shows a pop up at once, and the patient can **pay it by VA** from the portal (user decision 5 Dec 2026: option B, approach 1).

## Current state (verified in code)

- `public/riwayat-kunjungan.html` loads visits from `GET /api/sunday-clinic/patient-visits/:patientId`. Since commit `c8fc526f5` that route is `verifyStaffToken`, so patients get 403 and the completed list is always empty. The handler itself (`services/sunday-clinic/visit-walk-in.js#getPatientVisitsByPatientId`) still has an owner check for patients.
- `/api/patient-billing/:billingId/details` returns item names and quantities only, no prices. It is old Xendit-era code.
- Main bill VA (§54): `CheckupPrepayService.getBillForPatient/createBillOrder`, order `product_code 'tagihan_klinik'`, snapshot `{kind:'clinic_bill', mr_id, credit_idr, ...}`, paid callback credits live saldo category `tagihan` (`PatientCreditLedger.creditFromPaidOrder`), then `ClinicBillAutoPay.handlePaidOrder` marks the bill lunas from saldo (`markMainBillingPaid`, `requireFullSaldo`). Failure leaves the money as saldo and broadcasts `clinic_bill_autopay_failed`. Gate: `CLINIC_BILL_PAY_LIVE` (OFF in production).
- Additional bills (`sunday_clinic_additional_billings` + `_items`, with `price`/`total`): staff create a draft, confirm it, then mark it paid at the cashier with `cash|debit|transfer` only (`payment_method` ENUM). Mark-paid deducts obat stock (FIFO) and requires the main bill to be `paid`. A paid additional bill cannot be cancelled. Returns apply to the main bill only.
- Closing counts additional bills as transactions; saldo is counted only for main bills (`saldoUsage` from `getUsageForBillings`, `summary.saldo_paid_total`, `cash_expected_total`, present only when > 0).
- Portal pop ups exist: `createPatientNotification({..., popup_on_open: true})`, read by `GET /api/patient-notifications/popup-pending` and shown by `public/scripts/patient-shell/features/notification-controller.js` (title, message, link).

## Goals

- G1. Riwayat Kunjungan lists all of the patient's visits (every location), newest first, plus upcoming/cancelled bookings as today.
- G2. Tapping a Klinik Privat visit shows its bill: items (name, qty, unit price, total), bill total, saldo used, amount paid/due, status (Lunas / Belum dibayar / Dibatalkan), paid date; then each confirmed/paid/cancelled additional bill with the same detail. Visits at other hospitals show no bill section.
- G3. Confirming an additional bill creates a portal pop up (always, not only when VA is open) and a push.
- G4. A confirmed additional bill can be paid by VA from the portal, following the main bill VA rules (approach 1: VA → saldo `tagihan` → auto lunas from saldo).
- G5. Closing stays correct: saldo used for an additional bill counts as saldo, not cash.

## Non-goals

- No change to how main bills are paid or to the main bill pop up rule (it still appears only when VA is allowed).
- No QRIS for bills (VA only, §54).
- No returns on additional bills.
- No new gate: additional bill VA follows `CLINIC_BILL_PAY_LIVE` / `CLINIC_BILL_PAY_PATIENTS`. While the gate is off, the pop up and the visit detail say "bayar di kasir".

## Anti-goals

- A patient seeing another patient's visit or bill.
- VA money that is neither saldo nor a paid bill.
- A closing day whose cash total includes money that came by VA.
- A patient response that names a pregnancy outcome (existing rule, unchanged).

## Approaches

1. **Chosen: same as the main bill.** VA → live saldo `tagihan` → system marks the additional bill paid from saldo (`payment_method 'saldo'`, ledger usage rows), closing counts it as saldo. On any failure, the money stays saldo and staff get the existing alert.
2. VA marks the additional bill paid directly (`payment_method 'va'`). Rejected: when the bill is already paid in cash or the day is closed, the money has no home, and the patient's existing saldo would not be used.

## Design

### Backend: visit history for patients

- New patient route `GET /api/patient/visits` (`verifyPatientToken`, no-store headers, whitelisted in `security/patientRouteAccess.js`). Returns the patient's visits from `sunday_clinic_records` (same fields and location config as the staff handler; patient id from the token, never from the URL), each Klinik Privat visit with a bill summary: `{status, total_idr, amount_due_idr, paid_at}` for the main bill when its status is `confirmed|paid|cancelled`, and `additional_count`, `additional_unpaid_count`.
- New patient route `GET /api/patient/visits/:mrId/bill`: ownership check (`patient_id` = token patient). Returns the main bill (items with price and total, total, saldo used, amount due, status, paid_at, payment method label) and the additional bills with status `confirmed|paid|cancelled` (draft hidden), each with items, total, saldo used, amount due, status, paid_at, `va_allowed`, `va_reason`, `open_order`. Draft main bill → `{status:'draft'}` only ("Tagihan sedang disiapkan").
- `public/riwayat-kunjungan.html` switches to these routes. The old staff route stays staff-only.

### Backend: additional bill VA order

- Snapshot keeps `kind:'clinic_bill'` and the same product code, so crediting saldo is unchanged; it adds `additional_billing_id` (integer) and `reference_number`. Helpers in `constants/clinicBillPay.js`: `clinicBillAdditionalId(order)` (null for a main bill order).
- **Every "same bill" check compares `(mr_id, additional_billing_id)`**, not `mr_id` alone: one open VA per bill, `getBillForPatient` order lookup, `ClinicBillAutoPay` dispatch. Without this, a main bill order could be reused for an additional bill or the reverse.
- `CheckupPrepayService.getAdditionalBillForPatient(patientId, mrId, additionalId)` and `createAdditionalBillOrder({patient, mrId, additionalId, paymentMethod})`: same gate, minimum Rp10.000, expiry 180 min, VA only, no fee, pending cap, patient row lock, insert before calling Duitku. Amount due = ceil(additional total) − usable live saldo. Not payable when: main bill not `paid`, additional not `confirmed`, covered by saldo, below minimum, gate off.
- Patient routes: `GET /api/patient/checkup-prepay/bill/:mrId/additional/:id`, `POST .../additional/:id/checkout` (whitelisted; amount never read from the body).

### Backend: auto lunas from saldo

- Refactor the additional mark-paid handler into a core `markAdditionalBillingPaid({mrId, additionalBillingId, user, body, requireFullSaldo})` returning `{status, code, body}` like `markMainBillingPaid`; the route calls the core.
- Migration: `payment_method` ENUM gets `'saldo'` appended. The method column for a VA-paid bill is `'saldo'`; the VA order ref goes into `payment_notes`.
- Saldo spend for an additional bill: lock order bill row → `lockLiveBalances(patient)` → pending refund hold (locking read) → plan usage (category `tagihan` first) → ledger usage rows with `source_type 'sc_additional_billing'`, `source_id '<additionalId>:<category>'`. With `requireFullSaldo`, usable saldo must cover the whole total, else `INSUFFICIENT_SALDO` and nothing changes.
- `ClinicBillAutoPay` branches on `clinicBillAdditionalId(order)`: calls the additional core with the accounting-date guard (`additionalBillingId` set), retries once on `LOCK_BUSY`, broadcasts `billing_updated`, and on failure keeps the money as saldo and broadcasts `clinic_bill_autopay_failed` naming the additional reference. Already-paid handling uses the additional bill's `paid_at` with `billPaidByVa`.

### Closing

- Load ledger usage for additional bill ids (same lock option on every path), set `saldo_amount` on paid additional sources, and include them in `saldo_paid_total` and `cash_expected_total`. Fields stay absent when 0, so already closed days keep their fingerprint.

### Notification on confirm

- After the additional confirm commits, `notifyAdditionalBillConfirmed(mrId, additionalId)` (never throws, never blocks the staff response): `type 'system'`, title "Tagihan Tambahan Klinik Privat", message with the amount due; link to the VA page when `va_allowed`, else to `/riwayat-kunjungan.html?mr=<mr>` with "Silakan bayar di kasir."; `popup_on_open: true`, `send_push: true`.

### Portal

- `riwayat-kunjungan.html`: visit cards show a bill chip (Lunas / Belum dibayar / Tagihan tambahan belum dibayar). Tapping a Klinik Privat card opens a detail sheet with the main bill and additional bills; an unpaid additional bill with `va_allowed` shows "Bayar dengan VA". `?mr=<mr>` opens that visit's sheet directly.
- `bayar-estimasi.html` / `scripts/checkup-prepay.js`: `?tagihan=<mr>&tambahan=<id>` mode, reusing the bill mode UI with the additional endpoints and copy "Bayar tagihan tambahan".
- Patient asset version bump (`public/sw.js`, page `?v=`), staff version bump if staff assets change.

### Tests

- Unit: snapshot helpers, "same bill" matching, amount due, not-payable reasons, auto-pay dispatch and failure paths, closing with additional saldo (fingerprint unchanged at 0), patient routes ownership, whitelist test.
- Isolated DB verifier (VPS scratch DB) like `verify-checkup-prepay-usage-isolated.js`: confirm → order → simulated paid callback → saldo credit → additional paid with usage rows → closing line.

## Cashier: "Saldo pasien" method (user decision 5 Dec 2026)

- The cashier mark-paid of an additional bill gets a fourth method **"Saldo pasien"** (`payment_method 'saldo'`), which calls the same core with `requireFullSaldo`. Cash, debit and transfer are unchanged and never touch saldo.
- Builder's call: "Saldo pasien" pays the whole bill or nothing (no split saldo + cash). The cashier panel shows the patient's usable live saldo next to the method and disables it when the saldo is below the bill total. The cashier sends `expected_saldo_idr`; a mismatch returns 409 "Saldo pasien berubah. Muat ulang tagihan."
- Rejected: always spending saldo first like the main bill (bigger change to the cashier flow).

## Builder's calls (from the review, open to correction)

- **Closed visit day.** An additional bill is booked to the visit date; once that day is closed, mark-paid is refused. So `va_reason 'day_closed'` hides "Bayar dengan VA" (copy: "Silakan bayar di kasir.") when the bill's accounting date is closed. A VA paid anyway (opened before closing) follows the existing failure rule: money stays saldo + staff alert.
- **One open bill VA per patient.** Two bill VAs would both subtract the same saldo and the second auto lunas would fail. A checkout while another bill VA (main or additional) of the patient is open returns that open order when it is for the same bill, else 409 "Selesaikan dulu pembayaran VA tagihan sebelumnya." This also applies to the main bill checkout.
- **Main bill always paid first.** Creating an additional bill already requires the main bill to be lunas, so the confirm pop up never meets an unpaid main bill.
- Ledger `source_type` is `VARCHAR(30)`, so the new value is `sc_additional_billing`.

## Left to the builder

- Exact copy, layout of the detail sheet, and file split.
- Patient merge/deletion: confirm the new ledger `source_type` rows move/delete with the existing `patient_credit_ledger` handling.

## Deploy order

Migration (ENUM `'saldo'`) → ff-merge → asset staging/verifier → pm2 reload. Gate stays as it is (`CLINIC_BILL_PAY_LIVE`).
