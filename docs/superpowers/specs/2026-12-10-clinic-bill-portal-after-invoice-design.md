# Tagihan Klinik Privat di Portal: Muncul Setelah Cetak Invoice, Pilihan Tunai, Riwayat Transaksi

Date: 2026-12-10. Status: draft, builder check done, waiting for Boss approval.

## Intent

The cashier prints the invoice when the patient is at the cashier. That moment, not the earlier confirmation, is when the patient should see the bill in the portal and choose how to pay: online (Virtual Account or QRIS through Duitku, settled automatically) or cash at the cashier. The cashier must see the patient's choice, so a patient does not pay twice (cash at the desk and a VA paid later). The portal also gets a transaction history with each bill's invoice.

Boss's words (10 Dec 2026): staff only confirm the bill; printing the invoice triggers the bill in the portal; the patient picks Virtual Account, QRIS or Cash; a transaction history with invoices in the portal. "Transfer QRIS" (the clinic's own QRIS at the desk) was dropped. Approach A (record the cash choice) was chosen, with the instruction to use language that patients and cashiers understand easily.

## Goals

1. A confirmed bill (main or additional) is visible and payable in the portal only after its invoice is printed for the first time. The pop up + push notification is sent at that first invoice print, not at confirmation.
2. The patient's pay page offers: all enabled online methods (VA banks + QRIS, already live since ca9bb07e3) and "Bayar tunai di kasir".
3. Choosing cash records the choice and its time on the bill. The cashier sees it in plain words. If an online payment for that bill is still open, both the patient and the cashier are warned.
4. Riwayat Kunjungan becomes the transaction history: per bill its status, how it was paid, when, and a working "Lihat Invoice".

## Non-goals

- No clinic QRIS ("Transfer QRIS") option, no proof upload.
- No change to the closing formula. (Pre-existing: debit/transfer at the cashier are counted in `cash_expected_total`; out of scope.)
- Package prepay, top-up and premium orders stay in Saldo Saya; the history covers Klinik Privat bills only (they are the only ones with an invoice).
- The Android native app is not updated.

## Who gets it (Boss decisions 10 Dec 2026: "Semua pasien", then "semua pasien perbolehkan juga untuk VA dan QRIS")

Everything in this design is live for **every patient** at deploy, online methods included: the print-time notification, the visibility rule, VA + QRIS, "Bayar tunai di kasir", the cashier labels and the history.

- Opening VA/QRIS to everyone is an env change at deploy: remove `CLINIC_BILL_PAY_PATIENTS` from the production `.env` (backup first), keep `CLINIC_BILL_PAY_LIVE=true`, `pm2 reload ... --update-env`. The pilot-list code stays (it can be set again as a quick rollback to Test Pasien only).
- The gate code still exists, so the builder keeps a cash-only path: when online payment is not allowed for a bill (gate off, covered by saldo, below the minimum, pending changes, day closed, another bill's payment open), the pay page shows the reason text as today plus "Bayar tunai di kasir", and the main-bill notification uses a cash-only text (today `notifyBillConfirmed` sends nothing in that case): "Tagihan Klinik Privat Rp… sudah siap. Silakan bayar di kasir." The cash option is offered whenever an amount is due and the bill is not paid.
- Risk accepted by Boss: no real bill has been paid by VA/QRIS yet (the Test Pasien bill test never ran). The first real bill payments will be by real patients; Claude watches the first ones (order, callback, saldo, auto-lunas, closing line) and the rollback is setting `CLINIC_BILL_PAY_PATIENTS=P2026669` again.

## Anti-goals

- A bill must never disappear from the cashier's view or become unpayable at the cashier because of the portal rule.
- Cash choice must never block or mark anything paid. Only the cashier's mark-paid makes a bill lunas.
- No technical words in patient or cashier copy ("order", "gateway", "callback", "VA order"). Write like a receptionist.

## Approaches considered

- **A. Record the cash choice (chosen).** Column on both bill tables, cashier label, double-payment warnings. Cost: one migration and a staff version bump.
- **B. Cash as a hint only.** "Silakan bayar di kasir", nothing stored. Cheaper, but the cashier cannot see the choice and the double-payment risk stays. Rejected by Boss.
- (Dropped earlier) clinic QRIS with manual validation: Boss removed it.

## Design

### 1. "Shown in portal" marker

`printed_at` on `sunday_clinic_billings` is also set by the etiket print, so it cannot mean "invoice printed". New nullable column on both tables:

- `sunday_clinic_billings.portal_shown_at DATETIME NULL`
- `sunday_clinic_additional_billings.portal_shown_at DATETIME NULL`

Set once (only when NULL) inside the invoice print transaction (`postBillingByMrIdPrintInvoice`, additional print handler), only for a bill in `confirmed` status. The handler returns a `firstShown` flag; after commit, the existing notify functions run (`ClinicBillAutoPay.notifyBillConfirmed` / `notifyAdditionalBillConfirmed`, renamed or not, builder's call) when `firstShown` is true. Reprints never notify again.

Confirm and approve-changes no longer send the portal notification. Exception: approve-changes on a main bill whose `portal_shown_at` is already set sends it again (the amount changed after the patient saw it), with the same text.

Migration backfill (one time, my call after the builder check): set `portal_shown_at = COALESCE(confirmed_at, NOW())` (additional: its confirmed time or NOW()) for **every** row whose status is `confirmed`, `paid` or `cancelled` at migration time. Bills confirmed under the old rule may already have been notified or have an open/paid VA, so none may disappear. The print rule applies only to bills confirmed after the deploy.

After approve-changes on a shown bill (my call): the bill stays visible (no reprint needed), `patient_cash_chosen_at` is kept (the intent to pay cash does not change with the amount), and the notification is sent again with the new amount. An online payment opened before the change keeps its old amount (existing rule: one open payment per bill); if it is paid, the money lands as saldo and staff get the existing alert. No new handling.

### 2. Visibility rule (portal only)

A bill is shown to the patient (visit list, bill detail, pay page, checkout) when:
- `status = 'paid'` (history always shows paid bills, printed or not), or
- `status IN ('confirmed','cancelled')` and `portal_shown_at IS NOT NULL`.

Anything else behaves as today's draft: "Tagihan sedang disiapkan." Applied in `PatientVisitHistory` and in `CheckupPrepayService.findBillRow` / `findAdditionalBillRow` (checkout follows automatically). Staff views are untouched.

### 3. Cash choice

Columns on both bill tables:
- `patient_cash_chosen_at DATETIME NULL`

Patient routes (whitelisted in `security/patientRouteAccess.js`, patient id from the token only):
- `POST /api/patient/checkup-prepay/bill/:mrId/cash`
- `POST /api/patient/checkup-prepay/bill/:mrId/additional/:id/cash`

Allowed only when the bill is visible and `confirmed` with an amount due > 0. Sets `patient_cash_chosen_at = NOW()` (repeat calls keep the first time). Creating an online payment for that bill afterwards clears it (latest choice wins). Choosing cash does not cancel an open VA/QRIS at Duitku (not possible); it warns instead.

Bill views (`getBillForPatient`, `getAdditionalBillForPatient`, staff billing view) gain `cash_chosen_at`.

### 4. Copy (plain language)

Patient pay page, method list: the online methods as today, plus a card **"Bayar tunai di kasir"** (icon money).

After choosing cash:
> **Silakan bayar di kasir.**
> Sebutkan nama Anda ke kasir. Jumlah yang dibayar: **Rp…**

If an online payment for this bill is still open:
> Anda sudah membuat pembayaran **{VA BNI / QRIS}** untuk tagihan ini. Kalau membayar tunai, **jangan bayar {VA BNI / QRIS} itu**, supaya tidak terbayar dua kali.

Bill not yet shown: "Tagihan sedang disiapkan. Silakan tunggu di ruang tunggu." Notification text unchanged except it now arrives at print.

Cashier (Klinik Privat bill card, main and additional):
- `Pasien memilih bayar tunai (10.42)`
- `Pasien sudah membuat pembayaran VA BNI, belum dibayar. Tanyakan dulu sebelum menerima tunai.` (existing VA status block for main bills; add the same for additional bills)

### 5. Transaction history (Riwayat Kunjungan)

Per bill (main and each additional), shown when visible by rule 2:
- status in words: Lunas / Belum dibayar / Dibatalkan;
- how it was paid, in words: Tunai, Debit, Transfer, Saldo, Virtual Account {bank}, QRIS (from the bill's `payment_method`, or the Duitku order when the bill was paid by VA/QRIS through saldo — today only the VA case is labelled);
- paid date and time;
- **Lihat Invoice** for confirmed/paid bills.

Invoice: new patient routes `GET /api/patient/visits/:mrId/invoice` and `GET /api/patient/visits/:mrId/additional/:id/invoice` return `{ downloadUrl, filename }` (JSON + `window.open`, per CLAUDE.md §10; no-cache headers per §12). The PDF must reflect the bill's current status (an invoice printed before payment says unpaid), so the route generates the PDF from current data with the existing `pdfGenerator.generateInvoice` and returns a signed URL; it does not overwrite `invoice_url` or `printed_at`. The broken `dokumen-medis.html?type=invoice` link is replaced.

## Constraints

- Migration file only (`migrations/20261210_clinic_bill_portal_shown.sql`), no runtime ALTER (StaffPanelWave6StartupSchema). Run before the ff-merge.
- Staff version bump with snapshot staging; patient version bump everywhere under `public/`. Byte budgets: `index-adminlte.html` < 315000, `patient-menu-shell.js` < 176000.
- Lock order stays: bill row → `lockLiveBalances` → ledger.
- Patient copy never names internal states; dates/times in WIB.
- Before rolling code back past this change: older code ignores `portal_shown_at`, so bills simply become visible at confirmation again (safe).

## Left to the builder

- Exact UI placement on the cashier bill card and in Riwayat Kunjungan, following the existing components.
- Whether the invoice route caches the generated PDF (note: `r2Storage.uploadFile` adds a unique suffix to every key, so generating on each view leaves a new R2 file each time; caching per bill + status is recommended).
- Function names.

## Verification

- Unit tests for the visibility rule, first-print notification (once), approve-changes re-notify, cash choice set/clear, invoice route ownership (other patient → 404).
- Full unit suite base vs head.
- Live: Test Pasien bill — confirm (not visible), print invoice (notification + visible), choose cash (cashier label), then pay by QRIS on a second bill; history shows both with working invoices.
