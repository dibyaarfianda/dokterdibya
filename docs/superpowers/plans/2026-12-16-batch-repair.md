# Rapikan Batch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A counter splits a stock opname count by expiry date; the doctor applies that split so batches equal stock; approved increases fill an existing batch gap first.

**Architecture:** Extends Stok Opname (CLAUDE.md section 77). The split is stored per opname item; a new service applies it to `obat_batches` under the obat row lock and writes a log row. No code here writes `obat.stock` or `stock_movements`, except the changed increase path of `StockLedgerService.applyAdjustmentInTransaction`.

**Tech Stack:** Node/Express, mysql2 (MariaDB), jest with `tests/helpers/fakeConnection.js`; staff panel ES modules.

**Spec:** `docs/superpowers/specs/2026-12-16-batch-repair-design.md`

## Global Constraints

- Blind count: no staff response may hold system stock, a difference, cost, the bill snapshot or anything that tells whether a count matched. The only new staff-visible field is `needs_expiry_split` (boolean).
- Tidying never writes `obat.stock` and never inserts into `stock_movements`. No `obat_batches` row is deleted.
- Lock order: session row → item row → obat row (`lockObatRow`) → batch rows → request rows.
- Texts (exact): "Jumlah rincian harus sama dengan jumlah hitungan."; "Catat per tanggal kedaluwarsa"; "Rincian per kedaluwarsa"; "Tidak ada tanggal"; tab "Rapikan Batch"; buttons "Terapkan", "Abaikan".
- Role and permission names come from constants; routes for the doctor use `requireDoctorRole`; staff routes keep `requirePermission('stock_opname.count')`.
- Dates: never `toISOString()` for date-only values (CLAUDE.md section 14). Expiry is stored as the last day of the chosen month.
- Commits without any Co-Authored-By line.
- Run tests from `staff/backend`: `JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false --runInBand --forceExit <files>`.

## Review Focus

- A split whose rows add up to a different number than `counted_qty`, a row with quantity 0 or a negative or decimal quantity, more than 10 rows, two rows with the same expiry (merge them), an expiry month in the past (allowed: expired stock exists).
- "Terapkan" pressed twice, or by two tabs (second call: 409, nothing written).
- A sale between count and "Terapkan" larger than the split total (refuse, nothing written).
- A count with `not_found` or `counted_qty = 0` and a split (split must be empty; applying sets every batch to 0 only when stock is 0).
- An increase approved when the batch total is already below or equal to stock (unchanged behaviour: whole increase becomes a new batch).

---

### Task 1: Increases fill the batch gap first

**Files:** Modify `staff/backend/services/StockLedgerService.js`; Test `staff/backend/tests/unit/StockLedgerBatchGap.test.js`.

**Interfaces:** Produces `planAdjustmentAllocation({ quantityDelta, batches, batchId, unitCost, stockBefore })` returning also `gapFillQuantity`. For `delta > 0`: `gap = max(0, sum(batches.quantity_remaining) - stockBefore)`; `gapFillQuantity = min(delta, gap)`; `newBatchQuantity = delta - gapFillQuantity`. `stockBefore` missing → gap 0 (old behaviour).

- [ ] Tests: stock 0, batches 40, +40 → gapFill 40, newBatch 0; stock 30, batches 40, +25 → gapFill 10, newBatch 15; stock 40, batches 40, +5 → gapFill 0, newBatch 5; decrease unchanged; `applyAdjustmentInTransaction` with gapFill inserts one `stock_movements` row with `batch_id NULL`, quantity `+gapFill`, notes ending "mengisi selisih batch", no `INSERT INTO obat_batches` when newBatch is 0, and still `UPDATE obat SET stock = stock + ?` with the full delta.
- [ ] Run, see them fail. Implement. Run `StockLedger*`, `StockAdjustment*`, `StockOpname*`, `DrugAudit*` suites: all pass.
- [ ] Commit `feat(stock-ledger): an approved increase fills an existing batch gap before creating a batch`.

### Task 2: Split by expiry on a count (backend)

**Files:** Create `staff/backend/migrations/20261217_batch_repair.sql`; Modify `staff/backend/services/StockOpnameCountService.js`, `staff/backend/routes/stock-opname.js`, `staff/backend/routes/drug-audit.js` (doctor count PUT passes the same body); Test `staff/backend/tests/unit/StockOpnameExpirySplit.test.js`, extend `StockOpnameMigration.test.js`.

**Migration (idempotent, additive):**
```sql
CREATE TABLE IF NOT EXISTS stock_opname_item_batches (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  item_id INT UNSIGNED NOT NULL,
  quantity INT NOT NULL,
  expiry_date DATE NULL,
  batch_number VARCHAR(100) NULL,
  INDEX idx_soib_item (item_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE stock_opname_items
  ADD COLUMN IF NOT EXISTS batch_repair_status ENUM('applied','ignored') NULL,
  ADD COLUMN IF NOT EXISTS batch_repair_at DATETIME NULL,
  ADD COLUMN IF NOT EXISTS batch_repair_by VARCHAR(100) NULL;
CREATE TABLE IF NOT EXISTS batch_repair_log (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  obat_id INT NOT NULL,
  opname_item_id INT UNSIGNED NOT NULL,
  before_json LONGTEXT NOT NULL,
  after_json LONGTEXT NOT NULL,
  actor VARCHAR(100) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_brl_obat (obat_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

**Interfaces:**
- `normalizeExpirySplit(raw, countedQty)` → `[{ quantity, expiry_date|null, batch_number|null }]`. Input `expiry_split`: array of `{ quantity, expiry_month: 'YYYY-MM' | null, batch_number? }`. Absent or `[]` → `[]` (split removed). Rules: at most 10 rows (400 "Rincian maksimal 10 baris"); quantity integer 1..1000000; `expiry_month` matches `^\d{4}-(0[1-9]|1[0-2])$` with year 2000..2100, or null; rows with the same expiry are merged (batch_number of the first); sum must equal `countedQty` else 400 "Jumlah rincian harus sama dengan jumlah hitungan."; `not_found` with a non-empty split → same 400.
- `saveItemCount` replaces the item's rows in `stock_opname_item_batches` (DELETE then INSERT) in the same transaction, after the UPDATE.
- `getSessionForCounter` items gain `expiry_split: [{ quantity, expiry_month, batch_number }]` and `needs_expiry_split: boolean` (true when `obat.stock <> SUM(quantity_remaining)` over the obat's batches, or a batch with `quantity_remaining > 0` has `expiry_date IS NULL`). No other new key.

- [ ] Tests for every rule above, for "the staff view keys are exactly the allowed list plus these two", and for DELETE+INSERT order inside the transaction. Fail first, implement, pass.
- [ ] Commit `feat(stock-opname): a count can be split by expiry date`.

### Task 3: Doctor applies the split (backend)

**Files:** Create `staff/backend/services/BatchRepairService.js`; Modify `staff/backend/routes/drug-audit.js`, `staff/backend/config/menu-activity-sources.js` only if a source is needed (no); Test `staff/backend/tests/unit/BatchRepairService.test.js`, extend `DrugAuditRoutes.test.js`.

**Interfaces:**
- `planBatchRepair({ split, outflowSinceCount, existingBatches, unitCost, itemId, today })` (pure) → `{ keep: [{ batchId, quantity }], create: [{ quantity, expiry_date, batch_number, cost_price }], zero: [batchId] }`. Outflow is taken from the split earliest expiry first, null expiry last; outflow above the split total → throws 409 "Hitungan sudah tidak sesuai stok. Hitung ulang obat ini.". A split row whose expiry equals an existing batch's expiry reuses the oldest such batch; every other existing batch with `quantity_remaining <> 0` goes to `zero`.
- `listRepairCandidates()` → per obat, the newest sent count (session status `submitted` or `closed`) that has split rows and `batch_repair_status IS NULL`: `{ item_id, obat_id, code, name, unit, counted_qty, counted_at, session_id, stock, current_batches: [...], proposed: [...], blocked_reason|null }`.
- `applyRepair(itemId, actor)` and `ignoreRepair(itemId, actor)`. Apply rules (each failure is 409 with its text, nothing written):
  1. item not the newest sent count of the obat, or already applied/ignored → "Rincian ini sudah tidak berlaku. Muat ulang."
  2. its opname request is pending → "Putuskan dulu selisih hitungan ini."; rejected → "Selisih hitungan ini ditolak. Hitung ulang obat ini."
  3. a newer count of the obat in an open session → "Ada hitungan lebih baru untuk obat ini yang belum dikirim."
  4. any movement with `id > anchor_movement_id` and `quantity > 0` other than the item's own approved request (`reference_type 'stock_adjustment_request'`, `reference_id` = that request id) → "Ada barang masuk setelah hitungan. Hitung ulang obat ini."
  5. `stock != counted_qty - outflow` (outflow = minus the sum of negative movements after the anchor, own request excluded) → "Hitungan sudah tidak sesuai stok. Hitung ulang obat ini."
  Then: lock obat row, lock its batches FOR UPDATE, write per plan (`UPDATE obat_batches SET quantity_remaining = ?`, `INSERT INTO obat_batches (obat_id, purchase_date, expiry_date, batch_number, cost_price, quantity_purchased, quantity_remaining, notes, created_by)` with notes `Perapian batch, hitungan #<itemId>`), insert `batch_repair_log`, set `batch_repair_status='applied'`. Never `UPDATE obat`, never `INSERT INTO stock_movements`.
- Routes (doctor): `GET /api/drug-audit/batch-repair`, `POST /api/drug-audit/batch-repair/:itemId/apply`, `POST /api/drug-audit/batch-repair/:itemId/ignore`; deadlock → 409 "Sedang diproses, coba lagi".

- [ ] Tests: the pure planner (reuse by expiry, create, zero, outflow order, outflow too large), each refusal, the write set of a successful apply (asserting no `UPDATE obat ` and no `stock_movements` statement), second apply refused, ignore. Fail first, implement, pass. Run `AccessControlCatalogRegistry` too.
- [ ] Commit `feat(drug-audit): the doctor applies a count's expiry split to the batches`.

### Task 4: Screens

**Files:** Modify `staff/public/scripts/pages/stock-opname-page.js`, `staff/public/fragments/pages/content-stock-opname.html` (styles only), `staff/public/fragments/pages/content-drug-audit.html`, `staff/public/scripts/pages/drug-audit-opname.js`; Test extend `StockOpnamePageShell.test.js`, `DrugAuditPageShell.test.js`.

- Count card: link "Rincian per kedaluwarsa" opens rows (quantity, `<input type="month">`, checkbox "Tidak ada tanggal", optional batch number, remove), "+ Tambah baris"; hint "Catat per tanggal kedaluwarsa" when `needs_expiry_split`. Rows are sent with the count as `expiry_split`; the card is not saved while the rows are non-empty and their sum differs from the typed count (message above; uses the existing unsaved-state guard so "Kirim" is blocked). Drafts survive re-render like the note drafts. Works for the doctor count too.
- Audit Obat: tab "Rapikan Batch" (after "Kartu Stok"): cards per candidate with two small tables "Batch sekarang" / "Batch usulan", `blocked_reason` when present, buttons "Terapkan" (confirm dialog saying stock does not change) and "Abaikan". Usable at 375 px. All values escaped.
- New onclick functions exported to `window` where handlers are inline (CLAUDE.md section 11).

- [ ] Source tests for the texts, the escaping and the routes used; run them and the FrontendModularization budgets.
- [ ] Browser check with the mock harness at 375 and 1280 px: add two rows, mismatch blocks save, matching saves one PUT with `expiry_split`; the tab lists a candidate, "Terapkan" posts once.
- [ ] Commit `feat(stock-opname): expiry split on the count card and the Rapikan Batch tab`.

### Task 5: Isolated check, docs, release

- [ ] Extend `staff/backend/scripts/verify-stock-opname-isolated.js`: stock 0 / batch 40 / count 40 with a split → approve → apply → stock 40, batch total 40, every open batch has expiry; stock above batches; no batch at all; a sale between count and apply; a purchase between count and apply is refused; second apply refused; final ledger check still passes.
- [ ] CLAUDE.md section, staff version bump (next unused), migration before the code, deploy, live read-only check.
