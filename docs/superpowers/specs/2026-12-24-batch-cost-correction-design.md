# Koreksi harga batch dan aturan input rupiah

**Status:** draft, menunggu persetujuan dr. Dibya (24 Desember 2026).

**Why:** pada 19 Des 2026 pembelian Ossovit (batch 292, faktur 126104984, 600 tablet) tersimpan dengan harga beli
Rp5,65, seharusnya sekitar Rp5.648. Harga batch disalin ke setiap `stock_movements.cost_price`, lalu ke
`obat_sales.cost_total` dan `obat_sales.profit`. Akibatnya HPP 234 tablet yang sudah keluar kurang Rp1.320.309,90,
laba terlalu tinggi sebesar itu, dan estimasi draft order Enseval kurang sekitar Rp3,39 juta. Tidak ada cara
mengoreksi harga batch selain lewat database. Enam batch lama lain juga berharga janggal (id 44, 102, 158, 178, 260, 146).

**Facts checked 24 Des 2026 (database produksi, read-only):**
- Batch 292: 1 movement `purchase`, 11 movement `sale`/`obat_sale` (196 tablet), 3 `sale`/`sunday_clinic_billing` (38 tablet),
  semuanya `cost_price = 5.65`. Sisa 366.
- `obat_sales.profit = total - cost_total` (routes/obat-sales.js, konfirmasi penjualan).
- Laporan inventori membaca `stock_movements.cost_price` langsung (InventoryService). Tagihan klinik tidak menyimpan total modal.
- 69 dari 294 batch punya harga pecahan (mis. 5647.90): harga satuan dari faktur sering tidak bulat.
- Form pembelian: `#purchase-cost-price` adalah `<input type="number">` (index-adminlte.html). Server hanya menolak harga <= 0.
- Persetujuan penyesuaian stok memakai `requireDoctorRole` (routes/drug-audit.js); pengajuannya memakai izin inventori.
- Backup sebelum pekerjaan ini: `/root/backups/pre-batch-cost-fix-20261224-085022.sql`.

## Goals
1. Harga batch yang salah bisa dikoreksi lewat aplikasi, dengan semua salinannya ikut benar dalam satu langkah.
2. Koreksi tidak bisa terjadi tanpa pemeriksa kedua dan tanpa jejak.
3. Salah ketik harga tertahan saat diketik, bukan ditemukan belakangan.

## Non-goals
- Tidak mengubah jumlah stok, harga jual, HET, `obat.default_cost_price`, tagihan pasien, atau draft order.
- Tidak membuat tombol "batalkan koreksi". Jejak disimpan lengkap; pembatalan = koreksi baru.
- Tidak mengubah field harga di Kelola Obat (harga jual, harga dasar, HET). Bisa menyusul dengan komponen yang sama.
- Tidak mengoreksi enam batch lama secara otomatis. Tiap batch dikoreksi lewat fitur ini setelah dicocokkan dengan faktur.

## Anti-goals
- Koreksi yang hanya mengubah sebagian (batch berubah, penjualan tidak): laporan saling bertentangan.
- Koma yang dibuang diam-diam: "5,7" menjadi "57" tanpa peringatan sama buruknya dengan masalah awal.

## Approaches
1. Langsung berlaku bagi pemilik izin pembelian: cepat, tetapi yang salah ketik juga yang mengubah laba, tanpa pemeriksa.
2. **Staf mengajukan, dokter menyetujui (dipilih dr. Dibya):** dua pasang mata, pola sama dengan penyesuaian stok.
3. Skrip sekali pakai untuk batch 292: paling sedikit kode, tetapi kasus berikutnya lewat database lagi.

## Design A: aturan angka rupiah (keputusan dr. Dibya: titik otomatis, koma dilarang)

Satu modul bersama `staff/public/scripts/rupiah-input.js`, dipakai di **Harga Beli/Unit** form pembelian dan di
**Harga benar** form koreksi.

1. Harga selalu **rupiah bulat**. Tidak ada pecahan. *(Keputusan saya, turunan dari "koma dilarang". Konsekuensi:
   harga satuan faktur yang pecahan dibulatkan, mis. Rp5.647,90 ditulis 5.648; total bisa berbeda dari faktur paling
   banyak Rp0,50 x jumlah.)*
2. Field bertipe teks dengan `inputmode="numeric"`, awalan "Rp". Hanya angka 0-9 yang masuk.
3. Titik ribuan muncul **otomatis** saat mengetik: `5648` tampil `5.648`, `1250000` tampil `1.250.000`. Posisi kursor dijaga.
4. Titik yang diketik pengguna diabaikan (titik diatur sistem). **Koma tidak pernah masuk**; menekan koma menampilkan
   peringatan di bawah field: "Tanpa koma. Tulis rupiah bulat, contoh 5648 menjadi Rp5.648." Karakter lain diabaikan.
5. Tempel (paste): "Rp", spasi, dan titik dibuang. Jika ada koma atau karakter lain, tempelan ditolak seluruhnya,
   field tidak berubah, peringatan yang sama muncul.
6. Tidak boleh nol di depan. Paling banyak 8 angka (batas kolom `decimal(10,2)`).
7. **Baca ulang** di bawah field, diperbarui tiap ketikan: "Rp5.648 per tablet x 600 = Rp3.388.800". Satuan dan jumlah
   dari form. Di form pembelian, ini menggantikan isi "Total Harga Beli".
8. Nilai dikirim ke server sebagai bilangan bulat.
9. **Server** (`POST /api/inventory/purchase` dan endpoint koreksi): `cost_price` harus bilangan bulat JSON 1..99.999.999.
   String, pecahan, nol, negatif ditolak 400: "Harga harus rupiah bulat tanpa koma." Semua pemanggil endpoint pembelian
   yang ada harus diperiksa dan disesuaikan.
10. **Peringatan harga janggal:** pembanding = harga pembelian terakhir obat itu (batch lain, `cost_price > 0`) dan
    `default_cost_price` (jika > 0). Jika harga baru lebih dari 5x atau kurang dari 1/5 salah satu pembanding, server
    menjawab 409 `PRICE_OUT_OF_RANGE` beserta pembandingnya. Klien menampilkan konfirmasi "Harga Rp6 jauh di bawah
    pembelian terakhir Rp5.648. Yakin?" dan baru mengirim ulang dengan `confirm_price: true`. Tanpa pembanding, tidak ada peringatan.
11. Harga lama yang pecahan tetap tampil apa adanya di layar baca (mis. Rp5.647,90). Aturan ini hanya untuk input.

## Design B: koreksi harga batch

**Alur.** Di daftar batch (halaman stok), tiap baris punya tombol "Koreksi harga" bagi pemilik izin `inventory.purchase`,
termasuk batch yang sudah habis. Form: harga sekarang (baca saja), harga benar (aturan A), alasan (wajib, 5-1000 karakter),
lalu **pratinjau dampak** dari server sebelum tombol "Ajukan koreksi" aktif. Pengajuan berstatus `pending`; satu batch
hanya boleh punya satu pengajuan `pending`. Dokter melihat daftar pengajuan di tempat yang sama dengan persetujuan
penyesuaian stok, dengan dampak terkini, lalu menyetujui atau menolak (catatan opsional). Pengaju bisa membatalkan
pengajuannya sendiri selama `pending` (tercatat sebagai `rejected` dengan catatan "dibatalkan pengaju").

**Dampak (dihitung server, satu fungsi untuk pratinjau dan penerapan).** Dengan `old` = harga batch saat ini:
- batch: `cost_price` old menjadi new;
- semua `stock_movements` dengan `batch_id` = batch itu **dan** `cost_price = old`, jenis apa pun: `cost_price` menjadi new;
- movement batch itu yang harganya bukan `old`: **tidak diubah**, tampil sebagai peringatan;
- tiap `obat_sales` yang dirujuk movement `sale`/`obat_sale` yang diubah: `delta = jumlah keluar x (new - old)`;
  `cost_total += delta`, `profit -= delta`. Penjualan dengan `cost_total` NULL tidak diubah dan tampil sebagai peringatan;
- catatan retur klinik yang menyimpan salinan harga per alokasi (`stock_allocations` JSON, services/sunday-clinic/billing-returns.js):
  alokasi dengan `batch_id` batch itu dan `cost_price = old` ikut menjadi new, masuk hitungan baris dan jejak. *(Keputusan saya, dari temuan peninjau.)*
- jika `obat.default_cost_price = old`: tidak diubah, tampil sebagai peringatan "harga dasar obat juga Rp...; perbaiki di Kelola Obat".

Pratinjau menampilkan: jumlah movement per jenis, jumlah unit keluar, jumlah penjualan obat, kenaikan/penurunan HPP,
perubahan laba, sisa stok yang ikut harga baru, dan peringatan.

**Penerapan (saat disetujui), satu transaksi:**
1. Kunci baris `obat` (urutan kunci sama dengan pengurangan stok penjualan), lalu baris batch `FOR UPDATE`.
2. Jika harga batch bukan lagi `old_cost` pengajuan: pengajuan ditolak otomatis ("harga batch sudah berubah").
3. Hitung ulang dampak. Permintaan setuju membawa sidik (hash daftar id baris + old + new) dari dampak yang dilihat dokter;
   jika berbeda (ada penjualan baru di sela waktu), jawab 409 `IMPACT_CHANGED` dengan dampak terbaru, pengajuan tetap `pending`.
4. Terapkan semua perubahan. Jumlah baris yang berubah harus sama dengan yang dihitung; jika tidak, rollback.
5. Simpan jejak: nilai sebelum dan sesudah tiap baris (batch, tiap movement, tiap penjualan), pemutus, waktu.
6. Commit, lalu kosongkan cache obat (seperti `recordPurchase`).

**Tabel baru `batch_cost_corrections`:** id, batch_id, obat_id, old_cost, new_cost, reason, status
(`pending`/`approved`/`rejected`), impact_at_request (JSON), applied (JSON sebelum/sesudah per baris), requested_by_id/name/at,
decided_by_id/name/at, decision_note. Migrasi di `staff/backend/migrations/`.

**Hak akses:** mengajukan dan membatalkan = `inventory.purchase`; melihat = `inventory.view`; menyetujui/menolak =
`requireDoctorRole`. Pengaju tidak bisa menyetujui pengajuannya sendiri kecuali ia dokter.

**Draft order:** tidak disentuh. Draft terbuka mengambil harga baru saat disimpan ulang (alur "analisis berubah" yang ada).

## Open (menunggu dr. Dibya)
1. Rupiah bulat (A1): harga terkecil di data Rp91 (Vit B12); pembulatan paling besar sekitar 0,5%. Alternatif: isi total baris faktur, sistem membagi.
2. `default_cost_price` yang sama dengan harga salah: peringatan saja (sekarang) atau ikut dikoreksi. `routes/analytics.js` menghitung HPP dari harga dasar, dan `recordPurchase` mengisi harga dasar dari pembelian pertama.

## Constraints
- Ikuti CLAUDE.md proyek: verifikasi nama fungsi di kode sebelum memakai, `getAuthToken()` untuk token, tanpa Co-Authored-By.
- Tidak ada perubahan data produksi di luar fitur. Batch 292 dikoreksi **lewat fitur** setelah harga dicocokkan dengan faktur.
- Rilis staf mengikuti proses rilis yang ada (versi staf, CI panel staf).

## Verification
- Uji unit (jest, `staff/backend/tests/unit/`): pemformat/pengurai rupiah (titik otomatis, koma ditolak, tempel), validasi server,
  peringatan harga janggal, fungsi dampak, penolakan saat sidik berubah, rollback saat jumlah baris tidak cocok.
- Skrip terisolasi seperti `verify-stock-ledger-isolated.js`: pembelian salah harga, penjualan, koreksi, lalu periksa
  batch, movement, `cost_total`, `profit`, dan laporan laba.
- Gladi di salinan database dari backup di atas: koreksi batch 292 ke 5648 harus mengubah tepat 1 batch, 15 movement,
  11 penjualan; HPP movement naik Rp1.320.309,90; `cost_total` 11 penjualan naik total Rp1.105.900,60 dan `profit` turun sama besar.

## Left to the builder
- Letak tepat tombol dan daftar pengajuan di UI yang ada, nama endpoint, bentuk JSON, nama file service.
- Cara menjaga posisi kursor saat pemformatan.
- Urutan rilis: aturan input (A) boleh rilis lebih dulu dari koreksi (B).
