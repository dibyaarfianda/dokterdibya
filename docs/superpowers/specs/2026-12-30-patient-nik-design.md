# NIK Pasien: wajib di portal, dicek ke BPJS lewat Melinda dan oleh staf

Tanggal: 30 Desember 2026. Status: **menunggu persetujuan pengguna atas dokumen ini**. Belum ada kode.

## Tujuan dan alasan

NIK membuat pasien Klinik Privat bisa dikenali dengan pasti, terutama oleh robot data kelahiran RSUD Gambiran
(`2026-12-30-gambiran-birth-robot-design.md`). Sekarang formulir pendaftaran portal tidak meminta NIK.

## Keputusan pengguna (30 Des 2026)

1. NIK wajib saat mendaftar di portal Sisiwanita. Pasien di bawah umur boleh memakai NIK ibunya.
2. Praktik pribadi berada di RSIA Melinda dan SIP-nya atas nama RSIA Melinda. Pengguna adalah IT dan salah satu owner Melinda.
3. Pengecekan ke BPJS (VClaim) berjalan **di server Melinda**. Sisiwanita hanya menerima hasilnya.

Usulan penulis yang ikut disetujui atau dikoreksi lewat dokumen ini: aturan pasien lama, pemeriksaan KTP oleh staf, batas
umur 17 tahun, persetujuan pasien yang tidak dipaksa, dan pilihan "Tidak punya NIK".

## Bukan sasaran

- Sambungan SATUSEHAT/KYC. Dapat ditambahkan sebagai sumber pemeriksaan baru nanti.
- Unggah foto KTP, KK, atau tangkapan layar.
- Mengisi NIK pasien lama dari data lain secara otomatis.
- Memblokir booking walk-in oleh staf, atau booking RS lain.

## Larangan (anti-goals)

- Kode akses BPJS (cons-id, secret, user key) tersalin ke server, kode, atau log Sisiwanita.
- NIK muncul di log, alamat URL, daftar pasien umum, atau dikirim ke layanan AI.
- Portal menjadi alat menebak data orang: pasien **tidak** diberi tahu hasil pengecekan BPJS.
- Pendaftaran gagal karena BPJS atau server Melinda sedang gangguan.

## Cara yang dipertimbangkan

| Cara | Untung rugi |
|---|---|
| **A. NIK wajib + VClaim di Melinda + staf melihat KTP (dipilih)** | Kode akses tetap di Melinda; pasien non-BPJS tetap bisa dicek |
| B. Hanya staf melihat KTP | Paling sederhana, tetapi semua pasien harus dicek manual |
| C. VClaim langsung dari Sisiwanita | Menyalin kode akses Melinda ke server lain; ditolak |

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
`bpjs_consent_at`, `bpjs_result` (`match|mismatch|not_found|error`, boleh kosong), `bpjs_checked_at`, `staff_checked_by`,
`staff_checked_at`, `staff_check_method` (`ktp|kk|satusehat`), waktu buat dan ubah. NIK diberi indeks, tidak unik.

Tabel terpisah dipakai supaya NIK tidak ikut terbawa oleh rute yang membaca `patients`. Status yang tampil dihitung:

| Status | Syarat |
|---|---|
| Sudah dicek staf | `staff_checked_at` terisi |
| Cocok dengan data BPJS | `match` |
| Tidak cocok dengan data BPJS | `mismatch` |
| Belum dicek | selain itu (`not_found`, `error`, atau belum ada hasil) |

NIK atau pemiliknya berubah → hasil BPJS dan pemeriksaan staf dikosongkan. Nama dan tanggal lahir pasien bisa diubah dari
banyak rute, jadi setiap pemeriksaan menyimpan nama dan tanggal lahir saat itu (`checked_name`, `checked_birth_date`, terpisah
untuk BPJS dan staf). Saat dibaca, pemeriksaan yang datanya sudah berbeda dianggap "Belum dicek".

**NIK yang sudah tersimpan di tempat lain:**

- Kode mengenal kolom `patients.nik` (pencocokan pasien Melinda di `appointments.js`), dan beberapa rute staf membaca semua
  kolom `patients`. Ada tidaknya kolom itu di produksi **belum dicek**; dicek hanya-baca sebelum rencana kerja ditulis. Bila
  berisi, kolomnya tetap dipakai pencocokan Melinda, tetapi dibuang dari jawaban rute staf.
- `patient_intake_submissions` juga bisa memuat NIK, dan `GET /api/patient-intake/my-intake` mengirimkannya utuh ke pemiliknya.
  Jawaban itu dibuat tersamar, dan `complete-profile-full` berhenti menulis NIK di sana. Baris lama tidak dihapus.

## Portal pasien

- **Pendaftaran** (`complete-profile.html`, `POST /api/patients/complete-profile`): kolom NIK wajib, dengan keterangan "NIK ada
  di KTP dan Kartu Keluarga". Server menolak bila kosong atau tidak valid.
- **Persetujuan BPJS**, kotak terpisah dan tidak tercentang: "Saya setuju NIK, nama, dan tanggal lahir saya dicocokkan dengan
  data BPJS Kesehatan melalui RSIA Melinda." Tidak dicentang = pendaftaran tetap jalan dan staf melihat KTP. Persetujuan
  berlaku untuk NIK itu saja: mengganti NIK berarti ditanya lagi. Bisa dicabut di Profil; pengecekan berikutnya berhenti.
- **Pasien lama:** saat membuka booking Klinik Privat tanpa NIK, formulir NIK tampil lebih dulu, lalu booking dilanjutkan.
  `POST /api/sunday-appointments/book` juga menolak dengan kode `NIK_REQUIRED`. Halaman lain tidak dikunci.
- **Profil:** NIK tersamar (`3500********0001`), tombol Ubah. Rute baru `GET|PUT /api/patient/identity`, tanpa cache, ID pasien
  dari token. Server tidak pernah mengirim NIK lengkap ke portal.
- Aplikasi Android lama sudah dinonaktifkan (`mobile-app-disabled.html`), jadi tidak dibuatkan layar NIK. Bila masih ada yang
  booking dari sana, pesannya: "Lengkapi NIK di sisiwanita.id sebelum booking."
- Akun uji dan demo dikecualikan dari kewajiban.
- `privacy-policy.html`: NIK dikumpulkan, tujuannya (identitas, pencocokan dengan BPJS lewat Melinda, dan pencocokan data
  persalinan di RSUD Gambiran), dan siapa yang bisa melihatnya. Terbit **sebelum** NIK pertama diminta.

## Staff panel

- Data pasien di Kelola Pasien: baris NIK tersamar, status, dan tanda NIK ganda.
- "Lihat NIK" menampilkan NIK lengkap dan dicatat di log aktivitas (tanpa angkanya). Izin `patients.edit`.
- "NIK sudah dicek": pilih KTP, Kartu Keluarga, atau SATUSEHAT. Mencatat nama staf dan waktu. Dapat dibatalkan.
- Staf dapat mengisi atau membetulkan NIK. NIK yang diketik staf tidak dikirim ke BPJS, karena pasien belum menyetujuinya. Untuk pasien tanpa NIK tampil "NIK belum diisi".
- Gabung pasien: NIK akun utama dipakai; bila kosong diambil dari akun yang digabung. Hapus pasien ikut menghapus barisnya.

## Layanan di server Melinda

Program kecil terpisah, dipasang dan diberi kode akses oleh pengguna sendiri.

- **Satu alamat:** `POST /nik-check` berisi `nik`, `name`, `birth_date`; jawaban hanya `{ "result": "match|mismatch|not_found|error" }`.
  Tidak pernah mengirim nama, tanggal lahir, nomor kartu, atau status peserta.
- HTTPS, kunci khusus, dan hanya menerima alamat IP server Sisiwanita. Semua data di isi permintaan, tidak di URL.
- Memanggil VClaim `Peserta/nik/{nik}/tglSEP/{hari ini}` **satu kali** per permintaan, tanpa mengulang.
- `match` = tanggal lahir sama persis **dan** nama sama setelah huruf besar, gelar, tanda baca, dan spasi dirapikan. Selain itu
  `mismatch`. Singkatan nama tidak ditebak.
- Batas 200 permintaan per hari. Log hanya waktu, hasil, dan lamanya.
- Lewat batas, gangguan, atau format jawaban tidak dikenal → `error`.

**Di Sisiwanita:** dipanggil di latar belakang setelah NIK tersimpan, hanya bila `owner = self` dan pasien menyetujui. Batas
waktu 10 detik. `error` tidak diulang otomatis; staf punya tombol "Cek ulang ke BPJS". Hasil yang datang setelah NIK berubah
dibuang.

## Hubungan dengan robot Gambiran

Robot hanya menerima NIK `self`, dan tanggal lahirnya harus sama dengan baris RS. NIK dengan hasil `mismatch` yang belum dicek
staf tidak dipakai. NIK di tabel baru juga ditambahkan ke daftar yang dihapus sebelum teks kartu darurat dikirim ke AI
(`EmergencyCard.loadIdentity`).

## Syarat sebelum pengecekan BPJS dinyalakan

1. **Izin BPJS.** VClaim disediakan untuk pelayanan peserta JKN. Pengguna memastikan perjanjian Melinda dengan BPJS
   membolehkan pengecekan pasien praktik pribadi. Belum diverifikasi.
2. **Satu uji** dengan NIK pengguna sendiri, oleh pengguna, untuk memastikan jawaban memuat nama dan tanggal lahir. Katalog
   resmi memastikan alamat pencariannya, tetapi contoh jawaban yang terbaca terpotong.

Bila salah satu gagal, bagian lain tetap berjalan dengan pemeriksaan KTP saja.

## Prasyarat yang sudah selesai

`PUT /api/patients/profile` dulu mengosongkan tanggal lahir dan umur bila keduanya tidak dikirim. Sudah diperbaiki dan aktif
sejak 30 Des 2026 (`a79ca4cfd`). Masih ada 28 pasien tanpa tanggal lahir; di 9 backup (Mar-Des 2026) tanggalnya juga kosong,
jadi mereka mengisinya lewat formulir NIK ini atau lewat staf.

## Sakelar dan tahapan

| Tahap | Isi | Sakelar |
|---|---|---|
| 1 | NIK di pendaftaran, Profil, dan staff panel; pemeriksaan staf | `PATIENT_NIK_LIVE`, percobaan `PATIENT_NIK_PATIENTS` |
| 2 | Kewajiban sebelum booking untuk pasien lama | `PATIENT_NIK_BOOKING_LIVE` |
| 3 | Pengecekan BPJS lewat Melinda | `NIK_BPJS_CHECK_LIVE` |

Semua mati saat dipasang. Migrasi dijalankan sebelum kode. Mematikan sakelar mengembalikan perilaku lama; data tetap ada.

## Pengujian

- Aturan NIK: perempuan/laki-laki, tahun 2000-an, NIK ibu, umur tepat 17, tanpa NIK, tanpa tanggal lahir.
- NIK lengkap tidak ada di respons pasien, daftar staf, log, dan teks untuk AI.
- Server Melinda mati, lambat, atau menjawab aneh: pendaftaran berhasil, status "Belum dicek".
- Booking: tanpa NIK ditolak, setelah diisi berhasil; walk-in, akun uji, dan sakelar mati tidak terpengaruh.
- NIK berubah saat pengecekan berjalan; gabung dan hapus pasien; nama diubah setelah dicek; persetujuan dicabut.
- Simpan, tutup, buka lagi sebagai pasien di sesi baru (CLAUDE.md §9.5).
- Layanan Melinda diuji dengan jawaban VClaim tiruan; tidak ada data pasien asli.

## Diserahkan ke pembangun

Nama rute staf, tata letak, bahasa program layanan Melinda (ikuti server yang tersedia), dan cara merapikan gelar pada nama.
