# Cashier Bill Card Follows the Patient's Payment Choice — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The bill reaches the patient's portal at confirm; the cashier's main button follows the patient's choice (cash / VA / QRIS / saldo); the patient can pay a saldo-covered bill herself; the cashier can switch a bill to cash/saldo for a patient at the counter.

**Architecture:** Backend: confirm handlers set `portal_shown_at` and notify; cashier mark-paid requires a recorded choice (`patient_cash_chosen_at`); a staff "payment-choice" route records it; a patient "saldo" route pays through `ClinicBillAutoPay` with a system actor. Frontend: a pure `billPaymentAction()` decides the card button; the portal modal gets a "Bayar dengan saldo" button.

**Tech Stack:** Node/Express, MySQL (mysql2), jest; staff ES modules; patient plain scripts.

**Spec:** `docs/superpowers/specs/2026-12-10-cashier-bill-payment-choice-design.md`

## Global Constraints

- Copy (exact): "Pilih pembayaran", "Tandai Lunas", "Menunggu pembayaran pasien", "Sudah lunas", note "Tunai", "Virtual Account <bank>" (bank = label without "VA " and without the bracket note), "QRIS", "Saldo", link "Pasien mengganti pembayaran", portal button "Bayar dengan saldo", refusal "Saldo Anda berubah. Muat ulang tagihan."
- Main bill with partial saldo: note "Saldo Rp50.000 + Tunai Rp155.000" / "Saldo Rp50.000 + Virtual Account BNI" (rupiah `Rp` + id-ID thousands, no decimals).
- The staff switch only records cash (or saldo when saldo covers the bill); never opens VA/QRIS.
- System actor name for the saldo payment: `Sistem (Saldo)`; payment_method `saldo`.
- No migration (columns `portal_shown_at`, `patient_cash_chosen_at` exist on both bill tables).
- Staff version bump v540; patient bump `20261210pilih1`. No Co-Authored-By in commits.

## Review Focus

1. Bill confirmed before deploy, never printed: still shown at first print (print setter kept) and the card shows "Pilih pembayaran" + link.
2. Patient taps "Bayar dengan saldo" twice / on a closed accounting day / after withdrawing saldo: one ledger usage, 409 with the refusal copy, nothing spent.
3. Cashier presses Tandai Lunas from an old cached page with no choice recorded: server 409 `CHOICE_REQUIRED`.
4. Staff switch while a VA is pending: confirm dialog names the method and expiry; bill then payable in cash; late VA → existing saldo alert.
5. Additional bill: same button rules; partial saldo note not shown (additional saldo is whole-bill only).

---

### Task 1: Confirm sends the bill to the portal

**Files:**
- Modify: `staff/backend/services/sunday-clinic/billing.js` (`postBillingByMrIdConfirm` ~759, `postBillingByMrIdAdditionalByAdditionalBillingIdConfirm` ~1904)
- Test: `staff/backend/tests/unit/SundayClinicBillingConfirmNotify.test.js`

**Interfaces:** Produces: confirm response adds `portal_sent: boolean`. Uses existing `notifyBillConfirmedSafely(mrId)`, `notifyAdditionalBillConfirmedSafely(mrId, id)`.

- [ ] Step 1: Tests: main confirm runs `UPDATE ... SET portal_shown_at = COALESCE(portal_shown_at, NOW())` in the same transaction; after commit calls notify once when the row had `portal_shown_at` null before (read in the FOR UPDATE select); `portal_sent` true then, false when already shown. Same for additional confirm. Replace the old "not at confirm" assertions.
- [ ] Step 2: Run `JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false SundayClinicBillingConfirmNotify` → FAIL.
- [ ] Step 3: Implement: select `portal_shown_at` in the confirm FOR UPDATE; add the COALESCE to the confirm UPDATE; after commit `if (firstShown) notify...Safely(...)`. Print handlers unchanged (fallback).
- [ ] Step 4: Run → PASS. Commit `feat(billing): confirm sends the bill to the portal`.

### Task 2: Cashier mark-paid needs a recorded choice

**Files:**
- Modify: `staff/backend/services/sunday-clinic/billing.js` (`markMainBillingPaid` ~901, `markAdditionalBillingPaid` ~2008)
- Test: `staff/backend/tests/unit/SundayClinicMarkPaidChoice.test.js` (new); fixtures in existing MarkPaid tests get `patient_cash_chosen_at`.

**Interfaces:** Produces 409 `{ code: 'CHOICE_REQUIRED', message: 'Pasien belum memilih cara bayar. Pakai "Pasien mengganti pembayaran" bila pasien membayar di kasir.' }`.

- [ ] Step 1: Tests: cashier path (`requireFullSaldo` false) on a confirmed bill whose locked row has `patient_cash_chosen_at` null → 409 CHOICE_REQUIRED, no stock/ledger query; with a value → proceeds as before; system path (`requireFullSaldo` true) never checks. Same for additional.
- [ ] Step 2: Run → FAIL.
- [ ] Step 3: Implement: after the status checks, `SELECT patient_cash_chosen_at FROM <table> WHERE id = ?` on the locked connection (main) / use `additionalBilling.patient_cash_chosen_at` (additional `SELECT ab.*`); refuse when null and not `requireFullSaldo`.
- [ ] Step 4: Run new + `SundayClinicMarkPaid*` + `ClinicBillAutoPay` → PASS. Commit.

### Task 3: Staff route "Pasien mengganti pembayaran"

**Files:**
- Modify: `staff/backend/services/sunday-clinic/billing.js` (new handlers), `staff/backend/routes/sunday-clinic/billing.js`
- Test: `staff/backend/tests/unit/SundayClinicPaymentChoice.test.js` (new)

**Interfaces:** `POST /api/sunday-clinic/billing/:mrId/payment-choice` and `/billing/:mrId/additional/:additionalBillingId/payment-choice`, body `{ choice: 'cash' }`; middleware `verifyToken, requireSuperadminOrAccountPermission('billing.process_payment'), requireOpenAccountingDate, broadcastSuccessfulBillingMutation`. Response `{ success: true, cash_chosen_at }`. Handler names `postBillingByMrIdPaymentChoice`, `postBillingByMrIdAdditionalByAdditionalBillingIdPaymentChoice`.

- [ ] Step 1: Tests: confirmed bill → `UPDATE ... SET patient_cash_chosen_at = NOW() WHERE id = ? AND status = 'confirmed'` (overwrite: a staff switch is the newest choice), billing audit `action: 'payment_choice_cash'` with the staff name, 200; paid/draft/cancelled → 409 "Tagihan tidak menunggu pembayaran."; choice other than 'cash' → 400; patient user → 403.
- [ ] Step 2: Run → FAIL. Step 3: implement. Step 4: PASS, commit.

### Task 4: Patient pays a saldo-covered bill herself

**Files:**
- Modify: `staff/backend/services/ClinicBillAutoPay.js` (add `payWithSaldo`), `staff/backend/services/CheckupPrepayService.js` (add `payBillWithSaldo`, change `covered_by_saldo` copy), `staff/backend/routes/patient-checkup-prepay.js`, `staff/backend/security/patientRouteAccess.js`
- Test: `staff/backend/tests/unit/ClinicBillSaldoPay.test.js` (new), `patientRouteAccess.test.js`

**Interfaces:**
- `ClinicBillAutoPay.payWithSaldo({ mrId, additionalId = null }) -> { outcome: 'paid'|'already_paid'|'refused', code?, message? }`: same guard + `attempt()` + LOCK_BUSY retry as `run()`, user `{ id: null, new_id: null, name: 'Sistem (Saldo)', role: 'system' }`, body `{ payment_method: 'saldo', notes: 'Dibayar pasien dengan saldo dari portal' }`, `requireFullSaldo: true`; broadcasts `billing_updated` on paid. Guard error → refused `DAY_CLOSED`.
- `CheckupPrepayService.payBillWithSaldo({ patientId, mrId, additionalId = null }) -> { paid: true }`; throws PremiumError: not visible/cancelled 404; paid 409 "Tagihan ini sudah lunas."; `pending_changes` 409; amountDue > 0 → 409 `SALDO_CHANGED` "Saldo Anda berubah. Muat ulang tagihan."; autopay SALDO_SHORT → same 409; DAY_CLOSED → 409 "Tagihan ini tidak dapat dibayar dengan saldo sekarang. Silakan ke kasir."
- Routes `POST /bill/:mrId/saldo`, `POST /bill/:mrId/additional/:id/saldo` (patient token, noStore); whitelist regex gains `bill\/[^/]+\/saldo|bill\/[^/]+\/additional\/\d+\/saldo`.
- `covered_by_saldo` message → "Saldo Anda cukup untuk tagihan ini."

- [ ] Steps: tests first (service + autopay + whitelist), FAIL, implement, PASS, commit.

### Task 5: Cashier card buttons and link

**Files:**
- Modify: `staff/public/scripts/sunday-clinic/components/shared/billing.js` (pure helper inside the test-extracted region; main card actions ~2165; additional rows ~1183; tour copy ~1123)
- Test: `staff/backend/tests/unit/CheckupPrepayCashierUi.test.js` (extract + run the pure helper)

**Interfaces:** `billPaymentAction(bill, saldo = { deduct: 0, remaining: total, partial: false }, now) -> { state: 'choose'|'cash'|'waiting'|'paid', label, enabled, note, canSwitch }`:
- paid → `{ state:'paid', label:'Sudah lunas', enabled:false }`.
- confirmed + `va_payment.status==='pending'` and unexpired → waiting, label "Menunggu pembayaran pasien", note "QRIS" or "Virtual Account <bank>" (prefixed "Saldo RpX + " when main partial saldo), canSwitch true.
- confirmed + `patient_cash_chosen_at` → cash, "Tandai Lunas", note "Saldo" when remaining 0, else "Tunai" (prefixed "Saldo RpX + Tunai RpY" when partial), canSwitch false.
- confirmed otherwise → choose, "Pilih pembayaran", disabled, canSwitch true.
- `va_payment.status==='paid'` on a confirmed bill keeps today's warning and Tandai Lunas enabled (money in saldo).
- Link click: `confirm()` text "Ubah ke bayar di kasir?" plus, when waiting, "<method> masih bisa dibayar sampai HH.MM. Kalau pasien tetap membayarnya, uang masuk ke saldo pasien."; then POST payment-choice and reload the card.
- Tour step 2 copy → "Konfirmasi mengirim tagihan ke HP pasien. Cetak invoice bila perlu (QR QRIS ikut tercetak)."; "Belum terlihat di HP pasien…" status copy → "Belum terlihat di HP pasien. Konfirmasi ulang atau cetak invoice."; PORTAL_SENT toast also shown after confirm when `portal_sent`.
- [ ] Steps: tests on the helper outputs (each state, partial saldo note, bank name), FAIL, implement, PASS, commit.

### Task 6: Portal "Bayar dengan saldo"

**Files:** Modify `public/scripts/clinic-bill-modal.js`; Test `staff/backend/tests/unit/ClinicBillModalUi.test.js`.

- [ ] When `bill.status === 'confirmed'` and `va_reason === 'covered_by_saldo'`: choice screen shows one primary button "Bayar dengan saldo" (`data-cbm="saldo"`), confirm screen "Bayar Rp<total> dengan saldo?" then POST `.../saldo`; on success reload → paid view; on 409 show the server message via `toast` and reload.
- [ ] Tests (source-level as the file's existing tests do), implement, PASS, commit.

### Task 7: Versions, docs, suite, deploy

- [ ] Bump staff v539→v540 (`index-adminlte.html`, `sw.js`), patient `20261210popup1`→`20261210pilih1` (all of `public/` + `GuidedTourUi.test.js`).
- [ ] CLAUDE.md §59: trigger now at confirm (print = fallback), button rules, saldo pay route, staff payment-choice route.
- [ ] Full unit suite vs baseline (14 suites / 87 tests), commit, push, ff main, stage v540, verify both origins, ff prod, pm2 reload as root, post-verify, live read-only checks.
