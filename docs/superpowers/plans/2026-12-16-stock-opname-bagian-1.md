# Stok Opname (Bagian 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staf menghitung obat tanpa melihat angka sistem (cek acak mingguan, hitung penuh, cek dokter); setiap selisih menjadi pengajuan yang diputuskan dokter di Audit Obat; dokter punya baseline dan kartu stok.

**Architecture:** Dua tabel baru (`stock_opname_sessions`, `stock_opname_items`). Tiga layanan backend: pemilihan obat (murni), sesi (buat/buka/terlewat/daftar), hitung (simpan item, kirim, hitung ulang, baseline). Pengajuan tetap lewat `StockAdjustmentRequestService` dan stok tetap hanya ditulis `StockLedgerService`. Rute staf `/api/stock-opname/*`, rute dokter `/api/drug-audit/opname/*`. Frontend: halaman staf baru yang disisipkan modul shell, dan dua tab baru di halaman Audit Obat.

**Tech Stack:** Node.js/Express, mysql2 (MariaDB), node-cron, jest + supertest, AdminLTE/Bootstrap 4, ES modules di `staff/public/scripts`.

**Spec:** `docs/superpowers/specs/2026-12-16-stock-opname-poli-box-design.md` bagian 4 (disebut "spec"), dengan induk `docs/superpowers/specs/2026-11-06-audit-obat-anti-kebocoran-design.md` bagian 4.3, 5.2, 5.3, 6.1, 6.3, 7, 8, 9, 10 (disebut "induk"). Executor membaca keduanya. Bagian 5 spec (Kotak Poli Melinda) **bukan** bagian rencana ini.

## Global Constraints

- Teks UI dan pesan error Bahasa Indonesia, persis seperti tertulis di task. Sebut "Private Clinic", bukan "Sunday Clinic".
- Tidak ada `CREATE TABLE`/`ALTER TABLE` di JavaScript runtime; DDL hanya di `staff/backend/migrations/`.
- `obat.stock` dan `stock_movements` hanya ditulis `StockLedgerService`. Kode opname tidak pernah menulis keduanya.
- Urutan kunci di transaksi yang membaca stok untuk hitungan: baris `obat` lewat `StockLedgerService.lockObatRow` lebih dulu.
- Respons rute `/api/stock-opname/*` tidak pernah berisi `system_qty_at_count`, `anchor_movement_id`, `pending_bill_qty`, `pending_bill_count`, `draft_sale_qty`, `stock`, atau selisih.
- Role dari `constants/roles.js` (`ROLE_IDS.DOKTER`); tidak ada ID/nama role tertulis langsung.
- Jangan menambah satu byte pun ke `staff/public/index-adminlte.html` selain penggantian nomor versi.
- Frontend: token lewat `getAuthToken()`; tanpa unit `vh`; tanggal-waktu lewat `window.DibyaDateTime`; tanggal lewat komponen lokal, bukan `toISOString()`; nama obat selalu di-escape; fungsi untuk `onclick` diekspor ke `window`.
- Waktu server dan MySQL adalah WIB. Cron memakai `{ timezone: 'Asia/Jakarta' }`.
- Commit tanpa baris `Co-Authored-By` (CLAUDE.md). Commit dan push ke `claude/stok-rinofer-inventory-tracking-3bd815` di akhir tiap task.
- Jest lokal, dari `staff/backend`: `cmd //c "mklink /J node_modules D:\DAF-PROJECT\DOKTERDIBYA\staff\backend\node_modules"` sekali, lalu `JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false --runInBand --forceExit <file>` (disebut `JEST <file>`). Di akhir pekerjaan: `cmd //c "rmdir node_modules"` (jangan `rm -r`).
- Tes unit memakai `tests/helpers/fakeConnection.js` (`createFakeConnection`, `createFakePool`) dengan pola `jest.mock('../../db', …)` seperti `tests/unit/StockAdjustmentRequests.test.js`.

## Review Focus

1. **Penjualan terjadi di antara hitung dan persetujuan.** Selisih harus tetap `counted_qty − system_qty_at_count` (delta), bukan angka absolut. Tes: Task 4 `submit creates a delta request from the count-time stock`.
2. **Obat yang sama dihitung dua kali sebelum dokter memutuskan.** Pengajuan opname `pending` lama harus tergantikan, pengajuan manual tidak. Tes: Task 4 `submit supersedes older pending opname requests only`.
3. **Obat dinonaktifkan atau dihapus setelah sesi dibuka.** Item tetap bisa diisi bila barisnya ada; bila baris `obat` hilang, simpan menjawab 404 "Obat tidak ditemukan" dan item lain tetap bisa dikirim setelah item itu ditandai tidak ditemukan. Tes: Task 4 `saving a count for a deleted obat returns 404`.
4. **Isian hitungan aneh** (`'2.5'`, `'-1'`, `''`, `null`, `'abc'`, `1000001`) ditolak 400 tanpa UPDATE. Tes: Task 4 `rejects malformed counted_qty`.
5. **Dua proses PM2 menjalankan cron bersamaan.** Hanya satu sesi `spot` per `week_key`, dan pembukaan sesi memilih item satu kali. Tes: Task 3 `weekly creation is idempotent` dan `opening a scheduled session twice selects items once`.

---

### Task 1: Migrasi, izin, dan dua alasan penyesuaian baru

**Files:**
- Create: `staff/backend/migrations/20261216_stock_opname.sql`
- Modify: `staff/backend/services/StockLedgerService.js` (`ADJUSTMENT_REASON_CATEGORIES`)
- Modify: `staff/backend/services/StockAdjustmentRequestService.js` (`normalizeAdjustmentInput`)
- Modify: `staff/backend/config/accessControlCatalog.js` (izin `stock_opname.count`)
- Modify: `staff/public/fragments/pages/kelola-obat-page.html` (opsi `#adj-category`), `staff/public/scripts/kelola-obat-adjustment.js`, `staff/public/scripts/pages/drug-audit-page.js` (`CATEGORY_LABELS`)
- Test: `staff/backend/tests/unit/StockAdjustmentRequests.test.js`, `staff/backend/tests/unit/StockOpnameMigration.test.js`

**Interfaces:**
- Produces: tabel `stock_opname_sessions` (kolom induk 5.2 + `counted_by_is_doctor TINYINT NOT NULL DEFAULT 0`, `updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`), `stock_opname_items` (kolom induk 5.3 + `pending_bill_qty`, `pending_bill_count`, `draft_sale_qty`, semuanya `INT NOT NULL DEFAULT 0`). Nama kolom persis seperti di induk. Indeks: sessions `(status, opens_at)`, `UNIQUE (week_key)`; items `UNIQUE (session_id, obat_id)`, `(obat_id, counted_at)`.
- Produces: `ADJUSTMENT_REASON_CATEGORIES` = daftar lama + `'dipakai_poli_melinda'`, `'dipinjam_melinda'` (di akhir, urutan ini).
- Produces: izin `stock_opname.count`, label "Hitung stok opname", grup "Obat dan Inventori", bisa didelegasikan (tidak `protected`).

- [ ] **Step 1: Tulis tes yang gagal.** Di `StockAdjustmentRequests.test.js`: `accepts dipakai_poli_melinda for a decrease`; `rejects dipakai_poli_melinda for an increase` (400, pesan "Alasan ini hanya untuk pengurangan stok"); `accepts dipinjam_melinda in both directions`; `still rejects opname for manual requests`. Di `StockOpnameMigration.test.js`: baca file SQL, pastikan memuat `CREATE TABLE IF NOT EXISTS stock_opname_sessions`, `stock_opname_items`, ketiga kolom tambahan, `counted_by_is_doctor`, dan `MODIFY` ENUM yang diakhiri `'lainnya','dipakai_poli_melinda','dipinjam_melinda'`.
- [ ] **Step 2:** `JEST tests/unit/StockAdjustmentRequests.test.js tests/unit/StockOpnameMigration.test.js` → gagal pada tes baru.
- [ ] **Step 3: Implementasi.** Migrasi sesuai Interfaces. Aturan arah di `normalizeAdjustmentInput`. Opsi form: "Dipakai di Poli Melinda" (`dipakai_poli_melinda`), "Diambil / dipinjam rawat inap Melinda" (`dipinjam_melinda`); saat `dipakai_poli_melinda` dipilih dengan arah Tambah, form menampilkan peringatan yang sama sebelum mengirim. Label yang sama di `CATEGORY_LABELS`.
- [ ] **Step 4:** `JEST` kedua file + `tests/unit/AccessControlCatalogRegistry.test.js tests/unit/StaffPanelWave6StartupSchema.test.js tests/unit/KelolaObatAdjustmentRequest.test.js` → daftar gagal sama dengan sebelum task (catat daftar dasar sebelum Step 3).
- [ ] **Step 5:** Commit `feat(stock-opname): tables, count permission and two Melinda adjustment reasons`.

### Task 2: Pemilihan obat cek acak (fungsi murni)

**Files:**
- Create: `staff/backend/constants/stockOpname.js`
- Create: `staff/backend/services/StockOpnameSelection.js`
- Test: `staff/backend/tests/unit/StockOpnameSelection.test.js`

**Interfaces:**
- Produces (`constants/stockOpname.js`): `SPOT_ITEM_COUNT = 12`, `SPOT_RISK_COUNT = 4`, `DOCTOR_CHECK_DEFAULT = 5`, `RISK_DIFF_DAYS = 90`, `RISK_TOP_OUT_COUNT = 10`, `RISK_TOP_OUT_DAYS = 30`, `STAFF_COUNT_WINDOW_DAYS = 14`, `PENDING_BILL_DAYS = 14`, `MAX_COUNTED_QTY = 1000000`.
- Produces (`StockOpnameSelection.js`):
  - `weekKeyFor(date: Date): string` → ISO minggu WIB, contoh `'2026-W51'`.
  - `randomOpensAt(mondayDate: Date, randomInt): Date` → hari acak Senin–Sabtu pukul 06:00.
  - `deadlineFor(opensAt: Date): Date` → hari berikutnya 23:59:59.
  - `pickSpotItems({ activeIds: number[], riskIds: number[], randomInt }): Array<{ obatId, reason: 'risk'|'random' }>` → paling banyak 12, tanpa duplikat; hingga 4 dari `riskIds` yang juga aktif, sisanya acak dari `activeIds`; bila obat aktif < 12, semua obat aktif.
  - `pickRandom(ids: number[], count: number, randomInt): number[]`.
  - `randomInt` berbentuk `crypto.randomInt(max)`; disuntikkan agar tes deterministik.

- [ ] **Step 1: Tes gagal:** `picks 4 risk and 8 random without duplicates`; `fills from random when fewer than 4 risk ids`; `ignores risk ids that are not active`; `returns every active id when fewer than 12`; `weekKeyFor handles the year boundary` (`2026-12-28` → `2026-W53`, `2027-01-04` → `2027-W01`); `randomOpensAt never returns Sunday`; `deadlineFor is the end of the next day`.
- [ ] **Step 2:** `JEST tests/unit/StockOpnameSelection.test.js` → gagal.
- [ ] **Step 3:** Implementasi sesuai Interfaces.
- [ ] **Step 4:** `JEST` → lulus.
- [ ] **Step 5:** Commit `feat(stock-opname): spot check selection rules`.

### Task 3: Layanan sesi

**Files:**
- Create: `staff/backend/services/StockOpnameSessionService.js`
- Test: `staff/backend/tests/unit/StockOpnameSessions.test.js`

**Interfaces:**
- Consumes: Task 2 seluruhnya; `StockLedgerService.stockLedgerError`.
- Produces (semua `async`, `actor = { id: string, name: string, isDoctor: boolean }`):
  - `ensureWeeklySpotSession(now: Date): { created: boolean, id?: number }` — `INSERT IGNORE` dengan `week_key`, `status 'scheduled'`, `kind 'spot'`.
  - `openDueSessions(now): { opened: number }` — tiap sesi `scheduled` dengan `opens_at <= now`: dalam transaksi, `UPDATE … SET status='open' WHERE id=? AND status='scheduled'`; hanya bila `affectedRows === 1` item dipilih dan disisipkan.
  - `markMissedSessions(now): { missed: number }` — hanya `kind='spot'`, `status='open'`, `deadline_at < now`.
  - `loadRiskIds(): number[]` — obat dengan selisih opname ≠ 0 dalam 90 hari + 10 obat dengan `SUM(-quantity)` mutasi `sale` terbesar 30 hari.
  - `createSpotNow(actor)` — sesi `spot` tanpa `week_key`, langsung `open`, batas akhir hari berikutnya. Menolak 409 "Cek acak minggu ini sudah ada" bila sesi `spot` ber-`week_key` minggu ini sudah ada dan bukan `missed`.
  - `createFullSession({ deadlineAt }, actor)` — semua obat `is_active = 1`, `selection_reason 'full'`. 409 "Masih ada hitung penuh yang belum selesai" bila ada sesi `full` berstatus `open`.
  - `createDoctorSession({ obatIds?: number[], count?: number }, actor)` — `doctor_only = 1`; tanpa `obatIds`, acak `count` (default 5, 1–50) obat aktif.
  - `createRecountSession({ obatId, byDoctor: boolean }, actor, connection)` — satu item `recount`; `kind 'doctor'` + `doctor_only 1` bila `byDoctor`, selain itu `spot` tanpa `week_key`.
  - `cancelSession(id, actor)` — hanya `scheduled`/`open` tanpa item terisi → `cancelled`; selain itu 409 "Sesi sudah mulai dihitung".
  - `listOpenForStaff(): Array<{ id, kind, deadline_at, item_count, counted_count }>` — `status='open' AND doctor_only=0`.
  - `listForDoctor({ limit, offset }): { rows, total }` — semua sesi, termasuk `scheduled` dengan `opens_at`-nya; tiap baris membawa `item_count`, `diff_count`, `diff_value`.
  - `getCurrentWeekSpotStatus(now): 'none'|'scheduled'|'open'|'submitted'|'closed'|'missed'`.

- [ ] **Step 1: Tes gagal:** `weekly creation is idempotent`; `opening a scheduled session twice selects items once`; `only spot sessions become missed`; `full session refuses a second open full session`; `doctor session is doctor_only and defaults to 5 items`; `createSpotNow refuses when this week already has one`; `cancel refuses a session with a counted item`; `staff list hides scheduled and doctor_only sessions`.
- [ ] **Step 2:** `JEST tests/unit/StockOpnameSessions.test.js` → gagal.
- [ ] **Step 3:** Implementasi sesuai Interfaces.
- [ ] **Step 4:** `JEST` → lulus.
- [ ] **Step 5:** Commit `feat(stock-opname): session lifecycle`.

### Task 4: Hitung, kirim, pengajuan, hitung ulang

**Files:**
- Create: `staff/backend/services/StockOpnameCountService.js`
- Modify: `staff/backend/services/StockAdjustmentRequestService.js`
- Test: `staff/backend/tests/unit/StockOpnameCount.test.js`, `staff/backend/tests/unit/StockAdjustmentRequests.test.js`

**Interfaces:**
- Consumes: `StockLedgerService.lockObatRow(connection, obatId)`; Task 3 `createRecountSession`; konstanta Task 2.
- Produces (`StockOpnameCountService.js`):
  - `getSessionForCounter(sessionId, { doctor: boolean }): { id, kind, status, deadline_at, items: Array<{ id, obat_id, code, name, unit, counted_qty, not_found, note }> }` — `doctor: false` menjawab 404 "Sesi tidak ditemukan" untuk sesi `doctor_only` atau berstatus selain `open`.
  - `saveItemCount(sessionId, itemId, { counted_qty, not_found, note }, actor, { doctor })` → `{ id, counted_qty, not_found }`. Dalam satu transaksi: kunci baris sesi (`status` harus `open`, selain itu 409 "Sesi sudah dikirim"), `lockObatRow`, baca `MAX(stock_movements.id)` obat itu, hitung snapshot tagihan (di bawah), `UPDATE` item. `not_found: true` berarti `counted_qty = 0`. `counted_qty` harus bilangan bulat 0…`MAX_COUNTED_QTY`; selain itu 400 "Jumlah hitungan harus bilangan bulat 0 atau lebih".
  - `loadPendingSnapshot(connection, obatId): { pendingBillQty, pendingBillCount, draftSaleQty }` — tagihan utama dan tambahan Private Clinic `status = 'confirmed'` dengan `confirmed_at >= NOW() - INTERVAL 14 DAY`, item `item_type = 'obat'`, memakai ekspresi `obat_id` yang sama dengan `services/sunday-clinic/billing.js` (pindahkan kedua ekspresi `COALESCE(...)` itu ke konstanta bersama di `services/sunday-clinic/billing-obat-sql.js` dan pakai di kedua tempat, tanpa mengubah SQL-nya); `obat_sales.status = 'draft'`.
  - `submitSession(sessionId, actor, { doctor })` → `{ status: 'submitted'|'closed', requestIds: number[] }`. Menolak 400 "Masih ada N obat yang belum dihitung" bila ada item kosong. Dalam satu transaksi: kunci sesi; untuk tiap obat di sesi, tolak pengajuan `pending` ber-`source='opname'` milik obat itu (`decided_by_id 'system'`, `decided_by_name 'Sistem'`, `decision_note 'Digantikan hitungan sesi #<id>'`); untuk tiap item dengan selisih ≠ 0, sisipkan pengajuan `source='opname'`, `reason_category='opname'`, `opname_item_id`, `quantity_delta = counted_qty − system_qty_at_count`, `stock_at_request = system_qty_at_count`, `reason_note = 'Opname sesi #<id>'` + catatan item bila ada; isi `counted_by_*`, `counted_by_is_doctor`, `submitted_at`; status `closed` bila tidak ada pengajuan, selain itu `submitted`. Setelah commit: tutup juga sesi lain yang pengajuannya baru saja tergantikan (lihat `closeSessionIfDecided`).
  - `closeSessionIfDecided(connection, sessionId)` — `closed` + `closed_at` bila tidak ada lagi pengajuan `pending` dari sesi itu.
  - `requestRecount(requestId, { byDoctor }, actor)` → `{ sessionId }` — hanya pengajuan `pending` ber-`source='opname'`; menolaknya dengan `decision_note 'Hitung ulang diminta'`, memanggil `createRecountSession`, lalu `closeSessionIfDecided` sesi asal.
- Produces (perubahan `StockAdjustmentRequestService`): `approveAdjustmentRequest` dan `rejectAdjustmentRequest` memanggil `closeSessionIfDecided` untuk sesi asal bila `opname_item_id` terisi, dalam transaksi yang sama. `listAdjustmentRequests` menambah per baris: `source`, `pending_bill_qty`, `pending_bill_count`, `draft_sale_qty`, `counted_qty`, `opname_session_id` (LEFT JOIN `stock_opname_items`), `other_pending_count` (pengajuan `pending` lain untuk obat itu), dan `maybe_unbilled` (`true` bila `quantity_delta < 0` dan `-quantity_delta <= pending_bill_qty + draft_sale_qty`).

- [ ] **Step 1: Tes gagal** (`StockOpnameCount.test.js`): `save stores count-time stock and movement anchor`; `save snapshots confirmed bills from the last 14 days and draft sales`; `paid, draft, cancelled and old confirmed bills are not counted`; `rejects malformed counted_qty`; `saving a count for a deleted obat returns 404`; `save is refused after submit`; `counter view never contains system numbers` (periksa kunci objek respons); `staff view of a doctor_only session is 404`; `submit refuses when an item is uncounted`; `submit creates a delta request from the count-time stock`; `submit with no difference closes the session`; `submit supersedes older pending opname requests only`; `recount rejects the original and opens a one-item session`. Di `StockAdjustmentRequests.test.js`: `approving the last pending opname request closes its session`; `list marks maybe_unbilled and other_pending_count`.
- [ ] **Step 2:** `JEST` kedua file → gagal.
- [ ] **Step 3:** Implementasi sesuai Interfaces.
- [ ] **Step 4:** `JEST` kedua file + `tests/unit/StockLedgerLockOrder.test.js` + tes penagihan yang menyentuh ekspresi `obat_id` (`JEST tests/unit --testPathPattern "Billing|ObatSale"`) → daftar gagal sama dengan dasar.
- [ ] **Step 5:** Commit `feat(stock-opname): blind count, submit to approval queue, recount`.

### Task 5: Baseline, rekonsiliasi, kartu stok

**Files:**
- Create: `staff/backend/services/StockOpnameBaselineService.js`
- Modify: `staff/backend/services/DrugAuditReconciliationService.js`
- Test: `staff/backend/tests/unit/StockOpnameBaseline.test.js`, `staff/backend/tests/unit/DrugAuditReconciliation.test.js`

**Interfaces:**
- Produces:
  - `setBaseline(sessionId, actor)` → `{ sessionId, baselineDiffValue }` — hanya `kind='full'` berstatus `closed` (selain itu 409 "Hanya hitung penuh yang sudah selesai yang bisa dijadikan baseline"); menghapus `is_baseline` sesi lain; `baseline_diff_value` = Σ |selisih| × `effectiveUnitCost` item sesi itu.
  - `getBaselineAnchors(connection): { session: { id, closed_at } | null, anchors: Map<obatId, { qty, anchorMovementId }> }` — `qty` = `counted_qty` item baseline bila pengajuannya disetujui atau selisihnya 0, selain itu `system_qty_at_count` (pengajuan ditolak berarti stok sistem tidak berubah).
  - `getStockCard(obatId, { limit, offset })` → `{ obat, verified: boolean, rows: Array<{ id, created_at, movement_type, quantity, balance, reference_type, reference_id, created_by, batch_number }>, counts: Array<{ counted_at, counted_qty, system_qty_at_count, session_id, kind }>, total }` — saldo dihitung maju dari jangkar baseline bila ada (`verified: true`), selain itu mundur dari `obat.stock` (`verified: false`). Urutan terbaru dulu.
  - `getDoctorMismatches()` → daftar tanda "Hasil staf tidak sesuai" sesuai induk 6.3, dengan "hitungan staf" = sesi `counted_by_is_doctor = 0`.
  - `getReconciliation` kini mengisi `baseline` (`{ session_id, closed_at }` atau `null`) dan `expected_stock` per obat: jangkar + `SUM(stock_movements.quantity)` dengan `id > anchorMovementId`; obat tanpa item baseline yang dibuat setelah baseline memakai jangkar 0 dan `anchorMovementId 0`; obat tanpa item baseline yang sudah ada sebelum baseline → `expected_stock: null`. Semua dibaca dalam snapshot yang sama.

- [ ] **Step 1: Tes gagal:** `only a closed full session can be the baseline`; `setting a baseline clears the previous one`; `expected stock is the baseline count plus later movements`; `a direct stock edit shows as movement_mismatch`; `an obat created after the baseline anchors at zero`; `no baseline keeps expected_stock null` (tes lama tetap lulus); `stock card balance runs forward from the baseline`; `stock card without baseline is unverified and runs backward`; `doctor count below staff count plus movements is flagged`.
- [ ] **Step 2:** `JEST` kedua file → gagal.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** `JEST` → lulus.
- [ ] **Step 5:** Commit `feat(drug-audit): baseline, expected stock and stock card`.

### Task 6: Rute, cron, registri, titik merah

**Files:**
- Create: `staff/backend/routes/stock-opname.js`, `staff/backend/services/StockOpnameScheduler.js`
- Modify: `staff/backend/routes/drug-audit.js`, `staff/backend/server.js`, `staff/backend/config/accessControlRegistry.js`, `staff/backend/security/accessRouteInventory.js`, `staff/backend/config/menu-activity-sources.js`
- Test: `staff/backend/tests/unit/StockOpnameRoutes.test.js`, `staff/backend/tests/unit/DrugAuditRoutes.test.js`, `staff/backend/tests/unit/StockOpnameScheduler.test.js`

**Interfaces:**
- Produces, staf (`verifyToken` + `requirePermission('stock_opname.count')`, semua respons `{ success, data | message }`, header no-store):
  - `GET /api/stock-opname/sessions` → `listOpenForStaff`
  - `GET /api/stock-opname/sessions/:id` → `getSessionForCounter(id, { doctor: false })`
  - `PUT /api/stock-opname/sessions/:id/items/:itemId` → `saveItemCount`
  - `POST /api/stock-opname/sessions/:id/submit` → `submitSession`
- Produces, dokter (di `routes/drug-audit.js`, `verifyToken` + `requireDoctorRole`):
  - `GET /opname/sessions`, `GET /opname/sessions/:id` (dengan angka sistem, selisih, snapshot tagihan, nilai Rupiah), `GET /opname/summary` (`{ weekSpotStatus, baseline, doctorMismatches }`)
  - `POST /opname/sessions/spot`, `/opname/sessions/full` (`{ deadline_at }`), `/opname/sessions/doctor` (`{ obat_ids?, count? }`), `/opname/sessions/:id/cancel`, `/opname/sessions/:id/baseline`
  - `GET /opname/sessions/:id/count`, `PUT /opname/sessions/:id/items/:itemId`, `POST /opname/sessions/:id/submit` (dokter menghitung sesi apa pun; `doctor: true`)
  - `POST /adjustment-requests/:id/recount` (`{ by_doctor: boolean }`)
  - `GET /stock-card/:obatId`
- Produces (`StockOpnameScheduler.js`): `initScheduler()`, `runWeekly(now)`, `runTick(now)`; cron `'5 0 * * 1'` → `ensureWeeklySpotSession`; `'*/15 * * * *'` → `openDueSessions` lalu `markMissedSessions`. Pola dan penjaga `running` seperti `services/PremiumPaymentScheduler.js`. Dipanggil dari `server.js` di samping scheduler lain.
- Registri: `'nav-stock-opname': 'stock_opname.count'`; modul `'stock-opname': CRUD('stock_opname.count', 'stock_opname.count', 'stock_opname.count', 'stock_opname.count', { finalize: 'stock_opname.count' })`; rute dokter baru terdaftar di inventaris dengan `drug_audit.view` (GET) dan `drug_audit.approve` (lainnya).
- Menu: `'nav-stock-opname': [{ table: 'stock_opname_sessions', where: "doctor_only = 0 AND status <> 'scheduled'", columns: ['updated_at'] }]`; `'nav-drug-audit'` tambah `{ table: 'stock_opname_sessions', columns: ['submitted_at'] }`.

- [ ] **Step 1: Tes gagal** (supertest, layanan di-mock): staf tanpa izin → 403; staf dengan izin → 200; rute staf untuk sesi `doctor_only` → 404; rute dokter: non-dokter 403, dokter 200; superadmin non-dokter 403; `recount` meneruskan `by_doctor`; scheduler: `runTick` memanggil buka lalu terlewat, dan tidak berjalan ganda saat masih berjalan.
- [ ] **Step 2:** `JEST` ketiga file → gagal.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** `JEST` ketiga file + `tests/unit/AccessControlCatalogRegistry.test.js tests/unit/StaffMenuBadges.test.js` → tes baru lulus; daftar gagal registri sama dengan dasar atau lebih pendek.
- [ ] **Step 5:** Commit `feat(stock-opname): routes, weekly cron and menu dots`.

### Task 7: Halaman staf Stok Opname

**Files:**
- Create: `staff/public/scripts/shell/stock-opname-nav.js`, `staff/public/fragments/pages/content-stock-opname.html`, `staff/public/scripts/pages/stock-opname-page.js`
- Modify: `staff/public/scripts/shell/bootstrap.js`, `staff/public/scripts/shell/page-descriptors.js`, `staff/public/scripts/shell/feature-loader.js`, `staff/public/scripts/shell/compact-sidebar.js` (daftar grup yang memuat `management-nav-kelola-obat`)
- Test: `staff/backend/tests/unit/StockOpnamePageShell.test.js` (pola `DrugAuditPageShell.test.js`)

**Interfaces:**
- Consumes: rute staf Task 6.
- Produces:
  - `initStockOpnameNav()` (dipanggil dari `bootstrap.js` seperti `initStaffAnnouncementsCard`): bila `window.hasAccountPermission('stock_opname.count')`, menyisipkan `<li class="nav-item" id="nav-stock-opname">` tepat setelah `#management-nav-kelola-obat` (ikon dan struktur sama dengan tetangganya, teks "Stok Opname") dan `<div id="content-stock-opname" class="d-none" data-page-fragment="/staff/public/fragments/pages/content-stock-opname.html">` sebagai saudara `#content-drug-audit`. Idempoten.
  - `window.showStockOpnamePage()` di modul yang sama: mengikuti urutan `showDrugAuditPage` di `main.js` (`ensureRegisteredPage('stock-opname')`, `ensureStaffFeature('stockOpname')`, sembunyikan halaman lain, tampilkan kontainer, judul "Stok Opname", lalu `window.initStockOpnamePage()`). Bila fungsi `main.js` yang dibutuhkan belum ada di `window`, ekspor fungsi itu dari `main.js` (tanpa mengubah perilakunya).
  - Deskriptor `['stock-opname', 'content-stock-opname', 'nav-stock-opname', 'Stok Opname']`; fitur `stockOpname` memuat `pages/stock-opname-page.js?v=<versi>`.
  - `window.initStockOpnamePage`, `window.openStockOpnameSession(id)`, `window.saveStockOpnameItem(itemId)`, `window.markStockOpnameNotFound(itemId)`, `window.submitStockOpnameSession()`.
- Layar: daftar tugas ("Cek acak mingguan", "Hitung penuh", "Hitung ulang" + batas waktu + "x dari y terisi"); kosong → "Tidak ada hitungan yang perlu dikerjakan." Layar hitung: satu kartu per obat (nama, kode, satuan), input angka `inputmode="numeric"` tinggi minimal 44px, tombol "Tidak ditemukan", catatan; tiap kartu tersimpan saat input ditinggalkan dan menampilkan "Tersimpan"; kartu terisi pindah ke bawah; kolom cari nama. Petunjuk di atas: "Isi langsung setelah menghitung tiap obat. Jangan menunda input sampai semua selesai." Tombol "Kirim hitungan" aktif setelah semua terisi; konfirmasi "Kirim hitungan? Setelah dikirim tidak bisa diubah." CSS di-scope ke `#content-stock-opname`.

- [ ] **Step 1: Tes gagal:** fragment tidak memuat kata `stok sistem`/`selisih` dan tidak memakai `vh`; modul halaman mengekspor kelima fungsi ke `window`, memakai `getAuthToken`, tidak memanggil `/api/drug-audit`; `index-adminlte.html` tidak memuat `nav-stock-opname`; deskriptor dan fitur terdaftar.
- [ ] **Step 2:** `JEST tests/unit/StockOpnamePageShell.test.js` → gagal.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** `JEST` → lulus. Uji tampilan di browser bawaan pada lebar 375 px dengan harness lokal (server Python + stub import-map, fixture satu sesi 3 obat): isi, tidak ditemukan, kirim; tidak ada error konsol.
- [ ] **Step 5:** Commit `feat(stock-opname): staff counting page`.

### Task 8: Tab Opname dan Kartu Stok di Audit Obat

**Files:**
- Modify: `staff/public/fragments/pages/content-drug-audit.html`, `staff/public/scripts/pages/drug-audit-page.js`
- Create: `staff/public/scripts/pages/drug-audit-opname.js` (diimpor oleh `drug-audit-page.js`; menjaga file halaman tetap kecil)
- Test: `staff/backend/tests/unit/DrugAuditPageShell.test.js`

**Interfaces:**
- Consumes: rute dokter Task 6; bidang daftar pengajuan Task 4.
- Produces (`window.*`): `loadDrugAuditOpname`, `createDrugAuditSpot`, `openDrugAuditFullDialog`, `openDrugAuditDoctorDialog`, `cancelDrugAuditSession(id)`, `openDrugAuditSession(id)`, `setDrugAuditBaseline(id)`, `countDrugAuditSession(id)`, `recountDrugAuditRequest(id)`, `loadDrugAuditStockCard`.
- Tab **Opname**: baris ringkasan (status cek acak minggu ini; "Cek acak minggu ini belum dibuat" bila `none`; baseline: tanggal atau "Belum ada baseline"); tombol "Buat cek acak sekarang", "Mulai hitung penuh" (minta batas waktu), "Mulai cek dokter" (5 acak atau pilih obat); daftar sesi (jenis, status, penghitung, jumlah selisih, nilai Rupiah selisih); rincian sesi per obat (hitungan, stok sistem saat hitung, selisih, nilai, peringatan tagihan, tanda "Hasil staf tidak sesuai"); "Jadikan baseline" hanya pada sesi `full` yang `closed`, dengan konfirmasi yang menyebut nilai temuan awal; "Hitung sekarang" membuka layar hitung dokter untuk sesi apa pun yang `open`.
- Tab **Kartu Stok**: pilih obat (cari nama), tabel mutasi dengan saldo berjalan, label "Tidak terverifikasi (belum ada baseline)" bila `verified === false`, paginasi 50.
- Tab **Persetujuan**: untuk `source === 'opname'` tampil "Opname sesi #N · dihitung X"; tombol "Hitung ulang" (pilih "Staf" atau "Saya hitung sendiri"); bila `pending_bill_count > 0`: "Ada N tagihan belum lunas berisi obat ini (Q pcs). Selisih bisa berasal dari sana."; bila `maybe_unbilled`: lencana kuning "Kemungkinan belum ditagih lunas"; bila `other_pending_count > 0`: "Ada pengajuan lain untuk obat ini".
- Tab **Rekonsiliasi**: kolom "Stok seharusnya" terisi bila ada baseline; spanduk "Belum ada baseline" hanya tampil bila `baseline === null`.

- [ ] **Step 1: Tes gagal:** fragment punya tab `drug-audit-tab-opname` dan `drug-audit-tab-stock-card`; semua fungsi di Interfaces diekspor ke `window`; modul memakai `escapeHtml` untuk nama obat (tidak ada `${r.name}` mentah di template); tidak ada `vh`; tidak ada `toLocaleString` dengan opsi waktu.
- [ ] **Step 2:** `JEST tests/unit/DrugAuditPageShell.test.js` → gagal.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** `JEST` + `tests/unit/displayDateTimeContract.test.js` → lulus. Uji tampilan dengan harness lokal pada 375 px dan 1280 px: keempat tab, dialog, rincian sesi dengan fixture berselisih.
- [ ] **Step 5:** Commit `feat(drug-audit): opname and stock card tabs`.

### Task 9: Uji di database terisolasi, versi, dan rilis

**Files:**
- Create: `staff/backend/scripts/verify-stock-opname-isolated.js` (pola `scripts/verify-stock-ledger-isolated.js`; database `stock_opname_qa_<timestamp>`, tabel `LIKE dibyaklinik.*`: `obat`, `obat_batches`, `stock_movements`, `sunday_clinic_billings`, `sunday_clinic_billing_items`, `sunday_clinic_additional_billings`, `sunday_clinic_additional_billing_items`, `obat_sales`, `obat_sale_items`; migrasi 20261106 dan 20261216 dijalankan di dalamnya; di-`DROP` di akhir, juga saat gagal)
- Modify: `staff/public/index-adminlte.html`, `staff/public/sw.js` (semua rujukan versi `v574` → versi berikutnya yang belum terpakai di `/var/www/dokterdibya-staff-releases` dan `origin/main`)
- Modify: `CLAUDE.md` (bagian baru: Stok Opname)

- [ ] **Step 1:** Skrip memeriksa, dengan data sintetis: (a) hitung penuh 3 obat → kirim → 2 pengajuan dengan delta benar; (b) penjualan FIFO setelah hitung lalu setujui → stok dan batch = hasil delta, bukan angka hitungan; (c) hitung ulang obat yang sama sebelum diputuskan → pengajuan lama `rejected` oleh Sistem; (d) semua diputuskan → sesi `closed`; jadikan baseline; `UPDATE obat SET stock = stock - 1` langsung → rekonsiliasi `movement_mismatch` untuk obat itu saja; (e) tagihan `confirmed` hari ini berisi obat itu → `pending_bill_qty` terisi, tagihan 20 hari lalu tidak; (f) kartu stok maju dari baseline sama dengan `obat.stock` sebelum langkah (d) terakhir.
- [ ] **Step 2:** Jalankan di VPS (butuh izin pengguna): salin worktree ke `/tmp/stock-opname-<id>`, symlink `node_modules`, `node scripts/verify-stock-opname-isolated.js` → setiap pemeriksaan mencetak `OK`, keluar 0, tidak ada database `stock_opname_qa_*` tersisa.
- [ ] **Step 3:** Suite unit penuh pada commit dasar (`origin/main` saat itu) dan head, bandingkan daftar tes gagal → identik, atau head lebih pendek.
- [ ] **Step 4:** Naikkan versi staf; commit `chore(staff): vNNN for stock opname`; push.
- [ ] **Step 5: Rilis** (urutan wajib): backup `mysqldump` `obat`, `obat_batches`, `stock_movements`, `stock_adjustment_requests` ke `/root/backups/pre-stock-opname-<waktu>.sql` → stage rilis staf `vNNN` → jalankan migrasi `20261216_stock_opname.sql` → merge ke `main` dan ff-merge di VPS → `pm2 reload ecosystem.config.js --only dibyaklinik-backend` → verifier pasca-rilis.
- [ ] **Step 6: Periksa di produksi tanpa mengubah stok:** `/api/health` 200; log memuat baris jadwal scheduler opname; sebagai dokter (JWT singkat dibuat di VPS) `GET /api/drug-audit/opname/summary` 200; sebagai akun uji tanpa izin `GET /api/stock-opname/sessions` 403; buat cek dokter 1 obat lalu batalkan (`cancelled`), dan pastikan tidak ada baris baru di `stock_adjustment_requests` maupun `stock_movements`.
- [ ] **Step 7:** Tambah bagian CLAUDE.md (aturan: hitung buta, delta bukan angka absolut, pengajuan opname tergantikan, baseline, batas 14 hari, izin `stock_opname.count`, versi); commit dan push; catat status di memori.
