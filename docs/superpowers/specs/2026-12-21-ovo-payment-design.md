# Bayar dengan OVO di portal pasien

**Status:** approved in chat, 21 December 2026.

**Why:** a patient on her phone cannot scan a QR shown on the same phone; she has to download it and
pick it from the gallery. A direct OVO button removes that step. (OVO can already pay our QRIS.)

**Facts checked 21 Dec 2026:** the production Duitku project offers `OV` (Get Payment Method, fee shown 0);
docs.duitku.com/api/id lists `OV` = "OVO (Support Void)", expiry default 10, maximum 1440 minutes, paid on the page behind
`paymentUrl`. The real fee and the page after "bayar" are not verified.

## Approaches
1. **`OV` with a redirect to Duitku's page (picked):** same request, callback and reconciliation as VA/QRIS.
2. OVO H2H (push to the OVO app, phone number typed in the portal): smoother, but a separate integration.
3. QRIS only (today): nothing to build, but a download step on the patient's own phone.

## Design
- Method `ovo` = `{ code: 'OV', type: 'ewallet', label: 'OVO' }`. Offered for prepay packages, premium packages and
  Klinik Privat bills (main and additional). **Not** for "Isi saldo" (its fee preview assumes a flat fee).
- Order expiry 60 minutes, like QRIS. The clinic bears the fee, like QRIS.
- The order sent to the portal carries `payment_url` only for a pending e-wallet order and only when it is https.
  The payment screen shows "Bayar dengan OVO" (same tab) and keeps polling; Duitku sends the patient back to the same page.
- An OVO transaction without `paymentUrl` is a gateway failure (the order is closed, nothing to pay stays open).
- Paid status still comes only from the callback plus Check Transaction. No migration.
- **Off by default:** `DUITKU_OVO_LIVE=true` opens it; `DUITKU_OVO_PATIENTS` (comma-separated ids, empty = everyone)
  is the pilot list. `DUITKU_DISABLED_METHODS=ovo` also hides it. A caller without a patient id sees OVO only without a pilot list.
- Staff card: note and labels say "OVO", never "Virtual Account OVO".
