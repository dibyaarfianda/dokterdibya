# Sediaan Obat (17 Desember 2026)

## Why
Semua obat tercatat `pcs` karena form Kelola Obat selalu mengirim `pcs`. Stok Opname, Order Obat, Estimasi Biaya dan Template Resep membaca satuan ini, jadi labelnya harus menyebut apa yang dihitung sebagai 1 stok.

## Decision (user, 17 Dec 2026)
- Pakai kolom `obat.unit` yang sudah ada; tidak ada kolom baru.
- Daftar tetap: tablet, kaplet, kapsul, sachet, strip, botol, tube, ampul, vial, kolf, ovula, suppositoria, patch, syringe, box, unit. "unit" = cadangan.
- Sediaan = satuan hitung stok, bukan kemasan beli. Angka stok tidak diubah.
- Diane-35 = box (isi 21; stok dan harga memang per box). Constuloz sachet, Erysanbe kapsul, Ondavell tablet, Vosea tablet, Oestrogel tube.

## Approaches
- A (dipilih): kolom `unit` + daftar tetap; semua halaman yang sudah membaca `unit` ikut benar.
- B: kolom `sediaan` terpisah dari `unit`; dua konsep yang mirip, semua pembaca harus diubah. Ditolak.

## Rules
- Form Kelola Obat: pilihan "Sediaan" wajib, tidak lagi memaksa `pcs`.
- API: `unit` opsional; kalau dikirim harus ada di daftar (400). POST tanpa unit = `unit`; PUT tanpa unit = tetap.
- Migrasi: 52 obat aktif diisi sesuai keputusan; nonaktif diisi hanya bila namanya menyebut bentuknya (Inj., Kaps, Ovula, Cream/Salep, Syr), sisanya `unit`. Default kolom jadi `unit`.

## Not in scope
- Isi per kemasan (Order Obat), min_stock yang juga dipaksa 10 oleh form.
