# Rencana: Buat Gambar AI di Portal Pasien (Hotapi)

- **Tanggal:** 25 Desember 2026
- **Status:** DRAF. Belum disetujui, belum ada kode yang dibuat.
- **Langkah berikutnya:** persetujuan pemilik atas Tahap 1, lalu rencana implementasi.

## Tujuan

Pasien membuat gambar dari teks di portal. Portal memakai API Hotapi di belakang layar. Pasien tidak melihat nama, link, atau domain Hotapi.

Anggapan yang belum dikonfirmasi: gambar umum (kartu ucapan, dekorasi kamar bayi), bukan gambar medis.

## Permintaan pemilik

- Memakai API pembuatan gambar yang termurah.
- Pasien tidak boleh tahu layanan di belakangnya adalah Hotapi.
- Dimulai sebagai tes.
- Ada keuntungan dari pembelian pasien.
- Pemberian gratis tidak boleh mudah disalahgunakan.

Selain daftar ini, isi dokumen adalah usulan yang masih bisa diubah.

## Pendekatan

| Pilihan | Untung rugi | Keputusan |
|---|---|---|
| Server portal memanggil Hotapi | Key aman, nama Hotapi tersembunyi, biaya bisa dibatasi | **Diusulkan** |
| Browser pasien memanggil Hotapi | API key dan domain Hotapi terlihat | Ditolak |
| Link ke situs Hotapi | Bertentangan dengan permintaan | Ditolak |

## Tahap 1: tes khusus akun uji

**Yang dilihat pengguna:** halaman "Buat Gambar": tulis deskripsi, tunggu, lihat hasil, unduh. Tidak muncul untuk pasien lain.

**Aturan**

- Model: Seedream 5.0 Flash (`seedream-5.0-flash-spicy`), 24 kredit per gambar.
- Qwen Image 2.1 lebih murah (20 kredit), tetapi berlabel "Unrestricted" (tanpa sensor), jadi tidak dipakai untuk pasien.
- Hanya teks. Tidak ada unggah foto, USG, atau dokumen medis.
- Nama, nomor telepon, dan ID pasien tidak dikirim ke Hotapi.
- Maksimal 5 gambar per hari per akun, ditambah batas biaya harian total.
- Gambar gagal tidak mengurangi jatah, tetapi percobaan gagal dibatasi 3 kali per hari.
- Belum ada pembayaran.
- Teks di halaman: "Gambar diproses layanan AI pihak ketiga." Nama Hotapi tidak disebut.

**Alur server**

1. Periksa login pasien, daftar akun uji, dan jatah harian.
2. Kirim tugas ke Hotapi dengan `Idempotency-Key`, supaya kirim ulang tidak ditagih dua kali.
3. Cek status sampai selesai.
4. Salin gambar dari `cdn.hotapi.ai` ke penyimpanan privat klinik (R2).
5. Beri pasien link dari penyimpanan klinik. Link dan pesan error asli Hotapi tidak pernah dikirim ke browser.

**Sakelar di `.env` server (nama usulan)**

- `HOTAPI_API_KEY`: diisi sendiri oleh pemilik. Jangan lewat chat, screenshot, atau Git.
- `PATIENT_IMAGE_LIVE`: mati secara bawaan.
- `PATIENT_IMAGE_PATIENTS`: daftar ID akun uji. Pada Tahap 1, daftar kosong berarti tidak ada yang boleh.

**Tes dianggap berhasil bila**

- Akun uji bisa membuat, melihat, dan mengunduh gambar.
- Pasien lain ditolak oleh server, bukan hanya tombolnya disembunyikan.
- Kata "hotapi" tidak ada di halaman, respons API, link gambar, atau pesan error.
- Batas harian dan batas biaya bekerja.
- Biaya nyata per gambar cocok dengan saldo yang terpotong di Hotapi.

## Tahap 2: penjualan (belum disetujui)

Asumsi kurs Rp16.500 per dolar; modal sekitar Rp400 per gambar.

| Paket | Modal | Selisih sebelum biaya Duitku dan pajak |
|---|---|---|
| 10 gambar, Rp20.000 | ±Rp4.000 | ±Rp16.000 |
| 30 gambar, Rp50.000 | ±Rp12.000 | ±Rp38.000 |

- Pasien membayar rupiah lewat Duitku. Klinik mengisi saldo Hotapi secara terpisah.
- Jatah gambar dicatat terpisah dari Saldo Saya, karena saldo itu untuk tagihan klinik dan bisa dicairkan.
- Saldo Hotapi menipis: beri peringatan ke klinik. Hampir habis: hentikan penjualan.

**Gratis 1 gambar**

- Hanya pasien yang punya riwayat kunjungan klinik.
- Sekali seumur akun, dicatat di server.
- Batas total 50 gambar gratis per hari (sekitar Rp20.000).
- Perkiraan biaya bila 840 pasien memakainya: sekitar Rp336.000, sekali saja.

## Fakta Hotapi (dibaca 25 Desember 2026, belum dicoba)

- Alamat API: `https://api.hotapi.ai/v1`, header `Authorization: Bearer <key>`.
- Buat gambar: `POST /v1/seedream-5.0-flash-spicy/text-to-image`. Status: `GET /v1/tasks/{id}`.
- 1.000 kredit = $1. Isi saldo minimal $10: kartu, Apple Pay, atau USDT.
- Hasil disimpan 7 hari, lalu dihapus.
- Batas 60 permintaan per menit per organisasi.
- Tugas gagal dikembalikan 100%, tetapi penolakan oleh filter model bisa tetap ditagih.
- Ketentuan mengizinkan produk sendiri di atas API. Klinik wajib punya ketentuan untuk pengguna akhir dan saluran laporan penyalahgunaan.
- Tidak ditemukan ketentuan khusus data kesehatan, sehingga data medis tidak boleh dikirim.

Sumber: [harga](https://hotapi.ai/pricing), [cara kerja API](https://hotapi.ai/docs/guides/async-tasks), [ketentuan](https://hotapi.ai/legal/terms.md), [penggunaan yang diizinkan](https://hotapi.ai/legal/acceptable-use.md).

## Catatan untuk pembuat kode

- Kode dibaca pada `858044679`, 181 commit di belakang `origin/main`. Mulai dari `origin/main` terbaru dan periksa ulang.
- Route di bawah `/api/patient/`, dengan `verifyPatientToken` dan header no-store. Setiap route didaftarkan di `security/patientRouteAccess.js`.
- Penyimpanan lewat `services/r2Storage.js`. Folder gambar tidak boleh masuk `PUBLIC_FOLDERS`.
- Halaman baru wajib mengunci zoom dan menaikkan `CACHE_VERSION`.
- Skema input Seedream Flash (ukuran, resolusi) belum dibaca; ambil dari `https://api.hotapi.ai/docs/json`.

## Yang masih terbuka

1. Persetujuan Tahap 1.
2. Konfirmasi kegunaan gambar bagi pasien.
3. Saldo Hotapi $10 dan API key khusus tes.
4. Sebelum Tahap 2: izin Duitku untuk menjual paket gambar AI, tarif Duitku, dan pajak.
5. Sebelum dibuka ke pasien: kebijakan privasi dan ketentuan pengguna diperbarui; lama penyimpanan gambar di R2 ditentukan.
