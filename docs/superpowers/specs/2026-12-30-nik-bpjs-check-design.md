# Pencocokan NIK ke BPJS lewat komputer Melinda

> **Changed on 30 Dec 2026 (user decision):** the program runs on the Sisiwanita server as the service `cek-nik`, not on a Melinda
> computer. The keys are in a root-only file there. The rest of this design is unchanged.

Tanggal: 30 Desember 2026. Disetujui pengguna di chat ("Ya, bangun sekarang", lalu "langsung nyalakan").
Lanjutan dari `2026-12-30-patient-nik-design.md`.

## Tujuan

NIK, nama, dan tanggal lahir yang diketik pasien dicocokkan otomatis dengan data peserta BPJS, supaya staf tahu mana yang
sudah cocok dan mana yang perlu perhatian. Yang memastikan orangnya tetap KTP saat pasien datang.

**Bukan tujuan:** mengambil data peserta lain (nomor kartu, kelas, faskes), menahan pendaftaran atau booking, memberi tahu
pasien hasilnya, mengecek NIK ibu atau NIK yang diketik staf.

## Pendekatan

| Pilihan | Catatan |
|---|---|
| **A. Komputer Melinda menjemput antrean dari Sisiwanita (dipilih)** | Key BPJS tetap di Melinda; jaringan rumah sakit tidak perlu membuka port |
| B. Sisiwanita mengirim ke layanan di Melinda | Butuh alamat dan port terbuka di Melinda |
| C. Key BPJS di server Sisiwanita | Menyalin key Melinda ke server lain; ditolak |

## Alur

1. Formulir NIK punya kotak persetujuan yang tidak tercentang dan boleh dikosongkan. Pasien yang NIK-nya sudah tersimpan
   bisa menyetujui atau mencabutnya di Profil. Persetujuan dicabut = antrean dan hasil dihapus.
2. Komputer Melinda (`melinda-nik-check/`) tiap menit mengambil paling banyak 5 antrean: kode acak, NIK, nama, tanggal lahir.
   Tidak ada nomor pasien. Yang sudah dicek staf dengan KTP tidak dikirim.
3. Ia bertanya ke BPJS VClaim (`Peserta/nik/{nik}/tglSEP/{hari ini}`), membandingkan di tempat, dan mengembalikan hanya
   `match`, `mismatch`, `not_found`, atau `error`.
4. Sisiwanita menyimpan hasil hanya bila NIK belum berubah sejak diambil. Nama atau tanggal lahir berubah = hasil lama tidak
   berlaku dan pasien masuk antrean lagi. `error` dicoba lagi dengan jeda 15 menit sampai 24 jam, paling banyak 10 kali.

## Aturan cocok

Tanggal lahir harus sama. Nama dibandingkan tanpa gelar, sapaan, tanda baca, dan huruf besar/kecil: sama persis, atau semua
kata dari nama yang lebih pendek (minimal 2 kata) ada di nama yang lebih panjang. Selain itu `mismatch`.

## Tanda staf (Kelola Pasien dan Detail Pasien)

Urutan: NIK ibu perlu diganti > NIK ✓ (KTP/KK) > **Data berbeda, cek KTP** > **NIK cocok BPJS** > NIK belum dicek.
`not_found` tetap "NIK belum dicek", dengan keterangan "Tidak ditemukan di BPJS" di Detail Pasien.

## Data

Kolom baru di `patient_identities` (migrasi `20261231_patient_identity_bpjs.sql`, sebelum kode): `bpjs_consent_at`,
`bpjs_claim`, `bpjs_attempts`, `bpjs_next_at`, `bpjs_name`, `bpjs_birth_date`, `bpjs_result`, `bpjs_checked_at`.

## Pengaman

- `PATIENT_NIK_BPJS_LIVE=true`, `PATIENT_NIK_BPJS_SECRET` (minimal 32 karakter), `PATIENT_NIK_BPJS_PATIENTS` (kosong = semua).
  Tanpa ketiganya benar, kotak persetujuan tidak tampil dan pintu antrean menjawab 404.
- Pintu antrean `POST /api/nik-check/claim` dan `/result` memakai rahasia bersama itu, bukan akun.
- NIK tidak masuk log di kedua sisi. Program Melinda hanya mencatat jumlah dan kode jawaban.
- Program Melinda: jeda 2 detik antar pertanyaan, paling banyak 300 sehari, berhenti satu jam bila key ditolak.

## Belum selesai di luar kode

Izin tertulis RSIA Melinda dan jawaban BPJS bahwa akses VClaim boleh dipakai untuk pasien praktik pribadi belum ada. Pengguna
memutuskan tetap menyalakan. Mematikan: `PATIENT_NIK_BPJS_LIVE=false`, atau hentikan program di Melinda.
