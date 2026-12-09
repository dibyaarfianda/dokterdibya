# Cashier Bill Card Follows the Patient's Payment Choice

Date: 2026-12-10. Status: awaiting Boss approval.
Replaces, for when a bill appears in the portal, the "first invoice print" trigger of
`2026-12-10-clinic-bill-portal-after-invoice-design.md`. The rest of that design stays.

## Why

Boss: the cashier should not decide how the patient pays. The patient picks in the portal, and the
cashier card only reacts. Printing the invoice should not be what sends the bill to the patient.

## Decided by Boss

1. The bill appears in the portal, with the pop up and the push, **when it is confirmed**, not at the
   first invoice print. Main bill and additional bill. Approving changes on a confirmed bill notifies again.
2. The main action button on the cashier card follows the patient's choice:

   | Patient state | Button (cashier card) | Note next to it |
   |---|---|---|
   | No choice yet | "Pilih pembayaran" (disabled) | none |
   | Chose cash | "Tandai Lunas" (enabled) | "Tunai" |
   | Chose VA, waiting | "Menunggu pembayaran pasien" (disabled) | "Virtual Account <bank>" |
   | Chose QRIS, waiting | "Menunggu pembayaran pasien" (disabled) | "QRIS" |
   | Paid (VA/QRIS auto, or cash) | "Sudah lunas" | method |

3. VA and QRIS need nothing from the cashier: the bill turns lunas by itself (existing auto-lunas).
4. QRIS chosen: "Cetak Invoice" prints the open QRIS code on the invoice (already works today).
5. A small link **"Pasien mengganti pembayaran"** under the button lets the cashier switch the bill to
   cash for the patient (patient without a phone, or who changes their mind at the counter).
6. **Saldo is a payment choice.**
   - Saldo covers the whole bill: the portal offers **"Bayar dengan saldo"** (instead of today's
     "Saldo Anda cukup ... konfirmasi ke kasir"). Tapping it marks the bill lunas at once, by the
     system, like VA/QRIS auto-lunas. Cashier card: "Sudah lunas", note "Saldo".
   - Saldo covers part of the bill: saldo is still taken automatically (Tahap 2 rule), the patient
     picks how to pay the rest, and the card note names both, e.g. "Saldo Rp50.000 + Tunai Rp155.000"
     or "Saldo Rp50.000 + Virtual Account BNI".
   - The saldo is re-checked when the patient taps; if it changed (withdrawal, another bill) the tap is
     refused with "Saldo Anda berubah. Muat ulang tagihan." and nothing is spent.

## My calls (Boss may correct)

- The link only switches to **cash**. The cashier cannot open a VA or QRIS for the patient.
- The link shows while the bill is confirmed and not paid, and the choice is not already cash.
  It asks for confirmation. When a VA/QRIS is still open it warns: "VA BNI masih bisa dibayar sampai
  HH.MM. Kalau pasien tetap membayarnya, uang masuk ke saldo pasien." The open order is not cancelled
  (Duitku has no cancel call we use); a late payment goes to saldo with the existing alert.
- The switch writes `patient_cash_chosen_at` and an activity log row with the staff name.
- "Bayar dengan saldo" uses the same paid path as the cashier (saldo lock, closed-day guard, 409 on a
  changed saldo), with a system actor ("Sistem (Saldo)"), and broadcasts `billing_updated` so the
  cashier card turns "Sudah lunas" without a reload. A closed accounting day refuses the tap.
- The cashier's "Pasien mengganti pembayaran" may also be used when saldo covers the bill and the
  patient has not tapped (patient at the counter): it then switches to "Tandai Lunas", note "Saldo".
- The server enforces the same rule: cashier mark-paid is refused (409) when no cash choice exists and
  something is left to pay, or while a VA/QRIS of that bill is still open.
- Bills confirmed before this ships and never printed: still shown at the first print (old trigger
  kept as a fallback), then they follow the same buttons.

## Not changing

Portal bill modal and its three choices, auto-lunas, double-payment-to-saldo handling, invoice
lines, closing, and the payment methods offered for bills (VA and QRIS, as live today).
