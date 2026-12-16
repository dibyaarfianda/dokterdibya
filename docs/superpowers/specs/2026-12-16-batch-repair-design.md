# Rapikan Batch: design

Date: 16 December 2026. Status: waiting for the user's approval.
Parent: `2026-12-16-stock-opname-poli-box-design.md` (Stok Opname, live as staff v576).

## Why

On 16 December 2026, 20 of 50 active drugs had a stock number different from their batch total.
The order recommendation marks each of them "Periksa manual", and their expiry dates and cost
prices cannot be trusted.

| Direction | Drugs | Examples |
|---|---|---|
| Batch total above stock | 12 | Dumin Tab 39 vs 254, Vosea 75 vs 290; five drugs with stock 0 and 1 to 44 in batches |
| Stock above batch total | 8 | five with no batch at all (EZ touch 100, Hb Stick 101, Spuit 3 cc 60) |

Data alone cannot tell whether the stock number or the batches are right. A physical count can.
A stock opname approval does not repair the gap: it changes stock and batches by the same
amount, and an increase always creates a new batch (stock 0, batches 40, count 40 → stock 40,
batches 80).

## Goals

- After a drug is counted and tidied: stock = batch total, and every batch that holds stock has
  an expiry date.
- The counter stays blind: no screen for staff shows the system stock or whether a count matched.
- Tidying never changes `obat.stock` and writes no stock movement.
- Staff propose, the doctor approves (user decision, 16 Dec 2026).

## Not goals

- No automatic tidying without a physical count.
- No change to how sales pick batches.
- Pack size, Melinda usage as demand, and the other order gaps are separate work.

## Approaches considered

- **A. Per-expiry count inside the opname count, doctor applies it (chosen).** The counter splits
  the counted quantity by expiry date while standing at the shelf. Blind, one trip to the shelf,
  doctor approves.
- **B. A separate "Rapikan Batch" screen where staff make the total equal the stock.** Rejected:
  staff would see the system stock, which breaks the blind count for every drug on the list.
  (This is what was described to the user first; A replaces it for this reason.)
- **C. Automatic balancing** (one "saldo awal" batch, or cut the oldest batches). Rejected as the
  only tool: expiry stays unknown, so the drug stays "Periksa manual".
- **D. Relax the recommendation rule only.** Rejected: nothing is repaired.

## Design

### 1. Counter: split by expiry (blind)

- A count card gets an optional part "Rincian per kedaluwarsa": rows of quantity + expiry month
  and year (+ optional batch number). Up to 10 rows.
- The rows must add up to the counted quantity the counter typed. Otherwise the card is not
  saved: "Jumlah rincian harus sama dengan jumlah hitungan." The check uses only the counter's
  own numbers.
- A card shows "Catat per tanggal kedaluwarsa" when the drug needs it: stock differs from the
  batch total, or a batch with stock has no expiry date. The server sends only this yes/no flag.
  Risk accepted: the flag tells that a drug's data is untidy, not any quantity.
- The split is optional everywhere and never blocks "Kirim". Goods without a printed expiry
  date (some sticks, syringes): choice "Tidak ada tanggal", saved as no expiry.
- Works in every session kind (weekly, full, doctor check, recount).

### 2. Doctor: apply the split

- Audit Obat → new tab "Rapikan Batch": drugs whose newest sent count has a split, with current
  batches next to the proposed ones, and a button "Terapkan".
- "Terapkan" is allowed only when all of these hold; otherwise it says why:
  1. The count is the newest sent count of that drug, and its difference (if any) was approved
     or the count had no difference. A rejected or pending difference: not allowed.
  2. No newer count of that drug sits in an open session.
  3. Since the count, the drug had no stock coming in (purchase, return, increase) other than
     this count's own approved difference.
  4. Stock now = counted quantity minus what went out since the count.
- What went out since the count is taken from the split, earliest expiry first; rows without
  expiry last.
- Applying, in one transaction under the drug's row lock:
  - A proposed row whose expiry equals an existing batch keeps that batch (its purchase date,
    supplier, cost) and sets its remaining quantity.
  - Other proposed rows become new batches: purchase date today, cost = the drug's current unit
    cost (`effectiveUnitCost`), note "Perapian batch, hitungan #<item>".
  - Every other batch of the drug gets remaining quantity 0. No batch row is deleted.
  - `obat.stock` is not written. No `stock_movements` row.
  - One row in `batch_repair_log`: drug, count item, batches before and after (JSON), actor,
    time.
- The doctor can also reject a split ("Abaikan"); the drug then waits for the next count.
- Only the doctor applies (`requireDoctorRole`). Staff need only the existing
  `stock_opname.count` to enter a split.

### 3. Increases fill the batch gap first (user decision 2)

In `applyAdjustmentInTransaction`, for an increase of `d` when the batch total is above the
stock by `g`: the first `min(d, g)` units create no batch (movement row with `batch_id NULL`,
note "mengisi selisih batch"); only the rest becomes a new batch. Decreases are unchanged.
This applies to every approved increase, not only opname ones.

### 4. Order recommendation

No change. Once stock = batch total and expiry dates exist, the drug leaves "Periksa manual" by
the existing rules.

## Data

- `stock_opname_item_batches` (id, item_id, quantity, expiry_date NULL, batch_number NULL).
- `stock_opname_items`: `batch_repair_status` (NULL, 'applied', 'ignored'), `batch_repair_at`,
  `batch_repair_by`.
- `batch_repair_log` (id, obat_id, opname_item_id, before_json, after_json, actor, created_at).
- Migration before the code. Rollback note: older code ignores the new tables; applied repairs
  stay valid.

## Risks

- Inventory value shifts a little: a new batch takes the current unit cost, not the old one.
  Quantities do not change.
- A wrong split puts wrong expiry dates on real stock. Mitigation: doctor sees before/after, and
  the log keeps the old batches for a manual restore.
- Rule 3 means a purchase between count and "Terapkan" forces a new count of that drug. Accepted:
  apply within a day or two.
- The reconciliation in Audit Obat compares stock with the batch total and with movements, not
  per-batch movement sums (checked in `DrugAuditReconciliationService`), so a repair without a
  movement does not create a new mismatch.

## Left to the builder

- Exact markup of the split rows on a phone (375 px) and of the before/after table.
- Whether the "needs split" flag is computed per request or when the session is created.

## Checks before it is called done

- Unit tests for the split validation, the four "Terapkan" rules, the earliest-expiry deduction
  and the increase-fills-gap rule.
- The isolated script on a scratch database: stock 0 / batch 40 / count 40 ends at stock 40,
  batch 40 with expiry; stock above batches; no batch at all; a sale between count and apply.
- Staff responses still carry no system stock, difference or cost.
