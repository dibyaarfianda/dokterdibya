# No. RM Melinda di Klinik Privat, dan riwayat Klinik Privat di ONEassist

Tanggal: 30 Desember 2026. Status: **dibatalkan pengguna pada hari yang sama**. Yang dibutuhkan hanya NIK di portal Sisiwanita
(`2026-12-30-patient-nik-design.md`). Jangan dikerjakan.

## Tujuan

Pasien Klinik Privat dihubungkan dengan No. RM mereka di Medify RSIA Melinda. Dengan hubungan itu, ONEassist dapat menampilkan
riwayat Klinik Privat saat dr. Dibya membuka pasien Melinda.

## Keputusan pengguna (30 Des 2026)

1. Integrasi memakai API pasien Medify Melinda dan mencakup ONEassist.
2. **Tidak ada yang ditulis ke Medify.** Klinik Privat adalah praktik pribadi pengguna.

Selain dua hal itu, isi dokumen ini adalah usulan penulis.

## Bukan sasaran

- Mengirim diagnosis, terapi, atau tagihan Klinik Privat ke Medify.
- Menampilkan riwayat kunjungan Melinda di Klinik Privat. Bisa menjadi tahap berikutnya, setelah No. RM terhubung.
- Pasien RSUD Gambiran dan RS Bhayangkara.
- NIK dan pengecekan BPJS (dokumen terpisah, `2026-12-30-patient-nik-design.md`, belum disetujui).

## Larangan

- Menghubungkan pasien secara otomatis, atau hanya berdasarkan nama dan umur.
- Menyimpan NIK, No. KK, alamat, telepon, atau berkas dari Medify.
- Mengambil daftar pasien Medify secara massal atau berkala.
- Memakai akun admin Medify, password database, atau token WhatsApp yang terlihat di halaman admin.

## Cara yang dipertimbangkan

| Cara | Untung rugi |
|---|---|
| **A. dokterdibya mencari ke Medify; ONE membaca dari dokterdibya (usulan)** | Staf bisa memakainya; jalur ONE ke dokterdibya sudah ada; ONE tidak perlu login tambahan |
| B. Pencarian dan penghubungan di ONE | ONE hanya untuk satu pengguna, jadi staf tidak bisa memakainya |
| C. dokterdibya meminta ONE mencari ke Medify | Bergantung pada sesi dr. Dibya di ONE, dan melanggar aturan pemisahan ONE |

## Di Klinik Privat

Bagian identitas pada kunjungan `klinik_private` mendapat baris "No. RM Melinda".

```text
No. RM Melinda: belum terhubung   [Cari di Medify]

  Kata kunci: [nama pasien        ]  [Cari]
  Nama pasien A | RM 00xxxx | lahir 12-03-1995   [Hubungkan]
  3 pasien lain bernama mirip, tanggal lahirnya berbeda.
```

- Kata kunci awal adalah nama pasien. Staf boleh mengubahnya, minimal 3 huruf.
- Hanya pasien dengan **tanggal lahir yang sama** yang ditampilkan. Yang lain hanya dihitung, supaya staf klinik tidak melihat
  identitas pasien Melinda yang tidak berkaitan.
- Staf menekan "Hubungkan". Tidak pernah otomatis, juga bila hasilnya hanya satu.
- Tanpa tanggal lahir: "Isi tanggal lahir pasien dulu." Pencarian tidak dijalankan.
- Setelah terhubung: `No. RM Melinda: 00xxxx [Lepas]`. Pasien boleh memiliki lebih dari satu No. RM.
- No. RM yang sudah milik pasien lain ditolak: "No. RM ini sudah terhubung ke pasien lain." Tidak pernah menimpa.
- Medify gagal atau lambat (15 detik): "Medify tidak bisa dihubungi. Coba lagi nanti." Kunjungan tetap bisa dikerjakan.

**Izin:** melihat = `patients.view`; mencari, menghubungkan, dan melepas = `patients.edit`. Mencari, menghubungkan, dan melepas
dicatat di log aktivitas dengan ID pasien klinik saja, tanpa kata kunci.

## Ke Medify

- `GET /api/pasien/get?keyword=<nama>`, memakai login Medify Melinda yang sudah tersimpan terenkripsi di dokterdibya.
- Bentuk ringkasnya tidak memuat tanggal lahir, jadi bentuk lengkap yang dipakai. Server hanya mengambil `no_rm`, `name`, dan
  `date_of_birth`, lalu membuang sisanya sebelum menjawab halaman. Jawaban Medify tidak disimpan dan tidak masuk log.
- Satu permintaan per klik, halaman pertama saja, tanpa ulangan otomatis. Login dipakai bersama selama masih berlaku. Paling
  banyak 100 pencarian per hari.
- Bila hasil lebih dari satu halaman: "Terlalu banyak hasil. Tulis nama lebih lengkap."

## Data

Memakai tabel `patient_external_ids` yang sudah ada (`facility = 'rsia_melinda'`, `hospital_mr_id` = No. RM seperti tertulis di
Medify). Tidak perlu tabel baru.

Baris disimpan dengan `source_system = 'COMM'`, karena semua pembaca tabel ini menyaring nilai itu. **Akibatnya:** pemantauan
IGD/rawat inap dan jadwal operasi juga akan mengenali pasien lewat No. RM ini, sehingga pemberitahuan pasien Klinik Privat yang
masuk Melinda bisa bertambah.

Pembandingan No. RM mengabaikan spasi, tanda hubung, titik, dan nol di depan.

## Di ONEassist

- Panel riwayat pasien Melinda mendapat tombol "Klinik Privat". Data baru diminta saat tombol ditekan.
- Isi: tanggal kunjungan, kategori, dan resume medis, hanya kunjungan `klinik_private` yang sudah selesai. Hanya baca.
- Belum terhubung: "Pasien ini belum dihubungkan dengan Klinik Privat."
- Diambil lewat jalur Clinic Monitor yang sudah ada: `POST /api/integration/comm/clinic-monitor/private-visits` berisi
  `facility` dan `rm`. No. RM dikirim di isi permintaan, tidak di alamat, supaya tidak masuk log.
- ONE tidak menyimpan salinannya, dan data ini tidak dikirim ke AI atau disalin otomatis ke CPPT.
- Tidak ada permintaan tambahan ke Medify.

## Syarat sebelum dinyalakan

1. **Satu uji baca** dengan login Medify yang tersimpan. Penelusuran 30 Des memakai sesi di browser saat akun admin sudah dibuka,
   jadi belum pasti akun dokter boleh memanggil alamat ini. Bila ditolak, pengguna menyiapkan akun Medify khusus yang hanya bisa membaca.
2. **Persetujuan tertulis RSIA Melinda** untuk pencarian pasien dari sistem Klinik Privat.
3. `privacy-policy.html` menyebut bahwa identitas pasien dicocokkan dengan No. RM RSIA Melinda.

API ini internal Medify dan tidak berdokumentasi, jadi bisa berubah. Bentuk jawaban yang tidak dikenal dianggap gangguan, bukan
"tidak ditemukan".

## Sakelar dan urutan

| Tahap | Isi | Sakelar (awal mati) |
|---|---|---|
| 1 | No. RM Melinda di Klinik Privat | `MELINDA_RM_LINK_LIVE` |
| 2 | Riwayat Klinik Privat di ONEassist | `ONE_PRIVATE_VISITS_LIVE` |

Tahap 2 dikerjakan di repositori ONEAssist, dari `origin/main` terbaru.

## Pengujian

- Tanggal lahir berbeda tidak pernah ditampilkan atau bisa dihubungkan, juga bila permintaan dikirim langsung ke server.
- NIK, No. KK, alamat, dan telepon tidak ada di jawaban server maupun log.
- No. RM milik pasien lain ditolak dan hubungan lama tidak berubah.
- Kunjungan RS lain dan kunjungan yang belum selesai tidak muncul di ONE.
- Tidak ada permintaan selain login dan GET ke Medify.
- Uji nyata: hubungkan satu pasien, muat ulang halaman, lalu buka pasien itu di ONEassist.
