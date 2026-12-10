# Portal Riwayat Kunjungan Cleanup — Design

Date: 2026-12-10. Decisions by Boss in chat (all four "Recommended" options).

## Why

Live test on 10 Dec 2026 (Test Pasien, DRD1780) showed:
1. A walk-in booking dated 08-12 with status `confirmed` still shows in "Jadwal Mendatang" on 10-12.
2. Old dr. Dibya logos are still used in the patient portal, which is now SISIwanita.
3. The visit card repeats itself ("Ketuk untuk melihat tagihan" + "Lihat Invoice"), and an invoice covers only one bill, with no LUNAS mark.
4. Riwayat Kunjungan still uses the legacy markup restyled by `patient-tool-retrofit.js`, unlike the native pages (Bayar, Saldo Saya).

## 1. Past bookings become "Tidak hadir"

**Today:** "upcoming" = status `confirmed|pending|pending_confirmation`. The date is never checked (`riwayat-kunjungan.html:551`). The only cron (`appointmentScheduler.js`, 14:00) cancels `pending_confirmation` of today. Walk-ins (always `confirmed`) never age out. `no_show` exists but is set only by staff.

**Design:**
- **Nightly job** (00:30 WIB, in `appointmentScheduler.js`): set `status = 'no_show'` on `sunday_appointments` rows when all of these hold:
  - `appointment_date < CURDATE()`
  - `status IN ('confirmed','pending')`
  - no `sunday_clinic_records` row with `appointment_id = id`
  - no `sunday_clinic_records` row for the same patient on that date
- The job sends **no patient notification**.
- The job logs a count.
- Staff can still change the status (the `no_show` → `confirmed` re-activation rule already exists).
- The first run also handles older rows.
- **Safety, verified in code:**
  - Closing only counts appointments that have a visit record, so rows without a record never touch a closing fingerprint.
  - Payroll counts `no_show` like `confirmed` (`HELD_APPOINTMENT_STATUSES`).
  - Slot and one-booking-per-date rules already treat `no_show` as inactive.
- **Portal:**
  - "Jadwal Mendatang" / "Akan Datang" require `appointment_date >= today` (WIB), as a guard even before the job runs.
  - `no_show` shows in "Riwayat Selesai" as a grey "Tidak hadir" badge (`statusMap`).
- **Out of scope:** WhatsApp reminders and the staff panel views.

## 2. SISIwanita logo everywhere in the patient portal

Replace every dr. Dibya logo under `public/` (patient portal only; the staff panel is unchanged):

| Use | Now | New |
|---|---|---|
| favicon / apple-touch-icon (~17 pages, file `logo-dokter-dibya.png` does not even exist) | Dibya | `/images/pwa-icons/sw2v8-any-192x192.png` |
| Visible logos (index, index2, identitas-awal, shared-document, register, set-password, verify-email, app-ui-preview, konfirmasi-hadir) | Dibya images | `images/bg/sisiwanita.svg` wordmark on light backgrounds, `images/swlogowhite.svg` on dark; plain text "SISIwanita" where an image does not fit |
| Push / notification icons (`antrian.html`, `vitamin-notifications.js`, `sw.js` precache) | Dibya | `sw2v8-any-192x192.png` |
| Visit card location logo, Klinik Privat (`constants/visitLocations.js`) | `dibyablacklogo.svg` | none: text badge "Klinik Privat" only. Hospital logos (Melinda, Gambiran, Bhayangkara) stay. |

A test fails if any `public/**/*.html|js|webmanifest` references a Dibya logo file again.

## 3. One invoice per visit, with a LUNAS stamp

**Card (Riwayat Kunjungan, Klinik Privat visit):**
- Remove "Ketuk untuk melihat tagihan". The card itself is no longer tappable.
- **"Lihat Invoice"**: one PDF for the whole visit. Shown when the visit has at least one portal-visible bill (paid, or confirmed + shown).
- **"Bayar tagihan"**: shown only while a bill is confirmed and unpaid. It opens the existing bill modal for the first unpaid bill (main first, then additional by number).
- Deep links `?tagihan=<mr>[&tambahan=<id>]` keep opening the bill modal.
- `?mr=<mr>` scrolls to that visit's card (the bill sheet is removed).

**PDF (`GET /api/patient/visits/:mrId/invoice`, now combined):**
- Sections:
  - main bill, then each additional bill (T01, T02…); cancelled and not-yet-shown bills are left out
  - each section has its items, total, saldo used, payment label and paid time
  - a grand total at the end
- A section whose bill is `paid` gets a red rotated **LUNAS** stamp. An unpaid section shows "Belum dibayar" (no stamp).
- Read-only as today: it never writes `invoice_url` or `printed_at`. It is cached per visit and keyed on bills, items, saldo and WIB day.
- `GET /:mrId/additional/:id/invoice` stays for old links and returns the combined PDF too.

**Cashier invoice** (`pdf-generator.generateInvoice`, staff print): also gets the LUNAS stamp when that bill is `paid` (a reprint after payment). Unpaid prints are unchanged.

## 4. Riwayat Kunjungan on the native shell

Rebuild `public/riwayat-kunjungan.html` on the same shell as `saldo-saya.html` / `bayar-estimasi.html`:
- native `#home-topbar` + `#home-bottom-nav`, `data-trial-nav`
- no `legacy-tool-retrofit`, no `.nav-bar`
- hero: big title "Kunjungan saya.", one-line note, right button "Booking" → `/booking-klinik.html`
- filter tabs (Semua / Akan Datang / Selesai) and the card lists keep their data and behaviour (except section 3)
- the pinch-zoom lock stays

## Versions and deploy

- Patient cache bump (new `YYYYMMDD…` everywhere under `public/`).
- Backend reload (job, invoice, visit location).
- No staff asset bump unless the cashier PDF change needs it (backend only, so not needed).
- No migration.

## Left to the builder

- Exact copy of the hero note and the stamp styling.
- PDF page size for long visits: A6 per section may overflow, so use A5 or let the content flow across pages.
