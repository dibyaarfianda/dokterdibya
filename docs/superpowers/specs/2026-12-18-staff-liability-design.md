# Tanggungan Petugas (Staff Liability Record)

Date: 18 December 2026. Approved by the user in chat ("Ya, sesuai").

## Why

A stock shortage approved in Audit Obat is sometimes replaced by staff. That decision is made
outside the system, and nothing in the panel records who bears what or what has been paid.

## Goals

- The approver can record, for an approved shortage, which staff bear it and how much each.
- Payments (also instalments) and a waiver are recorded, with who recorded them.
- Staff see their own liabilities. Payroll shows the amount still open as a reminder.

## Non-goals

- No automatic payroll deduction. "Potong gaji" is only a payment method typed by hand.
- No change to stock, batches, stock movements or closing.
- The system never creates a liability and never picks the staff: the count shows that goods are
  missing, not who caused it.

## Approaches

1. **Record only, separate tables (chosen).** Tables `staff_liabilities` and
   `staff_liability_payments`; payroll only reads the open amount.
2. Write the deduction into `staff_payroll_items.adjustment_amount`. Rejected for now: one number
   per row mixes deduction and bonus, and no limit per payment is enforced.
3. A free-text note on the adjustment request. Rejected: no totals, no payments, staff cannot see it.

## Decisions (user)

- Default amount = quantity x purchase cost (`effectiveUnitCost`); the approver may change it.
- Any active staff (not the doctor or the finance manager) can be chosen; one shortage can be
  split over several staff.
- Total of active liabilities of one request may not exceed quantity x selling price.

## Design

- **Where it starts:** an approved request with `quantity_delta < 0`. After "Setuju" the page asks
  "Ditanggung petugas?"; approved cards also have the button "Tanggungan petugas".
- **Tab "Tanggungan"** in Audit Obat: grouped per staff, filter open / all. Per row: drug,
  quantity, date, amount, paid, remaining, payments. Buttons "Catat pembayaran" (date, amount,
  method `tunai | transfer | potong_gaji`, note) and "Hapus tanggungan" (reason required).
- **States:** `open` (remaining > 0), `paid` (payments >= amount), `waived`. A waiver keeps the row
  and the payments already recorded.
- **Access:** all write routes and the full list under `/api/drug-audit` (`requireDoctorRole` =
  protected accounts). Staff: `GET /api/staff-liabilities/mine` (own rows only), shown as a
  Dashboard card while something is open. Payroll: `GET /api/staff-payroll/liabilities-outstanding`
  (`staff_payroll.view`), shown under the staff name.
- **Migration:** `20261218_staff_liabilities.sql`, before the code.

## Left to the builder

Modal markup, wording of messages, test layout.

## Open risk

Wage deductions for compensation are regulated (to verify against PP 36/2021 before the first
deduction). The panel only records; it does not check that rule.
