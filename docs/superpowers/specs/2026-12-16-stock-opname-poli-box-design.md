# Stok Opname (Audit Obat Tahap 2) + Kotak Poli Melinda

Tanggal: 2026-12-16
Status: pendekatan disetujui dokter di percakapan ("oke kerjakan"); rincian bertanda **[keputusan penulis]** menunggu persetujuan atas dokumen ini.

Dokumen induk: `docs/superpowers/specs/2026-11-06-audit-obat-anti-kebocoran-design.md` (disebut "spec induk"). Dokumen ini **tidak mengulang** isi tahap 2 di spec induk; ia menetapkan apa yang dibangun sekarang, apa yang berubah dari spec induk, dan bagian baru (Kotak Poli Melinda).

## 1. Latar belakang dan tujuan

Kejadian 13 Desember 2026: stok sistem Rinofer Chew 100, fisik 50. Sebanyak 50 pcs diduga diambil rawat inap RSIA Melinda tanpa dicatat. Selama ini hanya satu orang (asisten apoteker) yang menerima, menyimpan, mengeluarkan, mencatat dan menghitung obat. Dokter juga meresepkan dan memakai obat miliknya di Poli Rawat Jalan Melinda (Senin, Kamis, Jumat mulai 18.30), dari stok yang sama dengan Private Clinic.

Tujuan:
1. Selisih fisik vs sistem diketahui paling lambat dalam satu minggu, bukan saat obat habis.
2. Pemakaian di Poli Melinda diperiksa pada malam yang sama, terpisah dari Private Clinic.
3. Pengambilan oleh Melinda punya catatan sendiri, tidak tercampur dengan "Hilang", dan pemakaian poli terpisah dari pengambilan rawat inap.
4. Tidak ada selisih yang mengubah stok tanpa keputusan dokter (sudah berlaku sejak tahap 1).

Bukan tujuan (tetap di luar cakupan): stok per lokasi di sistem, menyembunyikan angka stok dari staf di halaman lain, faktur PBF, aturan R1–R8 (tahap 3 spec induk), ekspor.

Yang dianggap gagal walau "berfungsi": layar hitung yang membocorkan angka sistem; selisih opname yang disetujui padahal sebabnya tagihan belum lunas; cek kotak poli yang bisa dikirim sebelum penjualan malam itu dikonfirmasi.

## 2. Pendekatan

| Pendekatan | Isi | Untung / rugi |
|---|---|---|
| A. Lanjutkan spec induk + tambahan (dipilih) | Tahap 2 spec induk apa adanya, ditambah peringatan tagihan belum lunas, dua alasan penyesuaian khusus Melinda, dan pemeriksaan kotak poli sebagai modul terpisah | Memakai rancangan yang sudah disetujui dan fondasi tahap 1; kotak poli tidak mengubah model stok |
| B. Stok per lokasi (utama + kotak poli) dengan mutasi pindah | Setiap obat punya dua angka stok | Paling teliti, tetapi mengubah semua jalur stok dan pembayaran; spec induk sudah memutuskan satu angka stok |
| C. Prosedur kertas saja | Tanpa perubahan sistem | Sudah berjalan sementara; tidak memberi jejak, tidak ada hitung buta, tidak ada pengingat |

Dipilih A. Kotak poli diperlakukan sebagai **pemeriksaan pemakaian**, bukan lokasi stok: sistem tetap menyimpan satu angka stok per obat (stok utama + isi kotak).

Pekerjaan dibagi dua rilis, masing-masing commit, migrasi dan deploy sendiri:
- **Bagian 1**: Stok Opname (tahap 2 spec induk + tambahan di bagian 4).
- **Bagian 2**: Kotak Poli Melinda (bagian 5), dibangun setelah Bagian 1 live.

## 3. Kondisi kode saat ini (dibaca 2026-12-16, main `d630c5601`, staf `v574`)

- `StockLedgerService` (`staff/backend/services/StockLedgerService.js`): `lockObatRow`, `recordPurchase`, `deductStockFIFO`, `applyAdjustmentInTransaction`, `planAdjustmentAllocation`, `effectiveUnitCost`, `ADJUSTMENT_REASON_CATEGORIES`.
- `StockAdjustmentRequestService`: `createAdjustmentRequest` menolak kategori `opname` untuk pengajuan manual dan selalu menulis `source = 'manual'`; `approveAdjustmentRequest`, `rejectAdjustmentRequest`, `listAdjustmentRequests`.
- Tabel `stock_adjustment_requests` sudah punya `source ENUM('manual','opname')` dan `opname_item_id` (migrasi `20261106_stock_adjustment_requests.sql`).
- `DrugAuditReconciliationService.getReconciliation` mengembalikan `baseline: null` dan `expected_stock: null` (belum ada baseline).
- Rute dokter `/api/drug-audit/*` (`routes/drug-audit.js`): `verifyToken` + `requireDoctorRole`. Halaman: `fragments/pages/content-drug-audit.html` + `scripts/pages/drug-audit-page.js`, tab Persetujuan dan Rekonsiliasi.
- Izin `drug_audit.view`, `drug_audit.approve` ada di `NON_DELEGABLE_ACCOUNT_PERMISSIONS` (`middleware/auth.js`).
- Stok Private Clinic dipotong saat tagihan **lunas**; penjualan RS (`obat_sales`) dipotong saat **dikonfirmasi** dan menyimpan `confirmed_at`, `hospital_source`, `is_test`.
- Status tagihan: `sunday_clinic_billings.status` dan `sunday_clinic_additional_billings.status` = `draft | confirmed | paid | cancelled`. Item obat: `item_type = 'obat'`; cara mendapatkan `obat_id` item tagihan utama ada di `services/sunday-clinic/billing.js` (sekitar baris 1030–1045) dan untuk tagihan tambahan sekitar baris 2130.
- Halaman lama "Stok Opname" (`#admin-page`, `showStokOpnamePage`) memuat `stok-opname.js` yang tidak ada, dan tidak punya item menu. Itu kode mati.
- `staff/public/index-adminlte.html` berukuran 318.408 byte; tes `FrontendModularizationStage2Wave4` membatasi < 315.000 (sudah gagal sebelum pekerjaan ini). **Jangan menambah markup ke file itu**; menu dan halaman baru lewat modul JS dan fragment.
- `node-cron` dipakai dengan `{ timezone: 'Asia/Jakarta' }` di `services/appointmentScheduler.js`.

## 4. Bagian 1 — Stok Opname

### 4.1 Yang dibangun persis seperti spec induk

Spec induk bagian 4.3 (aturan kunci saat menyimpan hitungan), 5.2, 5.3, 6.1 (rekonsiliasi dengan baseline), 6.3, 7.1–7.5, 8 (aksi **Hitung ulang**), 9.1 (izin `stock_opname.count`, pembagian endpoint dokter/staf), 9.2 (menu), 10 (tab **Opname** dan **Kartu Stok**), 12 (pengujian yang menyangkut tahap 2).

Ringkasnya:
- Tiga jenis sesi: cek acak mingguan (`spot`, 12 obat, hari acak, dibuat cron), hitung penuh (`full`, dibuka dokter), cek dokter (`doctor`, rahasia).
- Layar hitung tanpa angka sistem; tersimpan per obat; kirim setelah semua terisi.
- Saat dikirim, tiap selisih menjadi pengajuan `source = 'opname'`, `reason_category = 'opname'`, dan masuk antrean Persetujuan.
- Baseline hanya ditetapkan dokter dari sesi `full` yang sudah `closed`.

### 4.2 Perubahan dan tambahan terhadap spec induk

**a. Peringatan tagihan belum lunas (baru).**
Saat sebuah item opname disimpan, server juga mencatat pada item itu, dalam transaksi yang sama:
- `pending_bill_qty`: jumlah obat itu pada tagihan Private Clinic (utama dan tambahan) berstatus `confirmed` (belum lunas, tidak dibatalkan) yang dikonfirmasi dalam **14 hari terakhir** (`confirmed_at`). Tagihan lebih lama tidak dihitung, supaya tagihan terbengkalai tidak membuat semua selisih tampak wajar. Batas 14 hari adalah konstanta. **[keputusan penulis]**
- `pending_bill_count`: banyaknya tagihan tersebut.
- `draft_sale_qty`: jumlah obat itu pada `obat_sales` berstatus `draft`.

Tiga kolom ini ditambahkan ke `stock_opname_items` (lihat 4.3). Nilainya **tidak** mengubah `quantity_delta`; selisih tetap `counted_qty − system_qty_at_count`. Nilainya hanya ditampilkan ke dokter:
- di hasil sesi (tab Opname), dan
- di baris antrean Persetujuan untuk pengajuan `source = 'opname'`: "Ada 2 tagihan belum lunas berisi obat ini (15 pcs). Selisih bisa berasal dari sana."

Jika `quantity_delta < 0` dan `|quantity_delta| ≤ pending_bill_qty + draft_sale_qty`, baris diberi tanda kuning "Kemungkinan belum ditagih lunas". Tidak ada penolakan otomatis. **[keputusan penulis]**

Nilai-nilai ini tidak pernah dikirim ke endpoint penghitung.

**b. Dua alasan penyesuaian baru.**
Pengambilan oleh Melinda punya dua arti yang tidak boleh tercampur, jadi dibuat dua kategori: **[keputusan penulis]**

| Kategori | Label | Arti | Dihitung oleh cek kotak poli |
|---|---|---|---|
| `dipakai_poli_melinda` | "Dipakai di Poli Melinda" | Obat dari kotak poli yang dipakai dokter tanpa dijual | Ya |
| `dipinjam_melinda` | "Diambil / dipinjam rawat inap Melinda" | Obat dari stok utama yang diambil rawat inap (kasus 13 Desember) | Tidak |

- Keduanya ditambahkan di akhir ENUM `stock_adjustment_requests.reason_category` dan ke `ADJUSTMENT_REASON_CATEGORIES`.
- Tersedia di form Ajukan Penyesuaian (Kelola Obat). `dipakai_poli_melinda` hanya arah Kurangi. `dipinjam_melinda` arah Kurangi dan Tambah (Tambah = barang dikembalikan). Catatan tetap wajib.
- Label ditambahkan ke `CATEGORY_LABELS` halaman audit.

**c. Menu staf.**
Nama menu: **Stok Opname** (`nav-stock-opname`), tampil bagi pemilik izin `stock_opname.count`. Karena batas ukuran `index-adminlte.html`, item menu disisipkan oleh modul shell baru (pola modul `scripts/shell/*.js` yang dimuat dari `shell/bootstrap.js`), dan halamannya berupa fragment + modul halaman yang didaftarkan di `shell/page-descriptors.js` dan `shell/feature-loader.js`. Kode mati halaman lama (`#admin-page`, `showStokOpnamePage`) tidak disentuh. **[keputusan penulis]**

**d. Penghitung.**
Izin `stock_opname.count` diberikan ke akun asisten apoteker lewat Kelola Akses setelah deploy (langkah manual dokter, dicatat di catatan rilis). Dokter selalu boleh menghitung sesi apa pun lewat rute dokter. Ini menggantikan spec induk 9.1 yang membatasi dokter hanya pada sesi `doctor_only`. Sistem tidak memaksa penghitung berbeda dari pencatat; pengimbangnya adalah cek dokter (spec induk). Sesi menyimpan `counted_by_is_doctor`; "hitungan staf" pada spec induk 6.3 berarti sesi yang dikirim dengan `counted_by_is_doctor = 0`, apa pun `kind`-nya.

**e. Pengajuan opname yang bertumpuk (baru).**
Selisih diterapkan sebagai delta, jadi dua pengajuan opname `pending` untuk obat yang sama akan mengurangi stok dua kali bila keduanya disetujui. Aturan: **[keputusan penulis]**
- Saat sesi dikirim, untuk tiap obat yang dihitung di sesi itu (dengan atau tanpa selisih), semua pengajuan `pending` ber-`source = 'opname'` untuk obat itu ditolak otomatis dalam transaksi yang sama, dengan `decided_by_name = 'Sistem'` dan `decision_note = 'Digantikan hitungan sesi #<id>'`. Hitungan terbaru selalu yang berlaku.
- Pengajuan `pending` ber-`source = 'manual'` tidak disentuh. Di antrean Persetujuan, baris yang obatnya punya pengajuan `pending` lain diberi tanda "Ada pengajuan lain untuk obat ini".
- Sesi asal pengajuan yang tergantikan mengikuti aturan `closed` biasa (semua pengajuannya sudah diputuskan).

**f. Hitung ulang (memperjelas spec induk 7.5 dan 8).**
"Hitung ulang" adalah aksi pada pengajuan `pending` ber-`source = 'opname'`: pengajuan itu ditolak dengan catatan "Hitung ulang diminta" dan sesi kecil dibuat untuk obat itu (`selection_reason = recount`; dokter memilih dihitung staf atau dihitung sendiri). Hasil hitung ulang menjadi pengajuan baru bila masih ada selisih.

**g. Hal yang sengaja tidak diubah dari spec induk:** jumlah 12 obat, komposisi 4 berisiko + 8 acak, hari acak Senin–Sabtu, batas akhir hari berikutnya, cek dokter 5 obat, jendela 14 hari. Kumpulan "berisiko" pada tahap ini hanya memakai dua sumber pertama (selisih opname 90 hari, 10 obat keluar terbanyak 30 hari); sumber ketiga (temuan aturan) menyusul di tahap 3.

### 4.3 Migrasi Bagian 1

Satu file `staff/backend/migrations/20261216_stock_opname.sql` (hanya lewat migrasi; tidak ada `CREATE TABLE` saat runtime):
1. `stock_opname_sessions` — kolom spec induk 5.2, ditambah `counted_by_is_doctor TINYINT NOT NULL DEFAULT 0` dan `updated_at TIMESTAMP ... ON UPDATE CURRENT_TIMESTAMP` (dipakai titik merah menu: sesi `spot` dibuat Senin tetapi baru terbuka di hari acak).
2. `stock_opname_items` — kolom persis spec induk 5.3, ditambah `pending_bill_qty INT NOT NULL DEFAULT 0`, `pending_bill_count INT NOT NULL DEFAULT 0`, `draft_sale_qty INT NOT NULL DEFAULT 0`.
3. `ALTER TABLE stock_adjustment_requests MODIFY reason_category ENUM('rusak','pecah','kedaluwarsa','hilang','salah_hitung','opname','lainnya','dipakai_poli_melinda','dipinjam_melinda') NOT NULL`.

Tabel `stock_movements`, `obat`, `obat_batches` tidak diubah.

### 4.4 Titik merah menu

- `nav-drug-audit`: tambah sumber `stock_opname_sessions` (kolom `submitted_at`) di `config/menu-activity-sources.js`.
- Pemetaan `nav-stock-opname` → `stock_opname.count` tetap didaftarkan di `config/accessControlRegistry.js` (seperti `nav-drug-audit`), walau item menunya disisipkan modul shell. Izin `stock_opname.count` belum ada di `config/accessControlCatalog.js` dan harus ditambahkan.
- `nav-stock-opname`: sumber `stock_opname_sessions` dengan `doctor_only = 0 AND status = 'open'`, kolom `updated_at` (hanya sesi yang sedang bisa dihitung staf; sesi yang kemudian dikirim atau selesai tidak menyalakan titik, karena hitungan buta).
- Tes `StaffMenuBadges.test.js` mengharuskan setiap menu punya sumber.

## 5. Bagian 2 — Kotak Poli Melinda

### 5.1 Cara kerja

1. Dokter menetapkan **daftar isi tetap** kotak poli: obat dan jumlahnya (contoh: Rinofer Chew 60).
2. Selama poli, semua obat yang diresepkan atau dipakai diambil hanya dari kotak.
3. Setiap malam poli, sistem membuka **Cek Kotak Poli**. Penghitung mengisi **sisa** tiap obat di kotak.
4. Sistem menghitung:
   - keluar dari kotak = isi tetap − sisa
   - tercatat = penjualan RSIA Melinda yang dikonfirmasi malam itu + pengajuan `dipakai_poli_melinda` malam itu
   - **selisih kotak** = keluar dari kotak − tercatat
5. Penghitung mengisi ulang kotak dari stok utama sampai isi tetap, lalu mencentang "Kotak sudah diisi ulang". Isi ulang tidak dicatat sebagai mutasi (stok sistem tidak berubah).
6. Dokter melihat hasilnya di Audit Obat keesokan harinya.

Cek kotak **tidak** membuat pengajuan penyesuaian dan tidak mengubah stok. Koreksi stok tetap hanya lewat opname (Bagian 1) atau pengajuan manual. Alasannya: cek kotak hanya melihat sebagian stok.

### 5.2 Aturan

- **Jadwal:** cron `Asia/Jakarta` membuat cek untuk hari Senin, Kamis, Jumat pada 18.30. Hari dan jam disimpan sebagai konstanta di satu file (`constants/poliBox.js`). Satu cek per tanggal poli (`poli_date` UNIQUE); pembuatan aman bila dijalankan beberapa proses. **[keputusan penulis]**
- **Tanpa daftar isi aktif, cron tidak membuat cek.**
- **Batas waktu:** cek yang belum dikirim sampai pukul 12.00 hari berikutnya menjadi `missed` (cron 15 menit yang sama dengan opname). **[keputusan penulis]**
- **Libur / poli tambahan:** dokter dapat membatalkan cek satu tanggal (`cancelled`, catatan wajib) dan membuat cek di luar jadwal ("Buat cek kotak sekarang").
- **Jendela pencatatan:** dari `window_start` sampai saat cek dikirim. `window_start` = `submitted_at` cek terakhir yang berstatus `submitted` (saat itu kotak terakhir diketahui penuh). Dengan begitu cek setelah cek yang terlewat atau dibatalkan tetap benar: pemakaian beberapa malam dibandingkan dengan pencatatan beberapa malam. **[keputusan penulis]**
- **Cek pertama** (belum ada cek `submitted`) tidak punya pembanding: hasilnya ditandai "Cek awal, tidak dibandingkan" dan hanya dipakai untuk mengisi kotak sampai isi tetap.
- **Per obat tidak dibandingkan** bila obat itu baru masuk daftar atau `par_qty`-nya berbeda dari cek `submitted` sebelumnya; ditandai "Isi tetap berubah".
- **Tercatat** dihitung saat cek dikirim dan disimpan sebagai snapshot per obat:
  - `SUM(obat_sale_items.quantity)` untuk `obat_sales.hospital_source = 'rsia_melinda'`, `is_test = 0`, `status IN ('confirmed','payment_pending','paid')`, `confirmed_at` di dalam jendela; ditambah
  - `SUM(-quantity_delta)` pengajuan `reason_category = 'dipakai_poli_melinda'`, `quantity_delta < 0`, `status IN ('pending','approved')`, `requested_at` di dalam jendela.
- **Kirim ditolak** (409) selama masih ada `obat_sales` berstatus `draft` dengan `hospital_source = 'rsia_melinda'` yang dibuat di dalam jendela (kecuali nama pasien `tes`/`test`, yang oleh sistem dianggap uji coba). Pesan: "Masih ada N penjualan RSIA Melinda yang belum dikonfirmasi. Konfirmasi atau hapus dulu." Layar hitung hanya menampilkan jumlah N, tanpa isi penjualan.
- Kirim juga mensyaratkan semua obat terisi dan centang "Kotak sudah diisi ulang".
- Sisa boleh lebih besar dari isi tetap (keluar dari kotak negatif); nilainya tetap disimpan dan ditandai.
- Isi tetap disalin ke tiap cek saat cek dibuat (`par_qty` per item), sehingga perubahan daftar tidak mengubah cek lama.
- Layar hitung menampilkan nama, satuan dan isi tetap; **tidak** menampilkan angka tercatat maupun selisih. Kelemahan yang diterima: penghitung dapat melihat penjualan di halaman lain; pengimbangnya cek dokter atas kotak (dokter dapat mengisi cek sendiri lewat rute dokter).
- **Tanda hasil per obat:** selisih kotak > 0 = merah "Keluar tidak tercatat"; < 0 = kuning "Tercatat lebih banyak dari yang keluar dari kotak" (obat diambil dari stok utama, atau kotak tidak diisi ulang sebelumnya); 0 = cocok.
- Dokter menandai cek **Sudah diperiksa** dengan catatan.

### 5.3 Data (migrasi `20261216_poli_box.sql`, dirilis bersama Bagian 2)

`poli_box_items`
| Kolom | Keterangan |
|---|---|
| `id` | PK |
| `obat_id` | UNIQUE |
| `par_qty` | INT > 0 |
| `is_active` | TINYINT, default 1 |
| `updated_by_id`, `updated_by_name`, `created_at`, `updated_at` | jejak |

`poli_box_checks`
| Kolom | Keterangan |
|---|---|
| `id` | PK |
| `poli_date` | DATE, UNIQUE. Cek di luar jadwal memakai tanggal hari itu. Jika tanggal itu sudah punya cek: yang `cancelled` dibuka kembali (`open`, item dibuat ulang dari daftar isi saat itu), status lain ditolak 409 |
| `status` | ENUM `open, submitted, missed, cancelled` |
| `is_scheduled` | TINYINT |
| `window_start`, `deadline_at` | DATETIME |
| `counted_by_id`, `counted_by_name`, `submitted_at` | penghitung |
| `refilled` | TINYINT |
| `diff_item_count` | INT; banyaknya obat dengan selisih ≠ 0, diisi saat kirim |
| `reviewed_by_id`, `reviewed_by_name`, `reviewed_at`, `review_note` | pemeriksaan dokter |
| `cancel_note`, `created_by_name`, `created_at`, `updated_at` | jejak |

`poli_box_check_items`
| Kolom | Keterangan |
|---|---|
| `id` | PK |
| `check_id`, `obat_id` | UNIQUE bersama |
| `par_qty` | salinan isi tetap |
| `remaining_qty` | NULL sampai diisi |
| `sold_qty`, `used_qty` | snapshot "tercatat" saat kirim (penjualan; pengajuan `dipakai_poli_melinda`) |
| `comparable` | TINYINT; 0 untuk cek awal atau isi tetap berubah |
| `note`, `counted_at` | catatan |

### 5.4 Akses dan layar

- Rute dokter di `/api/drug-audit/poli-box/*`: kelola daftar isi, daftar dan rincian cek (dengan selisih), batalkan, buat sekarang, tandai sudah diperiksa, dan mengisi/kirim cek sendiri.
- Rute staf di `/api/stock-opname/poli-box/*` (izin `stock_opname.count`): cek berstatus `open`, simpan sisa per obat, kirim. Respons tidak pernah berisi `sold_qty`, `used_qty`, atau selisih.
- Halaman staf **Stok Opname**: cek kotak tampil sebagai tugas "Kotak Poli Melinda – Senin 14 Des".
- Halaman **Audit Obat**: tab baru **Kotak Poli** (daftar isi tetap + riwayat cek + rincian per obat).
- Titik merah: `nav-stock-opname` mendapat sumber `poli_box_checks` (`status = 'open'`); `nav-drug-audit` mendapat `poli_box_checks` (`submitted_at`).
- Semua rute baru didaftarkan di `config/accessControlRegistry.js` dan `security/accessRouteInventory.js`.

## 6. Batasan umum

- Bahasa UI: Indonesia; sebut "Private Clinic", bukan "Sunday Clinic".
- Tanggal: komponen lokal WIB, tidak memakai `toISOString()` untuk tanggal; tampilan tanggal-waktu lewat `window.DibyaDateTime`.
- Tanpa unit `vh`. Layar hitung harus nyaman di HP (lebar 375 px): satu obat per kartu, input angka besar.
- Fungsi yang dipakai `onclick` diekspor ke `window`.
- Token: `getAuthToken()` / `getIdToken()`; tidak ada kunci token tertulis langsung.
- Role dan izin dari konstanta.
- Nama obat di-escape di semua markup baru.
- Versi staf dinaikkan pada tiap rilis (semua rujukan `vNNN`), snapshot rilis di-stage sebelum merge; migrasi dijalankan sebelum ff-merge.

## 7. Pengujian

Unit (jest, `staff/backend/tests/unit`):
- Bagian 1: daftar tes tahap 2 di spec induk bagian 12, ditambah: snapshot `pending_bill_qty` / `pending_bill_count` / `draft_sale_qty` (tagihan utama, tagihan tambahan, penjualan draft; tagihan `paid`, `draft`, `cancelled` tidak dihitung); endpoint penghitung tidak mengembalikan ketiganya; `dipakai_poli_melinda` hanya arah Kurangi, `dipinjam_melinda` dua arah; pengajuan opname `pending` lama tergantikan saat sesi baru dikirim, pengajuan manual tidak; hitung ulang menolak pengajuan asal; tagihan `confirmed` lebih dari 14 hari tidak dihitung; `opname` tetap ditolak untuk pengajuan manual.
- Bagian 2: pembuatan cek idempoten per tanggal; tanpa daftar isi tidak dibuat; `open → missed`; perhitungan tercatat (penjualan di dalam/luar jendela, RS lain, `is_test`, draft; pengajuan `dipakai_poli_melinda` `pending`/`approved` dihitung, `rejected` dan `dipinjam_melinda` tidak); jendela mundur ke cek `submitted` terakhir; cek awal dan isi tetap berubah tidak dibandingkan; cek `cancelled` dibuka kembali; kirim ditolak bila ada draft RSIA Melinda, item kosong, atau belum centang isi ulang; endpoint staf tidak mengembalikan angka tercatat dan selisih; akses (staf tanpa izin 403, rute dokter hanya dokter).
- Tes registri tetap lulus: `AccessControlCatalogRegistry`, `StaffMenuBadges`, `StaffPanelWave6StartupSchema`.

Integrasi di DB terisolasi di VPS (pola `scripts/verify-stock-ledger-isolated.js`): satu skrip per bagian. Bagian 1: buka sesi penuh → hitung → kirim → pengajuan dibuat → setujui → stok dan batch benar → jadikan baseline → `UPDATE obat` langsung terlihat sebagai selisih mutasi. Bagian 2: daftar isi → cek → penjualan RSIA Melinda dikonfirmasi → kirim → selisih benar.

Perbandingan: suite unit penuh pada commit dasar dan head; daftar tes gagal harus sama.

Setelah deploy (produksi, tanpa mengubah stok): halaman terbuka sebagai dokter; staf tanpa izin mendapat 403; satu cek dokter 1 obat dibuat lalu **dibatalkan**. Jalur setuju hanya diuji di DB terisolasi.

## 8. Peluncuran di klinik

1. Deploy Bagian 1. Dokter memberi izin `stock_opname.count` ke asisten apoteker.
2. Hari baseline: semua tagihan lunas atau dicatat, tidak ada draft penjualan, lalu hitung penuh pertama; dokter meninjau selisih, memutuskan pengajuan, menekan **Jadikan baseline**.
3. Deploy Bagian 2. Dokter mengisi daftar isi tetap kotak poli. Usulan awal jumlah diambil dari penjualan RSIA Melinda (dibaca saat itu dengan izin dokter).
4. Prosedur fisik (di luar sistem): stok utama terkunci; rawat inap hanya mengambil dengan bon; pengambilan dicatat hari itu dengan alasan "Diambil / dipinjam rawat inap Melinda".

## 9. Asumsi terbuka

- Jam poli 18.30 dan batas 12.00 keesokan hari cocok dengan jam kerja penghitung.
- Semua obat poli memang dapat ditaruh dalam satu kotak; obat yang harus dingin diperlakukan sebagai bagian "kotak" walau disimpan di kulkas.
- Penjualan poli Melinda selalu dicatat dengan pilihan RSIA Melinda di Penjualan Obat (juga dari aplikasi Android farmasi, yang memakai `/api/obat-sales`).
- Obat diserahkan ke pasien Private Clinic sebelum atau sesudah lunas belum dipastikan; peringatan 4.2a menutup kedua kemungkinan.
