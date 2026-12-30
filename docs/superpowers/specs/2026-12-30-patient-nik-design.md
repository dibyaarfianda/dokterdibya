# NIK Pasien: wajib di portal, dicek otomatis ke SATUSEHAT lewat Melinda, dan oleh staf

Tanggal: 30 Desember 2026. Status: **menunggu persetujuan pengguna atas dokumen ini**. Belum ada kode.
Menggantikan versi di branch `claude/ranap-bkia-scraper-e4247c` (`059d42db6`), yang masih memakai BPJS.

## Tujuan dan alasan

NIK disimpan di portal Sisiwanita supaya nanti pasien mudah mengirim data kesehatannya ke faskes mana pun. Pengiriman lewat
SATUSEHAT membutuhkan Nomor SATUSEHAT Pasien (nomor IHS), dan nomor itu didapat dari pencarian dengan NIK.

NIK juga membuat pasien Klinik Privat bisa dikenali dengan pasti, terutama oleh robot data kelahiran RSUD Gambiran
(`2026-12-30-gambiran-birth-robot-design.md`). Sekarang formulir pendaftaran portal tidak meminta NIK.

## Keputusan pengguna (30 Des 2026)

1. NIK wajib saat mendaftar di portal Sisiwanita. Pasien di bawah umur boleh memakai NIK ibunya.
2. Praktik pribadi berada di RSIA Melinda dan SIP-nya atas nama RSIA Melinda. Pengguna adalah IT dan salah satu owner Melinda.
3. Pengguna ingin NIK **dipastikan benar secara otomatis**. Pengecekan memakai **SATUSEHAT**; BPJS hanya cadangan.
4. Pengecekan berjalan **di server Melinda**. Sisiwanita hanya menerima hasilnya.
5. Tidak ada yang ditulis ke Medify, dan NIK tidak diambil dari Medify.

Usulan penulis yang ikut disetujui atau dikoreksi lewat dokumen ini: aturan pasien lama, pemeriksaan KTP oleh staf, batas
umur 17 tahun, persetujuan pasien yang tidak dipaksa, dan pilihan "Tidak punya NIK".

## Bukan sasaran

- Mengirim data kesehatan ke SATUSEHAT atau faskes lain. Itu proyek berikutnya; di sini hanya NIK dan nomor IHS-nya disiapkan.
- KYC (centang biru) SATUSEHAT.
- Membuat pasien baru di SATUSEHAT. Layanan ini hanya membaca.
- Membangun pengecekan BPJS. Baru dirancang bila akses SATUSEHAT ternyata tidak bisa dipakai.
- Unggah foto KTP, KK, atau tangkapan layar.
- Mengisi NIK pasien lama dari data lain secara otomatis.
- Memblokir booking walk-in oleh staf, atau booking RS lain.

## Larangan (anti-goals)

- Kode akses SATUSEHAT (client ID, client secret, token) tersalin ke server, kode, atau log Sisiwanita.
- NIK atau nomor IHS muncul di log, alamat URL Sisiwanita, daftar pasien umum, atau dikirim ke layanan AI.
- Portal menjadi alat menebak data orang: pasien hanya melihat "Terverifikasi" atau "Belum dapat dipastikan", tanpa tahu bagian mana
  yang salah.
- Pendaftaran gagal karena SATUSEHAT atau server Melinda sedang gangguan.

## Cara yang dipertimbangkan

| Cara | Untung rugi |
|---|---|
| **A. NIK wajib + SATUSEHAT di Melinda + staf melihat KTP (dipilih)** | Otomatis, dan sekaligus memberi nomor IHS untuk pengiriman data nanti |
| B. Seperti A, tetapi BPJS (VClaim) | Hanya peserta JKN, izinnya belum pasti, tidak memberi nomor IHS; menjadi cadangan |
| C. Dukcapil langsung | Sumber asli, tetapi perlu perjanjian kerja sama dan biaya |
| D. Hanya staf melihat KTP | Paling sederhana, tetapi tidak otomatis |
| E. SATUSEHAT langsung dari Sisiwanita | Menyalin kode akses Melinda ke server lain; ditolak |

## Aturan NIK

- Tepat 16 angka; spasi dan titik dibuang. Bukan angka yang sama semua.
- Angka 7-12 = tanggal lahir (DDMMYY; perempuan tanggal + 40). Berbeda dengan isian → peringatan "Tanggal lahir di NIK berbeda
  dengan yang Anda isi. Periksa kembali." Pasien boleh melanjutkan. Untuk "NIK ibu" tidak dibandingkan.
- **Pemilik NIK:** `self` atau `mother`. Pilihan "Memakai NIK ibu" hanya muncul bila umur < 17 tahun, dengan keterangan bahwa
  NIK anak ada di Kartu Keluarga. Server menolak `mother` untuk umur ≥ 17. Setelah pasien berumur 17, "NIK ibu" yang lama
  dianggap belum lengkap dan NIK sendiri diminta sebelum booking berikutnya.
- **Tidak punya NIK** (`none`): untuk warga negara asing atau yang NIK-nya belum terbit. Pasien memilih alasannya, pendaftaran
  dan booking tetap bisa, dan staf melihat tanda "Tanpa NIK, cek identitas". Tanpa pilihan ini mereka tidak bisa mendaftar.
- Pasien tanpa tanggal lahir harus mengisinya di formulir NIK yang sama.
- NIK `self` yang sama di dua akun: tetap tersimpan, staf mendapat tanda "NIK dipakai di akun lain". Pasien tidak diberi tahu.
- Pasien dapat mengubah NIK di Profil, paling banyak 3 kali sehari.

## Data

Tabel baru `patient_identities` (migrasi baru, satu baris per pasien): `patient_id` (kunci), `nik` (boleh kosong), `owner` (`self|mother|none`), `no_nik_reason`,
`check_consent_at`, `check_source` (`satusehat`), `check_result` (`match|not_found|error`, boleh kosong), `check_at`,
`check_attempts`, `ihs_number` (hanya saat `match`), `staff_checked_by`,
`staff_checked_at`, `staff_check_method` (`ktp|kk`), waktu buat dan ubah. NIK diberi indeks, tidak unik.

Tabel terpisah dipakai supaya NIK tidak ikut terbawa oleh rute yang membaca `patients`. Status yang tampil dihitung:

| Status | Syarat |
|---|---|
| Terverifikasi SATUSEHAT | `match` |
| Sudah dicek staf | bukan `match`, dan `staff_checked_at` terisi |
| Tidak ditemukan di SATUSEHAT | `not_found`, belum dicek staf |
| Belum dicek | selain itu (`error`, belum ada persetujuan, atau belum ada hasil) |

`match` berarti NIK, nama, dan tanggal lahir milik orang yang sama. Itu **tidak** membuktikan pemegang akun adalah orang tersebut,
jadi staf tetap melihat KTP sekali saat pasien datang; keduanya ditampilkan bila sama-sama ada.

NIK atau pemiliknya berubah → hasil SATUSEHAT, nomor IHS, dan pemeriksaan staf dikosongkan. Nama dan tanggal lahir pasien bisa diubah dari
banyak rute, jadi setiap pemeriksaan menyimpan nama dan tanggal lahir saat itu (`checked_name`, `checked_birth_date`, terpisah
untuk SATUSEHAT dan staf). Saat dibaca, pemeriksaan yang datanya sudah berbeda dianggap "Belum dicek".

**NIK yang sudah tersimpan di tempat lain:**

- Kode mengenal kolom `patients.nik` (pencocokan pasien Melinda di `appointments.js`), dan beberapa rute staf membaca semua
  kolom `patients`. Ada tidaknya kolom itu di produksi **belum dicek**; dicek hanya-baca sebelum rencana kerja ditulis. Bila
  berisi, kolomnya tetap dipakai pencocokan Melinda, tetapi dibuang dari jawaban rute staf.
- `patient_intake_submissions` juga bisa memuat NIK, dan `GET /api/patient-intake/my-intake` mengirimkannya utuh ke pemiliknya.
  Jawaban itu dibuat tersamar, dan `complete-profile-full` berhenti menulis NIK di sana. Baris lama tidak dihapus.

## Portal pasien

- **Pendaftaran** (`complete-profile.html`, `POST /api/patients/complete-profile`): kolom NIK wajib, dengan keterangan "NIK ada
  di KTP dan Kartu Keluarga". Server menolak bila kosong atau tidak valid.
- **Persetujuan SATUSEHAT**, kotak terpisah dan tidak tercentang: "Saya setuju NIK, nama, dan tanggal lahir saya dicocokkan dengan
  data SATUSEHAT Kementerian Kesehatan melalui RSIA Melinda." Tidak dicentang = pendaftaran tetap jalan dan staf melihat KTP. Persetujuan
  berlaku untuk NIK itu saja: mengganti NIK berarti ditanya lagi. Bisa dicabut di Profil; pengecekan berikutnya berhenti.
- **Pasien lama:** saat membuka booking Klinik Privat tanpa NIK, formulir NIK tampil lebih dulu, lalu booking dilanjutkan.
  `POST /api/sunday-appointments/book` juga menolak dengan kode `NIK_REQUIRED`. Halaman lain tidak dikunci.
- **Profil:** NIK tersamar (`3500********0001`), tombol Ubah, dan "Terverifikasi" atau "Belum dapat dipastikan. Periksa kembali NIK
  dan nama sesuai KTP, atau bawa KTP saat datang." Kalimat kedua sama untuk semua sebab. Rute baru `GET|PUT /api/patient/identity`, tanpa cache, ID pasien
  dari token. Server tidak pernah mengirim NIK lengkap ke portal.
- Aplikasi Android lama sudah dinonaktifkan (`mobile-app-disabled.html`), jadi tidak dibuatkan layar NIK. Bila masih ada yang
  booking dari sana, pesannya: "Lengkapi NIK di sisiwanita.id sebelum booking."
- Akun uji dan demo dikecualikan dari kewajiban.
- `privacy-policy.html`: NIK dikumpulkan, tujuannya (identitas, persiapan pengiriman data kesehatan atas
  permintaan pasien, pencocokan dengan SATUSEHAT lewat Melinda, dan pencocokan data
  persalinan di RSUD Gambiran), dan siapa yang bisa melihatnya. Terbit **sebelum** NIK pertama diminta.

## Staff panel

- Data pasien di Kelola Pasien: baris NIK tersamar, status, dan tanda NIK ganda.
- "Lihat NIK" menampilkan NIK lengkap dan dicatat di log aktivitas (tanpa angkanya). Izin `patients.edit`.
- "NIK sudah dicek": pilih KTP atau Kartu Keluarga. Mencatat nama staf dan waktu. Dapat dibatalkan.
- Staf dapat mengisi atau membetulkan NIK. NIK yang diketik staf tidak dikirim ke SATUSEHAT, karena pasien belum menyetujuinya. Untuk pasien tanpa NIK tampil "NIK belum diisi".
- Gabung pasien: NIK akun utama dipakai; bila kosong diambil dari akun yang digabung. Hapus pasien ikut menghapus barisnya.

## Layanan di server Melinda

Program kecil terpisah, dipasang dan diberi kode akses oleh pengguna sendiri.

- **Satu alamat:** `POST /nik-check` berisi `nik`, `name`, `birth_date`; jawaban hanya `{ "result": "match|not_found|error", "ihs_number": ... }`.
  Nomor IHS hanya ada saat `match`. Tidak pernah mengirim nama, tanggal lahir, atau alamat.
- HTTPS, kunci khusus, dan hanya menerima alamat IP server Sisiwanita. Semua data di isi permintaan, tidak di URL.
- Memanggil `GET /Patient?name=&birthdate=&nik=` di SATUSEHAT **satu kali** per permintaan. Token masuknya disimpan di memori sampai
  kedaluwarsa.
- API ini menaruh NIK di alamat URL. Itu hanya terjadi dari server Melinda ke Kemenkes, dan alamat itu tidak boleh masuk log.
- `match` = tepat satu pasien ditemukan **dan** NIK di jawaban sama. Pencarian nama menerima nama sebagian, jadi nama lengkap yang
  dikirim; bila jawaban memuat nama atau tanggal lahir yang tidak tersamar, keduanya juga harus sama (huruf besar, gelar, tanda
  baca, dan spasi dirapikan).
- Nol pasien → `not_found`. Lebih dari satu → `error`.
- Batas 200 permintaan per hari. Log hanya waktu, hasil, dan lamanya.
- Lewat batas, gangguan, atau format jawaban tidak dikenal → `error`.

**Di Sisiwanita:** dipanggil di latar belakang setelah NIK tersimpan, hanya bila `owner = self` dan pasien menyetujui. Batas
waktu 10 detik. `error` diulang otomatis satu kali sehari, paling banyak 3 hari. Staf punya tombol "Cek ulang ke
SATUSEHAT", hanya untuk NIK yang disetujui pasien. Hasil yang datang setelah NIK berubah
dibuang.

## Hubungan dengan robot Gambiran

Robot hanya menerima NIK `self`, dan tanggal lahirnya harus sama dengan baris RS. NIK dengan hasil `not_found` yang belum dicek
staf tidak dipakai. NIK di tabel baru juga ditambahkan ke daftar yang dihapus sebelum teks kartu darurat dikirim ke AI
(`EmergencyCard.loadIdentity`).

## Syarat sebelum pengecekan SATUSEHAT dinyalakan

1. **Akses produksi.** Medify Melinda punya menu SATUSEHAT, tetapi belum diketahui apakah kode aksesnya aktif. Pengguna memastikannya.
2. **Izin.** Pengguna memastikan ke Kemenkes bahwa akses Melinda boleh dipakai untuk pasien praktik pribadi di Melinda, dan RSIA
   Melinda menyetujuinya secara tertulis. Belum diverifikasi.
3. **Uji dengan NIK pengguna sendiri**, dijalankan pengguna di server Melinda: data benar, nama salah, tanggal lahir salah, dan NIK
   salah satu angka. Dokumentasi tidak menjelaskan jawaban saat pasien tidak ditemukan, atau apakah nama disamarkan. Aturan
   `match` di atas disesuaikan dengan hasilnya sebelum layanan dibangun.

Bila salah satu gagal, bagian lain tetap berjalan dengan pemeriksaan KTP, dan BPJS dipertimbangkan sebagai cadangan.

Sumber: [ReST API Master Patient Index](https://satusehat.kemkes.go.id/platform/docs/id/master-data/master-patient-index/rest-api-mpi/)
dan [Patient](https://dokumentasisatusehat-stg.dto.kemkes.go.id/resource-and-terminologi/daftar-resources-and-terminologi/patient), dibaca 30 Des 2026.

## Prasyarat yang sudah selesai

`PUT /api/patients/profile` dulu mengosongkan tanggal lahir dan umur bila keduanya tidak dikirim. Sudah diperbaiki dan aktif
sejak 30 Des 2026 (`a79ca4cfd`). Masih ada 28 pasien tanpa tanggal lahir; di 9 backup (Mar-Des 2026) tanggalnya juga kosong,
jadi mereka mengisinya lewat formulir NIK ini atau lewat staf.

## Sakelar dan tahapan

| Tahap | Isi | Sakelar |
|---|---|---|
| 1 | NIK di pendaftaran, Profil, dan staff panel; pemeriksaan staf | `PATIENT_NIK_LIVE`, percobaan `PATIENT_NIK_PATIENTS` |
| 2 | Kewajiban sebelum booking untuk pasien lama | `PATIENT_NIK_BOOKING_LIVE` |
| 3 | Pengecekan SATUSEHAT lewat Melinda | `NIK_SATUSEHAT_CHECK_LIVE` |

Semua mati saat dipasang. Migrasi dijalankan sebelum kode. Mematikan sakelar mengembalikan perilaku lama; data tetap ada.

## Pengujian

- Aturan NIK: perempuan/laki-laki, tahun 2000-an, NIK ibu, umur tepat 17, tanpa NIK, tanpa tanggal lahir.
- NIK lengkap dan nomor IHS tidak ada di respons pasien, daftar staf, log, dan teks untuk AI.
- Server Melinda mati, lambat, atau menjawab aneh: pendaftaran berhasil, status "Belum dicek".
- Booking: tanpa NIK ditolak, setelah diisi berhasil; walk-in, akun uji, dan sakelar mati tidak terpengaruh.
- NIK berubah saat pengecekan berjalan; gabung dan hapus pasien; nama diubah setelah dicek; persetujuan dicabut.
- Simpan, tutup, buka lagi sebagai pasien di sesi baru (CLAUDE.md §9.5).
- Layanan Melinda diuji dengan jawaban SATUSEHAT tiruan (satu, nol, dan beberapa pasien, NIK berbeda, token kedaluwarsa); tidak ada data pasien asli.

## Diserahkan ke pembangun

Nama rute staf, tata letak, bahasa program layanan Melinda (ikuti server yang tersedia), dan cara merapikan gelar pada nama.
