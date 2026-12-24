# Batch Cost Correction and Rupiah Input Rule Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff type purchase prices as whole rupiah with automatic thousand dots and no comma, and a wrong batch price can be corrected through a request the doctor approves, fixing every stored copy in one transaction.

**Architecture:** One small UMD script formats and guards the price field in the browser; one backend util enforces the same rule and the "odd price" check on the server. A new service computes the impact of a price change once (used for preview and for applying), stores requests in a new table, and applies an approved request inside one transaction with an audit of every row's before/after.

**Tech Stack:** Node 22, Express, mysql2 (MariaDB 10.11), jest 30, vanilla JS + Bootstrap 4/jQuery modals (AdminLTE).

**Spec:** `docs/superpowers/specs/2026-12-24-batch-cost-correction-design.md`

## Global Constraints

- Follow the repo `CLAUDE.md`: read a file before using its functions; `getAuthToken()` / `getIdToken()` for tokens; **no `Co-Authored-By`** in commits; commit after each task.
- Work in a git worktree on a branch; nothing reaches production before Task 8. **No production data changes** in any task except the migration in Task 8.
- Price rule: whole rupiah, integer `1..99999999`. Exact copy: comma warning `Tanpa koma. Tulis rupiah bulat, contoh 5648 menjadi Rp5.648.`; server rejection `Harga harus rupiah bulat tanpa koma.`
- Odd-price rule: more than 5x or less than 1/5 of a comparator. Comparators: latest other batch of the same obat with `cost_price > 0` (order `purchase_date DESC, id DESC`) and `obat.default_cost_price` when `> 0`.
- Money arithmetic in integer sen (`Math.round(x * 100)`); old prices may be fractional (5.65), new prices never are.
- Lock order in every transaction: `obat` row (`StockLedgerService.lockObatRow`) first, then the batch row `FOR UPDATE`.
- Unit tests live in `staff/backend/tests/unit/`, run with `cd staff/backend && npx jest --runInBand --coverage=false tests/unit/<File>.test.js`. Before Task 8 run the whole unit suite (`npm run test:ci`) and compare failures with the base commit.
- A staff release replaces every `vNNN` in `staff/public/index-adminlte.html`, not only `STAFF_CACHE_VERSION`.

## Review Focus

1. Paste of `5.647,90` or `Rp 5.648,00` into the price field: rejected whole, field unchanged, warning shown (Task 1).
2. A sale of the batch lands between the doctor opening the request and pressing approve: 409 `IMPACT_CHANGED`, request stays pending, nothing changed (Task 4).
3. A batch whose movements carry a different cost than the batch (older repair): those rows stay untouched and are listed as a warning, not silently rewritten (Task 3).
4. A purchase sent with `cost_price: "5648"` (string) or `5647.9` by an old cached page: 400 with the exact message, no batch created (Task 2).
5. Correcting a batch of an obat with no other batch and `default_cost_price` equal to the wrong price: no comparator blocks it, and the base price follows (Tasks 2, 3).

## File Structure

| File | Responsibility |
|---|---|
| `staff/public/scripts/rupiah-input.js` (new) | UMD: pure format/parse functions + `attach()` for a text field. `window.RupiahInput` in the browser, `module.exports` under jest. |
| `staff/backend/utils/rupiah-price.js` (new) | `parseWholeRupiah`, `oddPriceComparator`. |
| `staff/backend/migrations/20261224_batch_cost_corrections.sql` (new) | Table `batch_cost_corrections`. |
| `staff/backend/services/BatchCostCorrectionService.js` (new) | Impact, preview, create, list, approve, reject, cancel. |
| `staff/backend/routes/inventory.js` | Purchase validation; staff-side correction endpoints. |
| `staff/backend/routes/drug-audit.js` | Doctor-side list/approve/reject. |
| `staff/public/index-adminlte.html` | Purchase price field, script tag, correction modal. |
| `staff/public/scripts/legacy/patient-tools.js` | Purchase submit, batch table button, correction modal logic (classic script). |
| `staff/public/scripts/pages/drug-audit-cost-corrections.js` (new) + `drug-audit-page.js` | Doctor's request list and decisions. |
| `staff/backend/scripts/verify-batch-cost-correction-isolated.js` (new) | End-to-end check on a throwaway database. |

---

### Task 1: Rupiah input module

**Files:**
- Create: `staff/public/scripts/rupiah-input.js`
- Test: `staff/backend/tests/unit/RupiahInput.test.js`

**Interfaces:**
- Produces (all on `RupiahInput`):
  - `MAX_DIGITS = 8`, `COMMA_WARNING` (exact copy above)
  - `formatDigits(digits: string): string` — `'5648'` → `'5.648'`, `''` → `''`
  - `applyTyped(raw: string): { display: string, value: number|null, commaTyped: boolean }` — keeps digits only, drops leading zeros, cuts to 8 digits; `commaTyped` true when `raw` contains `,`
  - `applyPaste(text: string): { ok: boolean, display?: string, value?: number }` — strips `Rp`, spaces, dots; anything else left (comma, letters, minus) → `{ ok: false }`
  - `readback(value: number|null, quantity: number, unit: string): string` — `'Rp5.648 per tablet x 600 = Rp3.388.800'`; `''` when value is null; without quantity `'Rp5.648 per tablet'`; empty unit → `satuan`
  - `attach(input: HTMLInputElement, opts: { warningEl: HTMLElement, onChange(value: number|null): void }): { getValue(): number|null, setValue(n: number|null): void }` — wires `input`, `keydown` (comma), `paste`; keeps the caret after the same count of digits as before reformatting; shows/hides `warningEl` with `COMMA_WARNING`.

- [ ] **Step 1: Write the failing tests**

```js
const R = require('../../../public/scripts/rupiah-input.js');
test('dots appear per thousand', () => {
  expect(R.formatDigits('5648')).toBe('5.648');
  expect(R.formatDigits('1250000')).toBe('1.250.000');
  expect(R.formatDigits('')).toBe('');
});
test('typing keeps digits only and never keeps a comma', () => {
  expect(R.applyTyped('5,7')).toEqual({ display: '57', value: 57, commaTyped: true });
  expect(R.applyTyped('5.648')).toEqual({ display: '5.648', value: 5648, commaTyped: false });
  expect(R.applyTyped('0056')).toEqual({ display: '56', value: 56, commaTyped: false });
  expect(R.applyTyped('123456789').display).toBe('12.345.678');
  expect(R.applyTyped('abc')).toEqual({ display: '', value: null, commaTyped: false });
});
test('paste with a comma or other characters is rejected whole', () => {
  expect(R.applyPaste('Rp 5.648')).toEqual({ ok: true, display: '5.648', value: 5648 });
  expect(R.applyPaste('5.647,90')).toEqual({ ok: false });
  expect(R.applyPaste('Rp 5.648,00')).toEqual({ ok: false });
  expect(R.applyPaste('-5648')).toEqual({ ok: false });
  expect(R.applyPaste('')).toEqual({ ok: false });
});
test('readback states unit price and total', () => {
  expect(R.readback(5648, 600, 'tablet')).toBe('Rp5.648 per tablet x 600 = Rp3.388.800');
  expect(R.readback(6, 600, 'tablet')).toBe('Rp6 per tablet x 600 = Rp3.600');
  expect(R.readback(5648, 0, '')).toBe('Rp5.648 per satuan');
  expect(R.readback(null, 600, 'tablet')).toBe('');
});
test('comma warning copy is exact', () => {
  expect(R.COMMA_WARNING).toBe('Tanpa koma. Tulis rupiah bulat, contoh 5648 menjadi Rp5.648.');
});
```

- [ ] **Step 2: Run** `npx jest --runInBand --coverage=false tests/unit/RupiahInput.test.js` — expect FAIL (module not found).
- [ ] **Step 3: Implement** the module as a UMD wrapper (`module.exports` when `module` exists, else `window.RupiahInput`). In `attach`, a comma keydown is `preventDefault`ed and shows the warning; the warning hides on the next accepted digit. A typed comma arriving through `input` (mobile keyboards) is handled by `applyTyped(...).commaTyped`: restore the previous display and show the warning, so `5,7` never becomes `57`.
- [ ] **Step 4: Run** the same command — expect PASS.
- [ ] **Step 5: Commit** `feat(inventory): rupiah input module with automatic thousand dots`

### Task 2: Server price rule on purchases

**Files:**
- Create: `staff/backend/utils/rupiah-price.js`
- Modify: `staff/backend/routes/inventory.js` (handler `POST /purchase`)
- Test: `staff/backend/tests/unit/RupiahPrice.test.js`, `staff/backend/tests/unit/InventoryPurchasePriceRule.test.js`

**Interfaces:**
- Produces:
  - `parseWholeRupiah(value: unknown): number` — returns the integer; otherwise throws an Error with `statusCode = 400`, `code = 'PRICE_NOT_WHOLE_RUPIAH'`, message `Harga harus rupiah bulat tanpa koma.`
  - `oddPriceComparator(newCost: number, comparators: Array<{ label: 'pembelian terakhir'|'harga dasar', cost: number }>): { label, cost, direction: 'di atas'|'di bawah' } | null` — first comparator with `cost > 0` where `newCost > 5 * cost` or `newCost * 5 < cost`.
  - `loadPriceComparators(queryable, obatId: number, excludeBatchId?: number): Promise<Array<{label, cost}>>` — per the Global Constraints.
- `POST /purchase` behavior: `parseWholeRupiah(cost_price)` before any other price check (replaces the `<= 0` check); then, unless `req.body.confirm_price === true`, an odd price answers `409 { success:false, code:'PRICE_OUT_OF_RANGE', message, comparator:{label,cost} }` with message `Harga Rp6 jauh di bawah pembelian terakhir Rp5.648. Yakin?` (numbers formatted with dots; `di atas`/`di bawah`, label as given). This check runs before the duplicate-batch check.

- [ ] **Step 1: Write the failing tests**

```js
// RupiahPrice.test.js
const { parseWholeRupiah, oddPriceComparator } = require('../../utils/rupiah-price');
test.each([5648, 1, 99999999])('accepts %p', (v) => expect(parseWholeRupiah(v)).toBe(v));
test.each([['5648'], [5647.9], [5.65], [0], [-1], [100000000], [null], [undefined], [NaN]])('rejects %p', (v) => {
  expect(() => parseWholeRupiah(v)).toThrow('Harga harus rupiah bulat tanpa koma.');
  try { parseWholeRupiah(v); } catch (e) { expect(e.statusCode).toBe(400); }
});
test('odd price against last purchase and base price', () => {
  const refs = [{ label: 'pembelian terakhir', cost: 5647.9 }, { label: 'harga dasar', cost: 5925 }];
  expect(oddPriceComparator(6, refs)).toEqual({ label: 'pembelian terakhir', cost: 5647.9, direction: 'di bawah' });
  expect(oddPriceComparator(56480, refs).direction).toBe('di atas');
  expect(oddPriceComparator(5648, refs)).toBeNull();
  expect(oddPriceComparator(1200, refs)).toBeNull();       // within 5x of both 5647.9 and 5925
  expect(oddPriceComparator(1150, refs)).toEqual({ label: 'harga dasar', cost: 5925, direction: 'di bawah' });
  expect(oddPriceComparator(5648, [])).toBeNull();
  expect(oddPriceComparator(5648, [{ label: 'harga dasar', cost: 0 }])).toBeNull();
});
```

`InventoryPurchasePriceRule.test.js` mounts `routes/inventory.js` with supertest (mock `../../db`, `../../middleware/auth` pass-through, `../../services/InventoryService`; follow how an existing route test in `tests/unit` mocks these) and asserts:
  - `cost_price: '5648'` → 400, body message exact, `recordPurchase` not called;
  - `cost_price: 5647.9` → 400;
  - `cost_price: 6` with last purchase 5647.9 → 409 `PRICE_OUT_OF_RANGE`, message `Harga Rp6 jauh di bawah pembelian terakhir Rp5.648. Yakin?`, `recordPurchase` not called;
  - same body plus `confirm_price: true` → 201, `recordPurchase` called with `costPrice: 6`;
  - `cost_price: 5648` → 201 without confirmation.

- [ ] **Step 2: Run both test files** — expect FAIL.
- [ ] **Step 3: Implement** the util and the route change. In the message, a fractional comparator is shown rounded to whole rupiah.
- [ ] **Step 4: Run both test files** — expect PASS.
- [ ] **Step 5: Commit** `feat(inventory): purchases accept whole rupiah only and confirm odd prices`

### Task 3: Migration and impact computation

**Files:**
- Create: `staff/backend/migrations/20261224_batch_cost_corrections.sql`
- Create: `staff/backend/services/BatchCostCorrectionService.js`
- Test: `staff/backend/tests/unit/BatchCostCorrectionImpact.test.js`

**Interfaces:**
- Table `batch_cost_corrections`: `id INT UNSIGNED AI PK`, `batch_id INT NOT NULL`, `obat_id INT NOT NULL`, `old_cost DECIMAL(10,2) NOT NULL`, `new_cost DECIMAL(10,2) NOT NULL`, `reason VARCHAR(1000) NOT NULL`, `status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending'`, `impact_at_request LONGTEXT NOT NULL`, `applied_json LONGTEXT NULL`, `requested_by_id VARCHAR(64) NOT NULL`, `requested_by_name VARCHAR(255) NOT NULL`, `requested_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP`, `decided_by_id VARCHAR(64) NULL`, `decided_by_name VARCHAR(255) NULL`, `decided_at DATETIME NULL`, `decision_note VARCHAR(1000) NULL`, keys `(status, requested_at)` and `(batch_id, status)`. `CREATE TABLE IF NOT EXISTS`, utf8mb4_unicode_ci.
- Produces `computeImpact(connection, batchId: number, newCost: number): Promise<Impact>` where

```
Impact = {
  batch: { id, obat_id, obat_name, unit, batch_number, invoice_number, quantity_remaining },
  old_cost: number, new_cost: number,
  movements: [{ id, movement_type, reference_type, reference_id, quantity }],   // batch_id = batch AND cost_price = old
  movement_summary: [{ movement_type, reference_type, count, quantity }],
  units_out: number,                 // -(sum of quantity) over changed non-purchase movements
  sales: [{ id, quantity, delta }],  // obat_sales with cost_total NOT NULL; delta in rupiah (2 decimals)
  returns: [{ id, allocations }],    // sunday_clinic_billing_returns rows; count of allocations to change
  default_cost_follows: boolean,     // obat.default_cost_price === old_cost
  hpp_delta: number,                 // units_out * (new - old)
  sales_cost_delta: number,          // sum of sales[].delta
  warnings: [{ code: 'MOVEMENT_OTHER_COST'|'SALE_NO_COST_TOTAL', message, ids }],
  fingerprint: string                // sha256 hex
}
```
- `fingerprint` = sha256 of `JSON.stringify({ batch_id, old: old_cost.toFixed(2), new: new_cost, movements: sorted ids, sales: sorted ids, returns: sorted ids, default_cost_follows })`.
- Throws (`statusCode`, `code`): batch not found 404 `BATCH_NOT_FOUND`; `newCost` equal to old 400 `SAME_COST` (`Harga baru sama dengan harga sekarang.`).
- A return row matches when an element of its `stock_allocations` JSON has `batch_id` = batch and `cost_price` = old (compare in sen).
- `computeImpact` only reads. It does not lock; callers lock.

- [ ] **Step 1: Write the failing tests** with `createFakeConnection` (`tests/helpers/fakeConnection.js`), fixture = batch 292 as in production: old 5.65, one purchase movement (+600), 11 `obat_sale` sale movements totalling −196 across sales 1352…1366 (30,30,15,30,15,15,15,1,15,15,15), 3 `sunday_clinic_billing` movements totalling −38, `default_cost_price` 5925, no returns.

```js
const impact = await computeImpact(connection, 292, 5648);
expect(impact.movements).toHaveLength(15);
expect(impact.units_out).toBe(234);
expect(impact.sales).toHaveLength(11);
expect(impact.hpp_delta).toBeCloseTo(1320309.90, 2);
expect(impact.sales_cost_delta).toBeCloseTo(1105900.60, 2);
expect(impact.sales.find(s => s.id === 1360)).toEqual({ id: 1360, quantity: 1, delta: 5642.35 });
expect(impact.default_cost_follows).toBe(false);
expect(impact.warnings).toEqual([]);
expect(impact.fingerprint).toMatch(/^[0-9a-f]{64}$/);
```
Further tests, one each:
  - a movement of the batch with `cost_price` 5880.74 is absent from `movements` and listed under `MOVEMENT_OTHER_COST` with its id;
  - a sale with `cost_total` NULL is absent from `sales` and listed under `SALE_NO_COST_TOTAL`;
  - `default_cost_price` 5.65 → `default_cost_follows` true;
  - a return row with allocations `[{batch_id:292,cost_price:5.65,quantity:2},{batch_id:291,cost_price:5647.9,quantity:1}]` → `returns: [{ id, allocations: 1 }]`, and its `return` movement (+2, cost 5.65) lowers `units_out` by 2;
  - adding one more sale movement changes `fingerprint`; the same data gives the same `fingerprint`;
  - `computeImpact(connection, 292, 5.65)` rejects with code `SAME_COST`; unknown batch rejects with `BATCH_NOT_FOUND`.

- [ ] **Step 2: Run** `tests/unit/BatchCostCorrectionImpact.test.js` — expect FAIL.
- [ ] **Step 3: Write the migration and `computeImpact`.**
- [ ] **Step 4: Run** — expect PASS. Then apply the migration twice to a scratch database (`CREATE DATABASE bcc_scratch_<ts>`) to prove it is re-runnable; drop the scratch database.
- [ ] **Step 5: Commit** `feat(inventory): batch cost correction table and impact computation`

### Task 4: Request, approve, reject, cancel

**Files:**
- Modify: `staff/backend/services/BatchCostCorrectionService.js`
- Test: `staff/backend/tests/unit/BatchCostCorrectionService.test.js`

**Interfaces:**
- Consumes: `computeImpact` (Task 3); `parseWholeRupiah`, `oddPriceComparator`, `loadPriceComparators` (Task 2); `StockLedgerService.lockObatRow`; actor `{ id: string, name: string }` (`actorFromRequest` in `StockAdjustmentRequestService`).
- Produces:
  - `previewCorrection(batchId, newCost): Promise<Impact & { odd_price: {label,cost,direction}|null }>` — read-only snapshot.
  - `createCorrection(batchId, { new_cost, reason, confirm_price }, actor): Promise<View>` — reason trimmed, 5..1000 chars else 400 `Alasan wajib diisi (5-1000 karakter).`; odd price without `confirm_price` → 409 `PRICE_OUT_OF_RANGE` (comparators exclude this batch); another pending request for the batch → 409 `CORRECTION_PENDING` (`Batch ini sudah punya pengajuan koreksi yang menunggu.`). Checked under the batch row lock.
  - `listCorrections({ status = 'pending', limit = 50, offset = 0 }): Promise<{ rows: View[], total }>` — statuses `pending|approved|rejected|all`; each pending row carries `current_impact` (fresh `computeImpact`), or `current_impact: null` plus `stale: true` when the batch price no longer equals `old_cost`.
  - `approveCorrection(id, actor, { fingerprint, decision_note }): Promise<View>`
  - `rejectCorrection(id, actor, decisionNote): Promise<View>`
  - `cancelCorrection(id, actor): Promise<View>` — only the requester (`requested_by_id === actor.id`), only while pending; stored as `rejected` with `decision_note` `dibatalkan pengaju`; otherwise 403 `Hanya pengaju yang bisa membatalkan.`
  - `View` = the table row with `impact_at_request` and `applied_json` parsed, plus `obat_name`, `unit`, `batch_number`, `invoice_number`.
- `approveCorrection` steps, one transaction: lock request row `FOR UPDATE` (not pending → 409 `ALREADY_DECIDED`); `lockObatRow`; lock batch `FOR UPDATE`; if batch `cost_price` ≠ request `old_cost` → set `rejected`, note `harga batch sudah berubah`, **commit**, then throw 409 `BATCH_COST_CHANGED`; `computeImpact`; fingerprint ≠ the given one → rollback, throw 409 `IMPACT_CHANGED` with `error.data = { impact }`; apply updates below; every `affectedRows` must equal the expected count, else rollback and throw 500 `APPLY_MISMATCH`; write `applied_json`, `status='approved'`, decided fields; commit; `cache.delPattern('obat:')`.
- Updates applied: `obat_batches.cost_price`; `stock_movements.cost_price` for `impact.movements` ids (guard `AND cost_price = old`); per sale `cost_total = cost_total + delta, profit = profit - delta`; each matching return row's `stock_allocations` rewritten with the matching allocations' `cost_price` = new; `obat.default_cost_price = new` when `default_cost_follows` (guard `AND default_cost_price = old`).
- `applied_json` = `{ batch:{id,before,after}, movements:[{id,before,after}], sales:[{id,cost_total_before,cost_total_after,profit_before,profit_after}], returns:[{id,before,after}], default_cost:{before,after}|null }`.

- [ ] **Step 1: Write the failing tests** (fake connection; same fixture as Task 3). One test per line:
  - create stores `old_cost` 5.65, `new_cost` 5648, status pending, `impact_at_request.fingerprint` set; no batch/movement/sale UPDATE was issued;
  - create with `new_cost` 6 and a comparator batch at 5647.9 → 409 `PRICE_OUT_OF_RANGE`; with `confirm_price: true` → created;
  - create with reason `'ok'` → 400; with `new_cost: '5648'` → 400 `Harga harus rupiah bulat tanpa koma.`;
  - second create for the same batch while one is pending → 409 `CORRECTION_PENDING`;
  - approve with the current fingerprint issues exactly: 1 batch UPDATE, movement UPDATE(s) covering 15 ids, 11 sale UPDATEs, 0 return UPDATEs, 0 obat UPDATE; `applied_json.movements` has 15 entries each `before: 5.65, after: 5648`; sale 1360 goes `cost_total` 81263.15 → 86905.50 and `profit` −5642.35; `commit` called once, `cache.delPattern` called with `'obat:'`;
  - approve with a stale fingerprint → rejects with code `IMPACT_CHANGED`, `rollback` called, no UPDATE issued, `error.data.impact.fingerprint` is the new one;
  - approve when the batch price is now 5648 → request row set to `rejected` with note `harga batch sudah berubah`, `commit` called, error code `BATCH_COST_CHANGED`;
  - approve when the movement UPDATE reports `affectedRows: 14` → code `APPLY_MISMATCH`, `rollback` called, request still pending;
  - approve with `default_cost_follows` → the obat UPDATE is issued and `applied_json.default_cost` is `{ before: 5.65, after: 5648 }`;
  - approve an already approved request → 409 `ALREADY_DECIDED`;
  - the SQL call order in approve starts: request `FOR UPDATE`, obat `FOR UPDATE`, batch `FOR UPDATE`;
  - cancel by another actor → 403; by the requester → `rejected`, note `dibatalkan pengaju`;
  - list pending returns `current_impact`; a row whose batch price changed returns `stale: true`.
- [ ] **Step 2: Run** `tests/unit/BatchCostCorrectionService.test.js` — expect FAIL.
- [ ] **Step 3: Implement** the six functions.
- [ ] **Step 4: Run** Task 3 and Task 4 test files — expect PASS.
- [ ] **Step 5: Commit** `feat(inventory): request and approve batch cost corrections in one transaction`

### Task 5: Routes

**Files:**
- Modify: `staff/backend/routes/inventory.js`, `staff/backend/routes/drug-audit.js`
- Test: `staff/backend/tests/unit/BatchCostCorrectionRoutes.test.js`

**Interfaces:**
- Consumes: Task 4 functions; `actorFromRequest`; in `drug-audit.js` the existing `respondError` and `requireDoctorRole`.
- Produces (all JSON `{ success, data }`; errors `{ success:false, code, message, data? }` with the service's `statusCode`):

| Method and path | Guard | Service call |
|---|---|---|
| `POST /api/inventory/batches/:batchId/cost-correction/preview` body `{ new_cost }` | `requireMenuAccessOrAccountPermission('obat_alkes','inventory.purchase')` | `previewCorrection` |
| `POST /api/inventory/batches/:batchId/cost-corrections` body `{ new_cost, reason, confirm_price }` → 201 | same | `createCorrection` |
| `GET /api/inventory/cost-corrections?status=&limit=&offset=` | `…'inventory.view'` | `listCorrections` |
| `POST /api/inventory/cost-corrections/:id/cancel` | `…'inventory.purchase'` | `cancelCorrection` |
| `GET /api/drug-audit/cost-corrections?status=` | `requireDoctorRole` | `listCorrections` |
| `POST /api/drug-audit/cost-corrections/:id/approve` body `{ fingerprint, decision_note }` | `requireDoctorRole` | `approveCorrection` |
| `POST /api/drug-audit/cost-corrections/:id/reject` body `{ decision_note }` | `requireDoctorRole` | `rejectCorrection` |

- Non-numeric `:batchId` / `:id` → 400 `Pengajuan tidak valid`. `respondError` must pass `error.data` through (needed for `IMPACT_CHANGED`). Register the two `/batches/:batchId/cost-correction…` routes so they cannot be captured by `GET /batches/:obatId` (different method; verify).

- [ ] **Step 1: Write the failing tests** (supertest, service mocked): each route calls its service function with the parsed id and the actor; an `IMPACT_CHANGED` error from the service becomes HTTP 409 with `code` and `data.impact`; approve without the doctor role is refused by the guard (mock `requireDoctorRole` to 403 and assert the service was not called); `status=bogus` → 400.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement** the routes.
- [ ] **Step 4: Run** — expect PASS.
- [ ] **Step 5: Commit** `feat(inventory): batch cost correction endpoints`

### Task 6: Purchase form and correction form (staff side)

**Files:**
- Modify: `staff/public/index-adminlte.html` (purchase modal `#purchaseStockModal`; new modal `#batchCostCorrectionModal`; `<script src="scripts/rupiah-input.js?v=…">` before `legacy/patient-tools.js`)
- Modify: `staff/public/scripts/legacy/patient-tools.js` (`updateTotal`, `submitPurchaseStock`, `loadPurchaseExistingBatches`, modal reset at the lines that clear `purchase-cost-price`)
- Test: `staff/backend/tests/unit/BatchCostCorrectionUi.test.js` (source assertions, same style as `AnnouncementWhatsAppUi.test.js`)

**Interfaces:**
- Consumes: `window.RupiahInput` (Task 1); endpoints of Task 5; `PRICE_OUT_OF_RANGE` of Task 2.
- Purchase modal: `#purchase-cost-price` becomes `type="text" inputmode="numeric" autocomplete="off"` inside an input group with prefix `Rp`; below it `<small id="purchase-cost-warning" class="text-danger d-none">` and `<small id="purchase-cost-readback" class="text-muted">`. `#purchase-total-cost` shows `Rp3.388.800`. The unit comes from the obat the modal was opened for (read how the modal receives the obat; if the unit is not available there, pass it in when opening).
- `submitPurchaseStock` sends `cost_price` from `getValue()` (integer). A 409 with `PRICE_OUT_OF_RANGE` → `window.confirm(message)` → resend with `confirm_price: true`; the existing `DUPLICATE_BATCH` confirmation still works after it (both flags can be set on the final send).
- Existing-batches table: request `?include_empty=true`; price cell shows up to 2 decimals in id-ID format; a new last column with button `Koreksi harga` (`data-batch-id`) only when `hasPatientToolsPermission('inventory.purchase')`; a batch with a pending request shows the badge `Koreksi menunggu` and, for the requester, `Batalkan` instead (pending list from `GET /api/inventory/cost-corrections?status=pending`).
- Correction modal: read-only obat/batch/faktur and current price; `Harga benar` (same RupiahInput wiring, readback uses `quantity_purchased`); `Alasan` textarea (required, maxlength 1000); a preview box filled from the preview endpoint 400 ms after the last change; `Ajukan koreksi` stays disabled until a preview for the current value has arrived and the reason has 5+ characters. Preview copy, one line each:
  - `1 pembelian, 14 stok keluar (234 tablet), 11 penjualan obat`
  - `HPP naik Rp1.320.310` (or `turun`), `Laba laporan turun Rp1.320.310` (or `naik`) — whole rupiah
  - `366 tablet sisa ikut harga baru`
  - `Harga dasar obat ikut menjadi Rp5.648` only when `default_cost_follows`
  - each warning's `message` in `text-warning`
  - odd price: `Harga jauh di bawah pembelian terakhir Rp5.648.` with a checkbox `Saya sudah mencocokkan dengan faktur` that sets `confirm_price`.
- After a successful request: toast `Pengajuan koreksi dikirim. Harga berubah setelah disetujui dokter.`, modal closes, batch table reloads.
- All dynamic text goes through the file's existing HTML-escaping helper.

- [ ] **Step 1: Write the failing source tests**: `index-adminlte.html` has `id="purchase-cost-price"` with `type="text"` and `inputmode="numeric"` and no `type="number"` on that element; contains `id="batchCostCorrectionModal"`; loads `scripts/rupiah-input.js` before `scripts/legacy/patient-tools.js`; `patient-tools.js` contains `confirm_price`, `PRICE_OUT_OF_RANGE`, `include_empty=true`, `/cost-correction/preview`, and no `parseFloat(costPrice)`.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the new test, then `npm run test:staff-smoke` and the `StaffPanelWave*` / budget suites — expect PASS (a budget test that fails only on file size is raised to the new size in the same commit, with the reason in the commit message).
- [ ] **Step 5: Browser check** with Playwright against a local backend pointed at a scratch database: type `5648` → field `5.648`, readback `Rp5.648 per tablet x 600 = Rp3.388.800`; press `,` → nothing typed, warning visible; paste `5.647,90` → field unchanged, warning visible; submit `6` for Ossovit → confirm dialog with the comparator. Save one screenshot of each.
- [ ] **Step 6: Commit** `feat(inventory): rupiah price field and batch cost correction request form`

### Task 7: Doctor's approval list

**Files:**
- Create: `staff/public/scripts/pages/drug-audit-cost-corrections.js`
- Modify: `staff/public/scripts/pages/drug-audit-page.js` (import and mount), the Audit Obat markup where the adjustment request list lives (add a section `Koreksi harga batch` with container `#drug-audit-cost-corrections`)
- Test: add to `staff/backend/tests/unit/BatchCostCorrectionUi.test.js`

**Interfaces:**
- Consumes: `GET/POST /api/drug-audit/cost-corrections…` (Task 5); the page's existing `drugAuditFetch`, `escapeHtml`, `formatRupiah`, `formatDateTime` (export what is not exported yet).
- Produces: `export async function loadCostCorrections(status = 'pending')`, `export function bindCostCorrections()`; called from the page's existing load/refresh path.
- Each pending card: obat, batch, faktur; `Rp5,65 → Rp5.648`; reason; requester and time; the same impact lines as Task 6 built from `current_impact`; buttons `Setujui` and `Tolak`. `Setujui` posts `current_impact.fingerprint`. On 409 `IMPACT_CHANGED`: replace the card's impact with `data.impact`, show `Dampak berubah karena ada transaksi baru. Periksa lagi lalu setujui.`; no automatic retry. On `BATCH_COST_CHANGED` or `ALREADY_DECIDED`: show the message and reload the list. A `stale` row shows `Harga batch sudah berubah` and only `Tolak`. `Tolak` uses the existing reject-note modal pattern (note optional).
- Empty state: `Tidak ada pengajuan koreksi harga.`

- [ ] **Step 1: Write the failing source tests**: the new module exports both functions, posts `fingerprint`, handles `IMPACT_CHANGED` without calling approve again in that handler, and `drug-audit-page.js` imports it.
- [ ] **Step 2: Run** — expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the UI test file and the staff smoke suites — expect PASS.
- [ ] **Step 5: Browser check** (Playwright, scratch database): a request made in Task 6's form appears; approve changes the batch price shown in the purchase modal; one screenshot before and after.
- [ ] **Step 6: Commit** `feat(drug-audit): doctor approves or rejects batch cost corrections`

### Task 8: Isolated verifier, rehearsal on a production copy, release

**Files:**
- Create: `staff/backend/scripts/verify-batch-cost-correction-isolated.js` (pattern: `verify-stock-ledger-isolated.js`; database name `batch_cost_qa_<timestamp>`, name checked by regex, dropped in `finally`)

- [ ] **Step 1: Write the verifier.** Tables copied by structure: `obat`, `obat_batches`, `stock_movements`, `obat_sales`, `sunday_clinic_billing_returns`, plus the new migration. Scenario: obat with base price 5925; earlier batch at 5647.90; `recordPurchase` of 600 at 6 (wrong); three sale movements with `obat_sales` rows carrying `cost_total`/`profit`; one return row with an allocation of that batch. Assert after request → approve to 5648: batch price 5648; no movement of the batch left at 6; each sale's `cost_total` and `profit` moved by `quantity x 5642`; the return JSON allocation is 5648; `obat.stock` and `quantity_remaining` unchanged; `InventoryService` profit report for the period equals revenue minus `units x 5648`; a second approve → `ALREADY_DECIDED`; a request with a stale fingerprint → `IMPACT_CHANGED` and nothing changed. Then a second obat whose only batch and base price are both 6 → after approval `default_cost_price` is 5648.
- [ ] **Step 2: Run** `node scripts/verify-batch-cost-correction-isolated.js` — expect every check `ok` and the QA database dropped.
- [ ] **Step 3: Rehearsal on real data.** Create scratch database `bcc_rehearsal_<ts>`, load `/root/backups/pre-batch-cost-fix-20261224-085022.sql` into it, apply the migration, point the services at it (same `require.cache` technique), then request and approve batch 292 → 5648. Expected exactly: 1 batch, 15 movements, 11 sales changed; sum of `ABS(quantity) * cost_price` over the batch's non-purchase movements rises by **1320309.90**; sum of `cost_total` over the 11 sales rises by **1105900.60** and `profit` falls by the same; `obat.default_cost_price` for obat 103 still 5925; `obat.stock` 366 or whatever the dump holds, unchanged. Drop the scratch database. Any other number stops the release.
- [ ] **Step 4: Full unit suite** `npm run test:ci` on the branch and on the base commit; the set of failing suites must be identical (ideally empty).
- [ ] **Step 5: Commit** `test(inventory): isolated verifier for batch cost correction`
- [ ] **Step 6: Release, in the repo's usual order** (see `CLAUDE.md`, "Deploy order" notes and line ~2212 for the staging arguments): bump the staff version (every `vNNN` in `index-adminlte.html`) → stage the staff release with `scripts/stage-staff-assets.js` → run `20261224_batch_cost_corrections.sql` on production (new table only) → ff-merge to `main` and push → `pm2 reload dibyaklinik-backend` → `scripts/verify-staff-asset-release.js` → open the purchase modal in production and confirm the price field shows dots and refuses a comma. **Rollback:** the previous staff release and commit; the new table can stay (older code ignores it); an approved correction is not undone by a rollback.
- [ ] **Step 7: Hand over, do not correct.** Batch 292 is corrected by Urfi's request and dr. Dibya's approval in the app, after the price is matched with faktur 126104984. Add a session note to `CLAUDE.md` (feature, endpoints, rule copy, the six old batches still to be checked: 44, 102, 158, 178, 260, 146).
