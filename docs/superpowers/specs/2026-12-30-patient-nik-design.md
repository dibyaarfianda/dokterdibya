# NIK Pasien: wajib di portal, dicek oleh staf

Tanggal: 30 Desember 2026. Status: **disetujui pengguna 30 Des 2026, hanya tahap 1 dan 2**
("tidak perlu tahap 3, cukup 1 dan 2").
Menggantikan versi di branch `claude/ranap-bkia-scraper-e4247c` (`059d42db6`), yang masih memakai BPJS.

## Tujuan dan alasan

NIK disimpan di portal Sisiwanita supaya nanti pasien mudah mengirim data kesehatannya ke faskes mana pun. 

NIK juga membuat pasien Klinik Privat bisa dikenali dengan pasti, terutama oleh robot data kelahiran RSUD Gambiran
(`2026-12-30-gambiran-birth-robot-design.md`). Sekarang formulir pendaftaran portal tidak meminta NIK.

## Keputusan pengguna (30 Des 2026)

1. NIK wajib saat mendaftar di portal Sisiwanita. Pasien di bawah umur boleh memakai NIK ibunya.
2. Praktik pribadi berada di RSIA Melinda dan SIP-nya atas nama RSIA Melinda. Pengguna adalah IT dan salah satu owner Melinda.
3. **Tidak ada pengecekan otomatis ke SATUSEHAT atau BPJS** (tahap 3 dibatalkan pengguna). NIK diperiksa bentuknya saat diketik, lalu
   KTP dilihat staf.
4. Tidak ada yang ditulis ke Medify, dan NIK tidak diambil dari Medify.

Usulan penulis yang ikut disetujui atau dikoreksi lewat dokumen ini: aturan pasien lama, pemeriksaan KTP oleh staf, batas
umur 17 tahun, persetujuan pasien yang tidak dipaksa, dan pilihan "Tidak punya NIK".

## Bukan sasaran

- Pengecekan ke SATUSEHAT, BPJS, atau Dukcapil, dan mengirim data kesehatan ke faskes lain.
- Unggah foto KTP, KK, atau tangkapan layar.
- Mengisi NIK pasien lama dari data lain secara otomatis.
- Memblokir booking walk-in oleh staf, atau booking RS lain.

## Larangan (anti-goals)

- NIK muncul di log, alamat URL Sisiwanita, daftar pasien umum, atau dikirim ke layanan AI.
- NIK dikirim ke pihak lain.

## Cara yang dipertimbangkan

| Cara | Untung rugi |
|---|---|
| **A. NIK wajib + bentuk diperiksa + staf melihat KTP (dipilih)** | Tidak bergantung pihak lain; benar tidaknya dipastikan staf |
| B. Seperti A + SATUSEHAT lewat Melinda | Otomatis, tetapi akses dan izinnya belum pasti; dibatalkan pengguna |
| C. Seperti A + BPJS (VClaim) | Hanya peserta JKN, izinnya belum pasti; dibatalkan pengguna |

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
`change_day` dan `change_count` (batas ubah per hari), `entered_by_staff`, `staff_checked_by`,
`staff_checked_at`, `staff_check_method` (`ktp|kk`), waktu buat dan ubah. NIK diberi indeks, tidak unik.

Tabel terpisah dipakai supaya NIK tidak ikut terbawa oleh rute yang membaca `patients`. Status yang tampil dihitung:

| Status | Syarat |
|---|---|
| Sudah dicek staf | `staff_checked_at` terisi, dan nama serta tanggal lahir pasien belum berubah |
| Belum dicek | selain itu |

NIK atau pemiliknya berubah → pemeriksaan staf dikosongkan. Nama dan tanggal lahir pasien bisa diubah dari
banyak rute, jadi setiap pemeriksaan menyimpan nama dan tanggal lahir saat itu (`checked_name`, `checked_birth_date`). Saat dibaca, pemeriksaan yang datanya sudah berbeda dianggap "Belum dicek".

**NIK yang sudah tersimpan di tempat lain:**

- Dicek di produksi 30 Des 2026: kolom `patients.nik` tidak ada, dan tidak ada NIK di `patient_intake_submissions` (843 baris) maupun
  `patient_records`. Tidak ada data lama yang perlu dipindah.
- `patient_intake_submissions` juga bisa memuat NIK, dan `GET /api/patient-intake/my-intake` mengirimkannya utuh ke pemiliknya.
  Jawaban itu dibuat tersamar, dan `complete-profile-full` berhenti menulis NIK di sana. Baris lama tidak dihapus.

## Portal pasien

- **Pendaftaran** (`complete-profile.html`, `POST /api/patients/complete-profile`): kolom NIK wajib, dengan keterangan "NIK ada
  di KTP dan Kartu Keluarga". Server menolak bila kosong atau tidak valid.
- **Pasien lama:** saat membuka booking Klinik Privat tanpa NIK, formulir NIK tampil lebih dulu, lalu booking dilanjutkan.
  `POST /api/sunday-appointments/book` juga menolak dengan kode `NIK_REQUIRED`. Halaman lain tidak dikunci.
- **Profil:** NIK tersamar (`3500********0001`), tombol Ubah. Rute baru `GET|PUT /api/patient/identity`, tanpa cache, ID pasien
  dari token. Server tidak pernah mengirim NIK lengkap ke portal.
- Aplikasi Android lama sudah dinonaktifkan (`mobile-app-disabled.html`), jadi tidak dibuatkan layar NIK. Bila masih ada yang
  booking dari sana, pesannya: "Lengkapi NIK di sisiwanita.id sebelum booking."
- Akun uji dan demo dikecualikan dari kewajiban, kecuali akun uji yang disebut di `PATIENT_NIK_PATIENTS`.
- Bila status NIK gagal dibaca server, booking tetap diterima.
- `privacy-policy.html`: NIK dikumpulkan, tujuannya (identitas, dan pengiriman data kesehatan atas
  permintaan pasien), dan siapa yang bisa melihatnya. Terbit **sebelum** NIK pertama diminta.

## Staff panel

- Data pasien di Kelola Pasien: baris NIK tersamar, status, dan tanda NIK ganda.
- "Lihat NIK" menampilkan NIK lengkap dan dicatat di log aktivitas (tanpa angkanya). Izin `patients.edit`.
- "NIK sudah dicek": pilih KTP atau Kartu Keluarga. Mencatat nama staf dan waktu. Dapat dibatalkan.
- Staf dapat mengisi atau membetulkan NIK. Untuk pasien tanpa NIK tampil "NIK belum diisi".
- Gabung pasien: NIK akun utama dipakai; bila kosong diambil dari akun yang digabung. Hapus pasien ikut menghapus barisnya.

## Hubungan dengan robot Gambiran

Robot hanya menerima NIK `self`, dan tanggal lahirnya harus sama dengan baris RS. NIK di tabel baru juga ditambahkan ke daftar yang dihapus sebelum teks kartu darurat dikirim ke AI
(`EmergencyCard.loadIdentity`).

## Prasyarat yang sudah selesai

`PUT /api/patients/profile` dulu mengosongkan tanggal lahir dan umur bila keduanya tidak dikirim. Sudah diperbaiki dan aktif
sejak 30 Des 2026 (`a79ca4cfd`). Masih ada 28 pasien tanpa tanggal lahir; di 9 backup (Mar-Des 2026) tanggalnya juga kosong,
jadi mereka mengisinya lewat formulir NIK ini atau lewat staf.

## Sakelar dan tahapan

| Tahap | Isi | Sakelar |
|---|---|---|
| 1 | NIK di pendaftaran, Profil, dan staff panel; pemeriksaan staf | `PATIENT_NIK_LIVE`, percobaan `PATIENT_NIK_PATIENTS` |
| 2 | Kewajiban sebelum booking untuk pasien lama | `PATIENT_NIK_BOOKING_LIVE` |

Semua mati saat dipasang. Migrasi dijalankan sebelum kode. Mematikan sakelar mengembalikan perilaku lama; data tetap ada.

## Pengujian

- Aturan NIK: perempuan/laki-laki, tahun 2000-an, NIK ibu, umur tepat 17, tanpa NIK, tanpa tanggal lahir.
- NIK lengkap tidak ada di respons pasien, daftar staf, log, dan teks untuk AI.
- Booking: tanpa NIK ditolak, setelah diisi berhasil; walk-in, akun uji, dan sakelar mati tidak terpengaruh.
- Gabung dan hapus pasien; nama diubah setelah dicek.
- Simpan, tutup, buka lagi sebagai pasien di sesi baru (CLAUDE.md §9.5).

## Diserahkan ke pembangun

Nama rute staf dan tata letak.
