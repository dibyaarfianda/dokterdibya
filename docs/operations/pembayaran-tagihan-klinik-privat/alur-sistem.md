# Alur Sistem: Tagihan Klinik Privat dibayar dari Portal Pasien

Dokumen teknis untuk tim. Desain: `docs/superpowers/specs/2026-12-10-clinic-bill-portal-after-invoice-design.md`. Panduan pengguna: `panduan-pasien.md`, `panduan-staff.md`.

Status: **desain disetujui 10 Des 2026, belum dibangun.** Bagian yang sudah ada di produksi ditandai *(sudah ada)*.

---

## 1. Urutan kejadian

```
STAFF PANEL                       BACKEND                                  PORTAL PASIEN
───────────                       ───────                                  ─────────────
Tagihan draft
  │ Konfirmasi ────────────────▶ status = confirmed
  │                              (tidak ada notifikasi)                   "Tagihan sedang disiapkan"
  │ Cetak invoice (pertama) ───▶ portal_shown_at = NOW()  (sekali)
  │                              notifikasi pop up + push ──────────────▶ "Tagihan Klinik Privat dr. Dibya"
  │                                                                          │ tap
  │                                                                          ▼
  │                                                                       Modal rincian (= invoice)
  │                                                                          │ Bayar
  │                                                                          ▼
  │                                                                       Pilih: VA │ QRIS │ Tunai
  │
  │                              ┌── VA/QRIS: payment_orders (pending) ◀── pilih bank / QRIS
  │                              │   Duitku → nomor VA / qr_string ─────▶ nomor VA + Salin + langkah
  │  kartu: "Pasien sedang       │                                         / QR + Unduh QRIS
  │   membayar online…" + QR ◀───┤
  │                              │   callback V2 → Check Transaction
  │                              │   → ledger saldo 'tagihan' (live)
  │                              │   → ClinicBillAutoPay: lunas otomatis,
  │  "Lunas otomatis…" ◀─────────┘     payment_method = 'online' ───────▶ "Tagihan sudah lunas"
  │
  │                              ┌── Tunai: patient_cash_chosen_at = NOW() ◀── pilih Tunai
  │  "Pasien memilih bayar       │
  │   tunai (10.42)" ◀───────────┘
  │ Tandai Lunas ──────────────▶ status = paid, payment_method = 'cash'
  │                              (saldo dipotong dulu, sisa tunai) ─────▶ Riwayat: "Lunas · Tunai"
```

## 2. Aturan

| Aturan | Isi |
|---|---|
| Kapan tagihan terlihat pasien | `status = 'paid'`, atau `status IN ('confirmed','cancelled')` dan `portal_shown_at IS NOT NULL` |
| Kapan notifikasi dikirim | Cetak invoice pertama (tagihan utama dan tambahan), dan setujui-perubahan pada tagihan yang sudah tampil. Konfirmasi tidak lagi mengirim notifikasi |
| Siapa yang boleh bayar online | Semua pasien (`CLINIC_BILL_PAY_LIVE=true`, tanpa `CLINIC_BILL_PAY_PATIENTS`) |
| Kapan VA/QRIS tidak ditawarkan | Saldo menutup seluruh tagihan, sisa di bawah Rp10.000, ada perubahan tertunda, hari sudah closing, atau ada pembayaran tagihan lain yang masih terbuka. Pilihan tunai selalu ada |
| Masa berlaku | VA 180 menit, QRIS 60 menit |
| Satu pembayaran terbuka per tagihan | Order yang masih terbuka dipakai ulang. Pembayaran tagihan lain yang terbuka memberi 409 |
| Pilihan tunai | Hanya tanda untuk kasir. Tidak mengubah status. Hilang kalau pasien membuat pembayaran online sesudahnya |
| Kasir | Tidak memilih cara bayar. Tandai Lunas tagihan utama menulis `payment_method = 'cash'` |
| QR di invoice | Hanya pada cetak ulang selama QRIS pasien masih terbuka (belum kedaluwarsa, belum dibayar) |
| Invoice di portal | Dibuat dari data terbaru (status saat ini), tanpa QR, tidak mengubah `invoice_url` / `printed_at` |

## 3. Data

| Tabel | Kolom baru | Arti |
|---|---|---|
| `sunday_clinic_billings` | `portal_shown_at DATETIME NULL` | Waktu tagihan pertama kali dikirim ke portal |
| `sunday_clinic_billings` | `patient_cash_chosen_at DATETIME NULL` | Waktu pasien memilih tunai |
| `sunday_clinic_billings` | `payment_method VARCHAR(20) NULL` | `cash` atau `online`. NULL untuk tagihan lama |
| `sunday_clinic_additional_billings` | `portal_shown_at`, `patient_cash_chosen_at` | Sama seperti di atas |

Migrasi `migrations/20261210_clinic_bill_portal_shown.sql` mengisi `portal_shown_at` untuk semua tagihan confirmed/paid/cancelled yang sudah ada, supaya tidak ada tagihan yang hilang dari portal.

## 4. Endpoint pasien (baru)

| Method | Path | Fungsi |
|---|---|---|
| POST | `/api/patient/checkup-prepay/bill/:mrId/cash` | Pasien memilih tunai |
| POST | `/api/patient/checkup-prepay/bill/:mrId/additional/:id/cash` | Sama, untuk tagihan tambahan |
| GET | `/api/patient/visits/:mrId/invoice` | `{downloadUrl, filename}` invoice terbaru |
| GET | `/api/patient/visits/:mrId/additional/:id/invoice` | Sama, untuk tagihan tambahan |

Semua endpoint di atas harus masuk whitelist `security/patientRouteAccess.js`. ID pasien hanya diambil dari token.

Endpoint yang sudah ada *(sudah ada)*: `GET/POST /api/patient/checkup-prepay/bill/:mrId(/checkout)`, `.../additional/:id(/checkout)`, `GET /api/patient/visits`, `GET /api/patient/visits/:mrId/bill`.

## 5. Pemantauan setelah live

- Pembayaran pertama: pastikan `payment_orders` (kind `clinic_bill`), event `callback_received` versi 2 dan `paid`, baris ledger `tagihan`, tagihan lunas otomatis, dan baris closing.
- Log: `[clinic-bill-autopay]` (gagal lunas otomatis, uang tetap jadi saldo), `[DuitkuWebhook] Rejected callback`.
- Rollback ke uji terbatas: set `CLINIC_BILL_PAY_PATIENTS=P2026669`, lalu `pm2 reload ... --update-env`.
