# Isi saldo nominal bebas (design)

Status: Draft with Boss's answers (2026-12-05), awaiting approval of this document. Builds on the prepay design docs of 2026-11-18, 2026-11-20 (Tahap 2) and 2026-11-21 (Tahap 3).

## Why

Besides paying a fixed visit-estimate package, a patient may type the amount she wants to put into her saldo (example Rp100.000) and pay it by Duitku VA. The saldo is deducted from Klinik Privat bills like package saldo, and unused saldo can be withdrawn like today.

## Boss decisions (2026-12-05)

- The Duitku payment fee is charged **to the patient, only for free top-up**. Package payments stay exactly as they are (clinic absorbs the fee).
- Withdrawal (pencairan) cost stays with the clinic, like today.
- Top-up has its **own switch `CHECKUP_TOPUP_LIVE`** (production). It stays off until Duitku confirms free top-up is allowed; switching it on is an `.env` change + reload. In sandbox, review accounts can test it as with packages.
- The payment fee is **not refunded** on withdrawal; only saldo comes back. The patient sees "Biaya pembayaran tidak dikembalikan bila saldo dicairkan." before paying.
- Approach **A**: top-up is a new kind of order inside the existing prepay system (same `payment_orders`, callback, ledger, notifier, staff page, cashier, withdrawals). Not a separate system.

## Facts this rests on

- Production Duitku fees (Get Payment Method, 2026-12-04, same for Rp50.000 / Rp100.000 / Rp1.000.000): VA BNI `I1` Rp3.000, VA BRI `BR` Rp3.000, VA Mandiri `M2` Rp4.000. Fees can change.
- Today the ledger credits `payment_orders.amount_idr` (`PatientCreditLedger.js`), and the callback and Check Transaction refuse an amount different from `amount_idr` (`PremiumPaymentService.js:220`).
- Ledger categories are checked with `isConsultationCategory` (booking categories obstetri / gyn_repro / gyn_special). `CONSULTATION_CATEGORIES` is also used by booking, so it must not get a new entry.
- Live saldo of any category pays any bill (Tahap 2 rule A); category is only a report label.

## Design

**Amounts (Claude's proposal, Boss may change):** minimum top-up Rp50.000, whole rupiah, multiple of Rp1.000. A patient's live saldo plus her open (pending, not expired) top-up orders may not exceed Rp5.000.000. Shown as plain messages when refused.

**Fee:** fee = Duitku's current fee for the chosen method, read from Get Payment Method at checkout (`totalFee`), never from the request. If the call fails, checkout is refused ("Coba lagi"), not guessed. Duitku is asked to charge `amount + fee`.

**Order row:** `order_type 'checkup_prepay'`, `product_code 'isi_saldo'`, `amount_idr = amount + fee` (what Duitku charges; keeps the callback amount check unchanged), `item_snapshot = {kind:'topup', category:'isi_saldo', credit_idr:<amount>, fee_idr_charged:<fee>, method, priced_at}`. A second tap with the same amount and method reuses the open order like packages do.

**Ledger:** for a snapshot with `kind:'topup'`, credit `credit_idr` (not `amount_idr`) to category `isi_saldo`. `isi_saldo` is allowed as a ledger-only category (its own constant, label "Isi saldo"), not added to `CONSULTATION_CATEGORIES`. Package orders must credit exactly as today (tests for both).

**Portal:** `bayar-estimasi.html` gets an "Isi saldo nominal lain" option: amount field, method choice, then a breakdown before paying ("Isi saldo Rp100.000 + biaya VA Mandiri Rp4.000 = Rp104.000; saldo yang masuk Rp100.000"). Saldo Saya gets an "Isi saldo" link next to "Bayar di muka" (to `/bayar-estimasi.html?isi=1`). Booking flow unchanged. Patient copy never says "dompet" or "e-money"; it says saldo for Klinik Privat.

**Staff:** "Pembayaran di Muka" order list labels the product "Isi saldo" and shows charged fee; balances and ledger show label "Isi saldo". Duitku's settled fee (`fee_idr`) is stored as today. Cashier, closing and withdrawals need no logic change beyond the label.

**Availability:** top-up is offered only when packages are available (`getAvailability`) AND, in production, `CHECKUP_TOPUP_LIVE=true`. Sandbox: review accounts only. The status response tells the portal whether top-up is open; checkout refuses it otherwise.

## Builder-check findings (2026-12-05)

- **Claude's call, fee change while an order is open:** the fee is read again at every checkout; reuse compares `amount_idr` (amount + fee), so a changed fee gives a new order. If Duitku's fee changes between checkout and payment, the clinic absorbs the difference; staff see it as charged fee (snapshot) vs `fee_idr`.
- **Claude's call, cap:** soft-but-locked cap. Counted: all live saldo (including saldo held by an open withdrawal) + amounts of open top-up orders; sandbox saldo not counted. Checked inside a transaction after `lockLiveBalances(patient)` so two checkouts at once cannot both pass. A late payment of an expired order is still credited (`paid_after_expiry`), even above the cap.
- **Code the doc must add (not only labels):**
  - a Get Payment Method client function in `utils/duitku-payment.js` (signature `merchantcode + amount + datetime`), returning `totalFee` per method code;
  - the patient "paid" screen (`public/scripts/checkup-prepay.js`), the staff toast (`CheckupPrepayNotifier.js`), `toPublicOrder` and `orderLabel` must show the credited amount (`credit_idr`) and label "Isi saldo" for top-up orders, never `amount_idr`;
  - the ledger must accept `isi_saldo` explicitly; without it the callback throws and the payment rolls back;
  - `isi_saldo` is reserved: the package editor refuses it as a package code.

## Goals / non-goals

- Goal: patient-chosen amount, fee shown and paid by the patient, credited saldo equals the typed amount.
- Non-goals: fee on package payments; QRIS (disabled until Duitku enables it; when on, its fee comes from the same Get Payment Method call); automatic Duitku disbursement; changing withdrawals.
- Anti-goals: saldo credited different from the typed amount; package payments behaving differently than today; a fee the patient did not see before paying.

## Risks to tell Boss

- Duitku approved "estimasi biaya kunjungan" products; a free top-up may be judged a different product. Ask Duitku before launch. (Needs verification.)
- Holding patient money not tied to a service may touch Bank Indonesia e-money rules at scale; the Rp5.000.000 cap limits exposure. (Needs verification, low confidence.)

## Approaches considered

- **A (chosen):** new order kind inside the prepay system. Reuses everything tested; touches the live ledger credit, covered by tests for both kinds.
- B: separate top-up system. Untouched packages, but duplicated callback/reconcile/notify/report code and two saldo sources for staff.
- Duitku dashboard "fee charged to customer": would apply to packages too (against the decision); existence not verified.

## Left to the builder

Exact UI layout of the amount field, error copy wording, test names, and whether the fee lookup is cached for a few minutes.
