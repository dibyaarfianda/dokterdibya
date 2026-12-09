# Tagihan Klinik Privat di Portal: Muncul Setelah Cetak Invoice, Pilihan Tunai, Riwayat Transaksi

Date: 2026-12-10. Status: approved by Boss 10 Dec 2026 ("Setuju, lanjut").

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
- The gate code still exists, so the builder keeps a cash-only path: when online payment is not allowed for a bill (gate off, covered by saldo, below the minimum, pending changes, day closed, another bill's payment open), the pay page shows the reason text as today plus "Bayar tunai di kasir", and the main-bill notification is still sent (today `notifyBillConfirmed` sends nothing in that case), with the same title-only pop up. The cash option is offered whenever an amount is due and the bill is not paid.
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

### 4. Patient flow: pop up → bill modal → Bayar → payment choice (Boss decision 10 Dec 2026)

1. **Pop up** (sent at the first invoice print): only "Tagihan Klinik Privat dr. Dibya". Tapping it opens the **bill modal** (not a page jump).
2. **Bill modal** = the invoice in the portal: visit date, invoice number/MR, every item (name, qty, price, line total), total, "Dipotong dari saldo", **"Yang perlu dibayar"**, status. Same numbers as the printed invoice (same source: bill items + saldo preview). Buttons: **Bayar** (only when an amount is due and the bill is not paid) and **Lihat Invoice (PDF)**.
3. **Tap Bayar** → the modal shows **"Pilih cara bayar"** with three choices: **Virtual Account**, **QRIS**, **Tunai**.
   - **Virtual Account** → bank list (enabled VA banks), then the existing pay page (`/bayar-estimasi.html?tagihan=…`, with the chosen method) shows the VA number and steps, as today.
   - **QRIS** → the existing pay page shows the QR code (60 min), as today.
   - **Tunai** → records the cash choice and the modal shows the cash message (below). No page jump.
   - When online payment is not allowed for this bill, VA and QRIS are shown disabled with the reason in one line; Tunai is always available.
4. The same bill modal opens from Riwayat Kunjungan (tap a bill) and from the notification list, so the patient has one way to see a bill.

Builder's call: the modal is a module under `public/scripts/` loaded by the portal pages that show notification pop ups and by Riwayat Kunjungan (mind the `patient-menu-shell.js` byte budget: load the module, do not inline it). The step where VA/QRIS hands off to the pay page may instead create the order inside the modal if that is simpler; the patient must not have to choose the method twice.

### 4a. Copy (plain language, agreed 10 Dec 2026)

Portal:
- Pop up (Boss decision 10 Dec 2026): only the title **"Tagihan Klinik Privat dr. Dibya"** (additional bill: "Tagihan Tambahan Klinik Privat dr. Dibya"), no amount or other sentence. Tap opens the bill modal with the details. The push notification uses the same title; its body may stay empty or repeat the title (builder checks what the push service requires). Online allowed or not makes no difference to the pop up.
- Choice labels: "Virtual Account (transfer bank)", "QRIS (scan dari aplikasi bank atau e-wallet)", "Bayar tunai di kasir".
- After Tunai: **"Silakan bayar di kasir."** "Sebutkan nama Anda ke kasir. Jumlah yang dibayar: Rp155.000." Button "Bayar online saja" returns to the choice.
- Online payment still open: "Anda sudah membuat pembayaran VA BNI untuk tagihan ini. Kalau membayar tunai, jangan bayar VA BNI itu, supaya tidak terbayar dua kali."
- Not yet printed: "Tagihan sedang disiapkan. Silakan tunggu dipanggil kasir."
- Paid: "Tagihan sudah lunas. Terima kasih."
- Statuses: Lunas / Belum dibayar / Dibatalkan. Methods: Tunai, Saldo, Virtual Account {bank}, QRIS, Dibayar di kasir (old bills), plus Kartu debit / Transfer bank for additional bills paid that way; split shown as "Saldo Rp50.000 + Tunai Rp155.000".

Staff panel (Klinik Privat bill card, main and additional):
- Confirmed, not printed: "Belum terlihat di HP pasien. Cetak invoice untuk mengirim tagihan ke pasien."
- After the first print: "Invoice dicetak. Tagihan sudah dikirim ke HP pasien."
- "Pasien memilih bayar tunai (10.42)"
- "Pasien sedang membayar online (VA BNI), belum masuk. Tanyakan dulu sebelum menerima tunai."
- "Lunas otomatis, dibayar online (QRIS) 10.47"
- Existing toast "Pembayaran online diterima…" unchanged.

### 5. Transaction history (Riwayat Kunjungan)

Per bill (main and each additional), shown when visible by rule 2:
- status in words: Lunas / Belum dibayar / Dibatalkan;
- how it was paid, in words: Tunai, Saldo, Virtual Account {bank}, QRIS, or "Dibayar di kasir" for old bills (main bill: new `payment_method` column, see section 6; additional bill: its `payment_method`, where Debit/Transfer can still appear; online: the paid Duitku order);
- paid date and time;
- **Lihat Invoice** for confirmed/paid bills.

Invoice: new patient routes `GET /api/patient/visits/:mrId/invoice` and `GET /api/patient/visits/:mrId/additional/:id/invoice` return `{ downloadUrl, filename }` (JSON + `window.open`, per CLAUDE.md §10; no-cache headers per §12). The PDF must reflect the bill's current status (an invoice printed before payment says unpaid), so the route generates the PDF from current data with the existing `pdfGenerator.generateInvoice` and returns a signed URL; it does not overwrite `invoice_url` or `printed_at`. The broken `dokumen-medis.html?type=invoice` link is replaced.

### 6. Cashier is passive; QRIS download and QRIS on the invoice (Boss decisions 10 Dec 2026)

Boss: "Debit tidak perlu dulu. Untuk kasir, pasif saja, sesuai pilihan pasien. Kasir mengingatkan pasien untuk membuka portal dan memilih pembayaran, bila QRIS otomatis kode QRIS muncul di portal pasien (serta bisa diunduh langsung kode QRIS bentuk jpg ke hp pasien dan dibuka di aplikasi bank masing-masing) dan di staff juga tetap dimunculkan di invoice print untuk jaga-jaga bila pasien ingin foto QRIS."

- **No payment-method choice for the cashier on the main bill.** The cashier does not pick Tunai/Debit/Transfer. The main bill's "Tandai Lunas" stays one button; it is used only when the patient pays cash at the desk. Online payments (VA/QRIS) mark the bill lunas by themselves.
- **Main bill records how it was paid** (new column `sunday_clinic_billings.payment_method VARCHAR(20) NULL`, same migration): the cashier's Tandai Lunas writes `'cash'`; the system auto-lunas after a VA/QRIS payment writes `'online'` (the bank/QRIS name comes from the paid order). Bills paid before the deploy keep NULL and the history shows "Dibayar di kasir" for them (unless a VA/QRIS order paid them, labelled as today). Saldo used is shown as its own part ("Saldo Rp50.000 + Tunai Rp155.000").
- **Debit is not offered** in the patient choice. The additional-bill cashier modal (cash/debit/transfer/saldo) is unchanged in this work.
- **Staff bill card, patient has not chosen yet:** "Pasien belum memilih cara bayar. Minta pasien membuka portal dan memilih cara bayar." Shown on confirmed bills whose invoice is printed, with no cash choice and no open online payment.
- **QRIS in the portal:** after the patient picks QRIS, the QR code shows (as today) with a button **"Unduh QRIS"**. It saves a JPG made in the browser from the QR string: white background, the QR, "Rp155.000", "Berlaku sampai 11.47", "Klinik Privat dr. Dibya". Copy under it: "Unduh, lalu buka aplikasi bank atau e-wallet Anda dan pilih QRIS dari galeri." (Not every bank app reads a QR from the gallery; the copy stays general.)
- **Virtual Account in the portal (Boss decision 10 Dec 2026):** after the patient picks a bank, the VA number must always show, large, with a **"Salin nomor"** button (copies the number; on failure the toast "Salin manual nomor di layar"), the amount (with a "Salin" for the amount too), "Berlaku sampai …", and the payment steps for that bank (`instructionsFor`, incl. Realtime Online for interbank). This already exists on `/bayar-estimasi.html` (`checkup-prepay.js` ~708, ~957); this work must keep it on the bill flow and cover it with a test that a bill VA order renders number, copy button and steps. If the VA number is missing from the gateway answer, show "Nomor VA belum tersedia. Muat ulang halaman." instead of a dash.
- **QRIS in the staff panel:** while the bill has an open QRIS payment, the staff bill card shows that QR code (with amount and expiry), so the patient can scan or photograph it from the cashier screen. **Printing the invoice while a QRIS payment is open adds the QR to the invoice PDF** (amount, "Berlaku sampai …", "Scan dengan aplikasi bank atau e-wallet"). The first print happens before the patient chooses, so the QR appears on a reprint after the patient picked QRIS. An expired or paid QRIS is never printed. The patient's invoice from the portal ("Lihat Invoice") does not include the QR (the portal already shows it).

### 7. In-app tutorial for patients and staff (Boss request 10 Dec 2026)

Boss: "selain tulis panduan, buat tutorial langsung dengan mengarahkan pasien/staff step by step tombol mana saja". Besides the written guides (`docs/operations/pembayaran-tagihan-klinik-privat/`), the app itself walks the user through the real buttons.

**Form (my call):** a small guided tour ("coach marks"): the page dims, one real button is highlighted with a ring, and a short bubble next to it says what to tap, with "Lanjut" / "Lewati" and a step counter ("2 dari 5"). Built as one small module of our own (no external library, no CDN), one copy for the portal (`public/scripts/guided-tour.js`) and one for the staff panel (`staff/public/scripts/shell/guided-tour.js`), driven by a list of steps `{ selector, text }`. A step whose button is not on screen is skipped, so the tour never points at nothing.

**When it shows:**
- Automatically the **first time** the user reaches that screen, once per account (seen state stored server-side when a store exists, otherwise `localStorage` per browser; builder's call, failure to store = show again next time, never an error).
- Always replayable from a small **"Lihat panduan"** link on the same screen.

**Patient tour (bill modal → payment):**
1. Bill modal: "Ini rincian tagihan Anda, sama dengan invoice dari kasir." (highlights the item list)
2. "Yang perlu dibayar: jumlah setelah dipotong saldo." (highlights the amount)
3. "Ketuk Bayar untuk memilih cara bayar." (highlights **Bayar**)
4. Payment choice: "Pilih satu: Virtual Account, QRIS, atau tunai di kasir." (highlights the three choices)
5. On the VA screen: "Ketuk Salin nomor, lalu bayar dari m-banking. Dari bank lain pilih Realtime Online, bukan BI-FAST." (highlights **Salin nomor** and the steps)
6. On the QRIS screen: "Scan kode ini, atau ketuk Unduh QRIS lalu pilih QRIS dari galeri di aplikasi bank Anda." (highlights the QR and **Unduh QRIS**)
7. Riwayat Kunjungan (first visit): "Di sini Anda melihat status, cara bayar, dan invoice setiap kunjungan." (highlights a bill and **Lihat Invoice**)

**Staff tour (Klinik Privat bill card):**
1. "Konfirmasi tagihan setelah dicek." (highlights **Konfirmasi**)
2. "Cetak invoice: cetakan pertama mengirim tagihan ke HP pasien." (highlights **Cetak Invoice**)
3. "Minta pasien membuka portal dan memilih cara bayar." (highlights the status line "Pasien belum memilih cara bayar")
4. "Di sini terlihat pilihan pasien: tunai, atau sedang membayar online." (highlights the status line)
5. "Kalau pasien memilih QRIS, QR tampil di sini. Cetak ulang invoice bila pasien ingin memfoto QR." (highlights the QR area)
6. "Tandai Lunas hanya untuk pembayaran tunai. VA dan QRIS lunas otomatis." (highlights **Tandai Lunas**)

Copy follows section 4a (plain words, no technical terms). Mind the byte budgets: the tour modules are separate files loaded on demand, never inlined into `index-adminlte.html` or `patient-menu-shell.js`.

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
- Tour: each step highlights an element that exists on that screen (test the selectors against the rendered markup); "Lihat panduan" replays it; a missing element is skipped.
- Live: Test Pasien bill — confirm (not visible), print invoice (notification + visible), choose cash (cashier label), then pay by QRIS on a second bill; history shows both with working invoices.
