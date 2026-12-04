# Bayar Tagihan Klinik Privat dengan VA dari Portal — Design

Date: 2026-12-05. Status: draft, waiting for Boss's approval.

## 1. Intent

When the cashier confirms a Private Clinic bill, the patient — **still at the clinic** — gets a notification in the portal and can pay the bill right away with a Duitku virtual account (VA) for exactly the amount due. Once Duitku confirms, the bill becomes paid on its own, exactly as if the cashier had pressed "Tandai lunas". Goal: a faster cashier, less cash handling, and a patient who can pay from her phone in the waiting room.

## 2. Decisions taken with Boss (2026-12-05)

1. **When:** the patient pays while still at the clinic.
2. **Amount:** the VA equals the amount still due on the bill. The **Duitku fee is borne by the clinic** (unlike "Isi saldo", where the patient pays it).
3. **Approach A, "saldo route":** a paid VA credits the patient's live saldo with exactly the amount due, then the system marks the bill paid through the cashier's existing mark-paid logic, with that saldo. Approaches B (a new bill order type marking the bill paid inside the callback) and C (reviving the Xendit `patient-billing.html` flow) were rejected: B touches the riskiest part of mark-paid (locks, stock on other connections, saldo plan) inside the callback; C has a paid path without saldo/audit/"lunas" and goes against the earlier "no Xendit" decision.

## 3. Proposals Boss accepted in the play-back (2026-12-05)

- The notification is sent **automatically when the bill is confirmed** (no extra button).
- A VA is created **only when the patient picks a bank** in the portal. Patients who pay cash never create a Duitku transaction.
- **Live saldo is used first**; the VA covers only the rest (same result as paying at the cashier).
- The VA is valid for **3 hours**.
- The cashier can still take cash/transfer while a VA is open. After the bill is paid, the patient no longer sees the VA.
- If the patient pays the VA anyway after the bill was paid in cash, **the money becomes her saldo** (usable later or withdrawable). Nothing is lost.
- The old Xendit flow (`patient-billing.html`, `/api/patient-billing`, staff "Bayar Online") stays untouched and unused.

## 4. Goals, non-goals, anti-goals

**Goals**
- Patient sees a pop-up/push "Tagihan Klinik Privat Rp… — Bayar sekarang" right after confirmation, opens a page with the bill items and the amount due, picks BNI/BRI/Mandiri, gets the VA number, pays, and sees "Lunas".
- The bill becomes `paid` with stock deduction, audit row, queue `lunas`, realtime `billing_paid` and closing — all through the existing cashier logic.
- The cashier screen shows that a VA is open/paid for the bill.

**Non-goals**
- Additional bills (`sunday_clinic_additional_billings`) — main bill only.
- RS (non-`klinik_private`) visits — they have no bills.
- QRIS (not active in production yet; when it is, the same flow can offer it).
- Partial payments, instalments, paying someone else's bill.
- Removing the Xendit code.

**Anti-goals (failure even if it "works")**
- A bill marked paid without stock deduction, audit or saldo usage rows.
- Money received through a VA that is neither on a paid bill nor in the patient's saldo.
- A patient charged twice for the same bill with no way back.
- Patient-facing text that names diagnoses or anything beyond the bill's own item names and amounts.

## 5. How it works

### 5.1 Notification at confirmation
After `POST /api/sunday-clinic/billing/:mrId/confirm` commits (status `confirmed`), if the visit's patient has a portal account and bill payment is available for her (gate §5.6), create a `patient_notifications` row with `createPatientNotification({ patient_id, type: 'clinic_bill', title: 'Tagihan Klinik Privat', message: 'Total Rp… . Bayar sekarang dari portal.', link: <bill pay page>, popup_on_open: true, send_push: true })`. A failure to notify must never fail the confirmation (log a warning). Re-confirming the same bill after a change sends one new notification with the new amount (builder: no more than one unread `clinic_bill` notification per bill is fine to enforce or not).

### 5.2 Patient bill page
A patient page (builder's call: a mode of `bayar-estimasi.html`/`checkup-prepay.js`, e.g. `?tagihan=<mr_id>`, reusing its method cards, VA screen and polling — this is the recommended shape) shows:
- the bill's items (name, qty, total) and the bill total,
- "Dipotong dari saldo Rp…" when live saldo (minus withdrawal holds) covers part of it,
- **"Sisa yang dibayar Rp…"** = total − usable saldo,
- method cards (enabled Duitku VA methods), a note "Bayar sebelum <time> WIB",
- after payment: "Tagihan lunas".

States the page must handle: bill already paid ("Tagihan ini sudah lunas"), bill cancelled or back in draft ("Tagihan sedang diperbarui. Silakan tanyakan ke kasir."), saldo covers everything ("Saldo Anda cukup. Silakan konfirmasi ke kasir." — no VA), amount due below Rp10.000 (Duitku minimum → "Silakan bayar di kasir"), gate closed (page/notification not offered).

Patient endpoints (all under `/api/patient/…`, `verifyPatientToken`, no-store, whitelisted in `security/patientRouteAccess.js`): one to read the bill (only the patient's own bill, only `confirmed`/`paid`), one to create/reuse the VA order. The server computes the amount due; the request never carries an amount.

### 5.3 The VA order
A `payment_orders` row of `order_type = 'checkup_prepay'` (so the existing callback, fulfiller and staff "Pembayaran di Muka" page see it) with:
- `product_code = 'tagihan_klinik'`, `amount_idr` = amount due (no fee added), `gateway_mode` = current mode, expiry 180 minutes,
- `item_snapshot = { kind: 'clinic_bill', billing_id, mr_id, credit_idr: amount_idr, bill_total_idr, saldo_used_idr }`.
- Reuse: a pending, unexpired order for the same bill, method and amount is returned instead of creating a new one. A different amount (bill changed, saldo changed) gets a new order; the old one may still be paid and then simply becomes saldo.
- Insert before calling Duitku and mark `failed` if Duitku refuses (same pattern as `createOrder`/`createTopupOrder`).
- Not counted in the Rp5.000.000 top-up cap.

### 5.4 Paid → saldo → auto "lunas"
1. Duitku callback → `applyPaidOrder` → existing `checkup_prepay` fulfiller → `creditFromPaidOrder` credits `credit_idr` to live saldo in the same transaction (new snapshot kind handled like a top-up; ledger category per builder, label "Bayar tagihan" or the visit category — see §8).
2. **After commit**, a post-paid hook (like `onPrepayPaid`) runs **auto-lunas** for `snapshot.mr_id`: the cashier mark-paid logic with a **system actor** (`paid_by` e.g. "Sistem (VA BNI)"), the saldo plan computed under the same locks, `expected_prepay_idr` = that plan, payment method recorded in the audit text as `saldo (VA <bank>)`.
3. Auto-lunas succeeds only when the bill is still `confirmed`, has no `pending_changes`, the usable saldo covers the **whole** total, and stock/mapping checks pass. Otherwise it does nothing to the bill: the money stays as saldo and staff get a notification/toast "Pembayaran VA diterima untuk <pasien>, tagihan belum bisa ditandai lunas otomatis: <reason>. Tandai lunas di kasir." (the cashier's normal mark-paid will then use that saldo).
4. Auto-lunas must be idempotent and safe against Duitku's repeated callbacks and the patient page's polling (the mark-paid `GET_LOCK` + `status = 'paid'` check already refuse a second run).
5. The mark-paid core must therefore be callable without an HTTP request (extract a service function from `postBillingByMrIdMarkPaid` taking `{ mrId, actor, paymentMethod, expectedPrepayIdr }` and returning a result/reason; the HTTP handler becomes a thin wrapper). Behaviour of the cashier path must not change.

### 5.5 Cashier / staff view
- The bill in the Private Clinic billing panel shows a line when a VA order exists for it: "VA BNI dibuat 10:12, menunggu pembayaran" / "Dibayar via VA 10:20 (lunas otomatis)".
- The cashier can still mark paid with cash/transfer while a VA is pending (no edit guard like Xendit's). If the patient later pays that VA, it becomes saldo (§3).
- Paid VA orders appear in "Pembayaran di Muka → Pesanan" with label "Bayar tagihan <mr_id>".
- Closing needs no change: the bill shows as paid from saldo (Tahap 2 rules); the Duitku receipt is on the prepay page.

### 5.6 Gate
- Production: available only when prepay is live (`CHECKUP_PREPAY_LIVE=true`, Duitku production) **and** a new env switch `CLINIC_BILL_PAY_LIVE=true` (separate, so Boss can roll it out after one real test). Sandbox: review accounts only (same rule as packages).
- While closed: no notification is sent, the patient endpoints refuse (403), the cashier view shows nothing new.

## 6. Constraints
- Lock order everywhere stays: bill row → `lockLiveBalances(patient)` → ledger rows (CLAUDE.md §44). The callback transaction only credits the ledger; it never locks the bill.
- Only `gateway_mode = 'live'` saldo pays a real bill; a sandbox order never auto-pays a production bill (sandbox saldo is never spent — existing rule).
- Patient routes: no-cache headers, whitelist entry, patient may only see/pay her own bill (`sunday_clinic_billings.patient_id` = token patient).
- Timezone: show the expiry in WIB.
- Patient copy never says "dompet" or "e-money"; staff/patient copy says "Klinik Privat".
- Staff asset and patient asset version bumps per CLAUDE.md.
- Commits without Co-Authored-By.

## 7. Risks
- **Mark-paid extraction** is the riskiest change: it must keep the cashier path byte-for-byte in behaviour. The existing mark-paid tests must pass unchanged, plus new tests for the system actor.
- **Auto-lunas after commit can fail** (stock, pending changes, bill edited). Accepted: money is safe as saldo, staff are told.
- **Clinic bears the fee** on every VA bill payment (Rp3.000–4.000 today); a patient who double-pays and withdraws costs the clinic two fees plus the transfer. Accepted by Boss.
- **Duitku product fit** (paying a clinic bill) — the merchant was approved for prepaying visits; paying the visit bill is the same service. [Medium confidence] This needs verification with Duitku only if they object.

## 8. Calls made after the builder check (Claude's calls, for Boss to check)

1. **Retry of a failed auto-lunas.** Auto-lunas runs once after the callback commit, plus one retry after ~5 s when the failure is a lock timeout (`GET_LOCK` busy). Any other failure (stock, pending changes, saldo short, held by a withdrawal request) is not retried: staff get the notification from §5.4.3 and the cashier's normal "Tandai lunas" uses the saldo. The patient page shows "Pembayaran diterima. Kasir sedang menyelesaikan tagihan Anda." while the bill is still `confirmed` and a VA order for it is paid. No sweeper job, no side effects on GET endpoints.
2. **Pilot allowlist for the first real test.** Besides `CLINIC_BILL_PAY_LIVE=true`, an optional env `CLINIC_BILL_PAY_PATIENTS` (comma-separated patient ids) limits the feature to those patients when set. First rollout: set it to the test patient (P2026669), create a small real bill for a test visit, Boss pays it with real money, then clear the list to open it to everyone. Sandbox keeps the rule that sandbox saldo never pays a bill: a sandbox VA payment credits "saldo uji" and auto-lunas is skipped (logged), so sandbox only tests the order, VA and callback.
3. **Bill changes after confirmation.**
   - The patient endpoint refuses to create a VA while `pending_changes` is true ("Tagihan sedang diperbarui. Silakan tanyakan ke kasir.").
   - Approve-changes (re-confirm without the confirm endpoint) also sends the notification with the new amount.
   - If the paid VA no longer covers the bill (total went up), auto-lunas refuses, the money stays saldo, staff are told, and the patient page shows "Pembayaran Rp… sudah masuk ke saldo Anda. Sisa tagihan Rp… dapat dibayar di kasir." (or she may create a new VA for the rest). If the total went down, the bill is paid from saldo and the rest stays in her saldo.
4. **Pending-order cap.** Bill VA orders share the existing limit of 5 pending orders per patient.

## 9. Code facts the builder must respect (from the builder check)

- VA expiry: pass 180 minutes for this order; do not use the shared `VA_EXPIRY_MINUTES` (24 h) in `PremiumPaymentService.js`.
- Mark-paid uses `req` in several places (`req.user.name`, `req.user.new_id || req.user.id` for `finalized_by`, `writeBillingAudit(db, req, …)`, `activityLogger.logFromRequest`, `getActorFromRequest`). The extraction replaces `req` with an actor object everywhere, and the audit tables must accept a system actor.
- `creditFromPaidOrder` throws for a product without a consultation category; the new kind needs its own predicate and branch (like `isTopupOrder`), or the callback fails and Duitku retries forever.
- `onPrepayPaid` fires for every `checkup_prepay` order; auto-lunas must branch on `snapshot.kind === 'clinic_bill'` (and skip sandbox orders).
- The staff reason text for a failed auto-lunas must cover a pending withdrawal hold.

## 10. Left to the builder
- Exact page shape (recommended: a `?tagihan=` mode of the prepay page) and endpoint names.
- Ledger category for the credited saldo (`tagihan` with label "Bayar tagihan", or the visit's booking category) — must be ≤ 20 chars and never added to `CONSULTATION_CATEGORIES`.
- Staff notification channel for a failed auto-lunas (existing staff toast/realtime pattern used for prepay paid).
- How the cashier panel fetches the VA status (extend the billing GET or a small endpoint).
