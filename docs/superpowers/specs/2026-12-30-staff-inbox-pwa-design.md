# Aplikasi Inbox Pasien (PWA staf)

Tanggal: 30 Desember 2026. Status: disetujui dengan tambahan "Ingat password" (permintaan pemilik, 30 Desember 2026).

Tanda **[usulan]** = pilihan perancang yang belum dinyatakan pemilik. Yang tanpa tanda berasal dari permintaan pemilik atau dari kode yang ada.

## 1. Maksud

Pemilik meminta: "aplikasi khusus untuk menjawab inbox pasien, model PWA dan terintegrasi langsung, serta seamless dan tidak makan banyak memory di HP". Inbox yang dimaksud adalah **Inbox Pasien** (Percakapan → Inbox Pasien), ditunjukkan lewat gambar layar.

Alasan **[usulan, belum dikoreksi pemilik]**: pesan pasien harus cepat dijawab tanpa membuka panel staf yang berat.

## 2. Keadaan sekarang

- Satu percakapan pribadi per pasien (`community_chat_rooms.is_direct = 1`), dibaca bersama semua staf. API: `/api/community-chat/inbox`, `/rooms/:slug/messages`, `/rooms/:slug/read`.
- Halaman `public/pesan.html` dipakai pasien dan staf. Staf hanya mencapainya lewat iframe di panel (`staffBridge=1`), jadi seluruh panel harus dimuat.
- **Staf tidak menerima push** untuk pesan pasien biasa. `CommunityChatNotifications.notify` dan `PatientInbox.notifyPatient` hanya mengirim ke pasien. Pengecualian: jika pasien mengutip atau menyebut seorang staf, `CommunityChatAttention.notify` mengirim push DocBoard ke staf itu. Selain itu staf hanya melihat titik merah saat panel terbuka.
- **Panel staf menghapus semua service worker di `dokterdibya.com`**, bukan hanya miliknya: saat dibuka dengan `mobile=1` (`index-adminlte.html`), lewat "Perbarui Aplikasi" (`shell/actions.js`), dan lewat `refreshStaffApplication` (`shell/credentials.js`). Tanpa perbaikan, membuka panel di HP yang sama akan mematikan notifikasi aplikasi ini tanpa tanda apa pun.
- Login staf berlaku 7 hari (`routes/auth.js`, tidak ada setelan lain di `.env` server). Tidak ada cara mengeluarkan satu perangkat.
- Izin ditegakkan di server: `community_chat.view` untuk membaca, `community_chat.write` untuk mengirim.
- Volume produksi 30 Desember 2026: 14 percakapan, 49 pesan, 12 pesan pasien dalam 30 hari.

**Kelemahan yang harus diketahui:** volumenya kecil. Nilai utamanya datang dari notifikasi, bukan dari kecepatan aplikasi. Jika notifikasi tidak dinyalakan staf, aplikasi ini hampir tidak mengubah apa pun.

## 3. Tujuan

1. Staf menerima notifikasi HP saat pasien menulis di Inbox Pasien.
2. Mengetuk notifikasi langsung membuka percakapan itu, siap dibalas.
3. Balasan masuk ke percakapan yang sama dengan panel dan portal.
4. Ringan: seluruh berkas aplikasi ≤ 100 KB sebelum kompresi (di luar ikon), tanpa pustaka atau font dari luar.
5. Staf yang memakai aplikasi tidak diminta login ulang setiap minggu.

**Bukan tujuan tahap ini:** foto/berkas/suara, memulai percakapan baru, Tanya Dokter, Chat Bantuan, Chat Komunitas, Pesan WhatsApp, menghapus atau mengarsipkan percakapan, balasan otomatis atau AI.

**Yang membuatnya gagal walau berjalan:** pesan pasien ganda; staf mengira pesan terkirim padahal tidak; isi pesan medis terbaca di layar kunci; HP hilang yang tetap bisa membuka pesan pasien.

## 4. Cara yang dipertimbangkan

| Cara | Untung | Rugi |
|---|---|---|
| **A. Aplikasi kecil baru, server dan data yang ada (dipilih)** | Ringan, ikon sendiri, tidak menyentuh halaman pasien | Satu tampilan lagi yang harus dirawat |
| B. `pesan.html` dijadikan aplikasi | Paling cepat dibuat | Halaman yang sama dipakai pasien; perubahan untuk staf bisa mengganggu portal |
| C. Notifikasi saja di PWA panel staf | Perubahan paling kecil | Ketukan notifikasi tetap memuat seluruh panel; bertentangan dengan "tidak makan banyak memory" |
| D. Aplikasi Android asli | Kendali penuh | Pemasangan dan pembaruan terpisah, tidak jalan di iPhone |

A diajukan sebagai rekomendasi; pemilik menjawab pertanyaan terbuka tanpa keberatan. Persetujuan atas dokumen ini mencakup pilihan A.

## 5. Yang dilihat staf

Alamat: `https://dokterdibya.com/inbox-pasien/`. Nama dan ikon: "Inbox Pasien" **[usulan]**.

### 5.1 Masuk
- Email dan password staf yang sama, selalu diketik (atau diisi pengelola password HP) saat memasang di HP baru. Login panel yang masih tersimpan **tidak** diterima sebagai pengganti: kalau diterima, HP yang sudah dikeluarkan bisa masuk lagi dengan satu ketukan.
- **"Ingat password di HP ini"** (permintaan pemilik: "supaya tidak berkali-kali mencoba"), tercentang sejak awal:
  - Password disimpan oleh pengelola password HP, bukan oleh aplikasi. Formulir memakai `autocomplete="username"` dan `current-password`; di Chrome Android aplikasi juga meminta penyimpanan lewat `PasswordCredential` jika tersedia. Di iPhone, Safari/iCloud yang menawarkan. Staf tetap menekan "Simpan" pada tawaran HP.
  - Email terakhir diingat dan terisi sendiri. Password tidak pernah ditulis ke `localStorage`, IndexedDB, cache, atau log.
  - Jika dicentang, sesi 30 hari seperti bagian 8. Jika tidak, cookie berakhir saat aplikasi ditutup, sesi di server paling lama 12 jam, dan email tidak diingat (untuk HP pinjaman).
- Tombol "Lihat" pada kolom password. Password salah: "Email atau password salah.", email tetap terisi.
- Batas percobaan sama dengan login panel: 30 kali gagal per 15 menit per alamat IP (`authLimiter`). Tidak ada penguncian akun, seperti di panel sekarang.
- Akun tanpa `community_chat.view`: "Akun Anda belum punya akses Inbox Pasien."
- Akun yang wajib ganti password: diminta menggantinya di panel dahulu.

### 5.2 Daftar

```
Inbox Pasien                      [⚙]
[ Cari nama, ID, atau no. HP       ]
(Semua) (Menunggu balasan) (Belum dibaca)
---------------------------------------
EE  Erita Eka Anggraini        02-12
    Dokter saya udah …           (1)
    [Menunggu balasan] · 28 hari
---------------------------------------
```

- Urutan sama dengan panel: pesan terbaru di atas.
- Percakapan yang menunggu balasan menampilkan lamanya menunggu ("5 menit", "3 jam", "28 hari") **[usulan]**. Alasan: di gambar pemilik ada pesan 2 Desember yang masih menunggu dan tidak menonjol. Waktu dihitung dari pesan terakhir pasien.

### 5.3 Percakapan
- Kepala: nama, ID, nomor HP (tautan telepon). Isi sebagai teks biasa, dengan nama staf pada tiap balasan.
- 30 pesan terbaru dimuat; "Pesan sebelumnya" memuat 30 lagi.
- Kotak balas maksimal 2000 karakter. Tanpa `community_chat.write`, kotak balas diganti "Akun Anda hanya bisa membaca."
- **Status kirim:** "Mengirim…", lalu jam kirim, atau "Gagal. Ketuk untuk kirim ulang." Pesan gagal tetap di layar dan tetap ada setelah aplikasi ditutup. Jika ternyata sudah tersimpan di server, salinan gagalnya hilang sendiri dan tidak dikirim lagi.
- **Dua staf membalas bersamaan** **[usulan]**: karena semua staf diberi tahu, sebelum mengirim aplikasi mengecek balasan staf lain yang belum tampil. Jika ada: "Liza baru saja membalas. Tetap kirim?" Ini peringatan, bukan kunci.

### 5.4 Pengaturan
- Notifikasi hidup/mati untuk HP ini, dan "Kirim notifikasi uji". Tanda silang pada baris notifikasi di daftar hanya menyembunyikan baris itu 7 hari di HP ini; notifikasi dimatikan dari sini.
- Daftar perangkat sendiri dengan waktu terakhir dipakai, dan "Keluarkan".
- "Keluar".
- iPhone yang belum memasang aplikasi melihat langkah "Tambahkan ke Layar Utama", karena notifikasi hanya jalan setelah dipasang (iOS 16.4+).

## 6. Notifikasi

- **Penerima:** semua perangkat aktif milik staf yang masih aktif dan masih punya `community_chat.view` saat pesan dikirim. Setiap staf bisa mematikannya per perangkat.
- **Pemicu:** setiap pesan pasien di percakapan pribadi, lewat kedua jalur: `POST /inbox/start` dan `POST /rooms/:slug/messages`. Pesan staf dan Chat Komunitas tidak memicu.
- **Isi:** judul = nama pasien, isi = "Pesan baru di Inbox Pasien". Isi pesan tidak pernah ikut.
- Satu notifikasi per percakapan (tag = percakapan). Pesan berikutnya menggantinya dan berbunyi lagi.
- Berlaku 24 jam di layanan push. Langganan yang dijawab 404/410 dihapus. Gangguan sesaat (429, 5xx, tanpa jawaban) dicoba sekali lagi setelah 5 detik.
- Kegagalan push tidak menunda dan tidak menggagalkan penyimpanan pesan. Log hanya memuat id pesan dan jumlah, tanpa nama atau isi.
- Tidak ada jam tenang **[usulan]**: pasien hamil bisa menulis hal mendesak malam hari. Staf memakai mode Jangan Ganggu HP.
- Staf yang perangkat Inbox-nya aktif tidak lagi menerima push DocBoard untuk kutipan atau sebutan *yang ditulis pasien* di percakapan pribadi, supaya tidak berbunyi dua kali. Untuk pesan yang ditulis staf, aplikasi ini tidak berbunyi, jadi push DocBoard tetap dikirim. Staf lain tetap menerimanya.
- Setiap kali dibuka, aplikasi memeriksa langganan push-nya dan mendaftar ulang jika hilang. Jika izin HP dicabut, tampil "Notifikasi mati di HP ini." Izin diperiksa lagi setiap kembali ke aplikasi.
- **Pengingat:** dalam 3 hari terakhir sebelum sesi 30 hari habis, HP mendapat satu push per hari (09.00 WIB): "Buka Inbox Pasien supaya notifikasi tetap menyala." Ketukan membuka daftar. Membuka aplikasi memperpanjang sesi, jadi pengingat berhenti.
- Batas: jika staf lain sudah membalas, notifikasi di HP lain tidak hilang sendiri. Membuka satu percakapan hanya menutup notifikasi pasien itu; membuka daftar menutup semuanya.

## 7. Pembaruan pesan dan memori

- Tidak ada proses latar belakang dan tidak ada koneksi socket. Push membangunkan service worker, dan service worker menyuruh aplikasi yang terbuka memuat pesan baru.
- Selama layar terlihat, percakapan dicek tiap 10 detik (hanya pesan setelah id terakhir) dan daftar tiap 30 detik. Saat tersembunyi, semua pengecekan berhenti. Saat kembali, dimuat ulang sekali, termasuk 30 pesan terakhir agar pesan yang dihapus ikut hilang.
- Meninggalkan percakapan melepas pesannya dari memori.
- Isi pesan pasien **tidak disimpan** di HP. Yang disimpan hanya ketikan yang belum terkirim, dan dihapus saat keluar. Tanpa sinyal: "Tidak ada koneksi."
- Versi baru dimuat sendiri saat aplikasi dibuka kembali, tetapi tidak saat ada ketikan. Staf tidak pernah diminta menutup atau memuat ulang.

## 8. Sesi perangkat

- Setelah login, server membuat **sesi perangkat**: kode acak 32 byte dalam cookie `HttpOnly; Secure; SameSite=Strict; Path=/api/staff-inbox`. Database hanya menyimpan SHA-256-nya.
- Dengan "Ingat password", sesi berlaku 30 hari sejak terakhir dipakai dan diperpanjang tiap dipakai. Tanpa itu, paling lama 12 jam dan tidak diperpanjang (kolom `remember`).
- Aplikasi menukar cookie dengan token staf berumur 15 menit yang hanya ada di memori halaman. Isi token sama dengan token login biasa, sehingga API chat dan pemeriksaan izin yang ada bekerja tanpa jalur khusus.
- Tiap penukaran memeriksa: sesi tidak dicabut, belum kedaluwarsa, akun aktif, izin masih ada.
- Sesi dicabut oleh: "Keluar", "Keluarkan" dari perangkat lain, "Keluarkan" oleh pengelola akses, penonaktifan akun di Kelola Akses, dan setiap perubahan password staf. Mengaktifkan akun lagi tidak menghidupkan sesi lama. Push berhenti seketika; akses lewat aplikasi ini berhenti paling lambat 15 menit.
- **Batas:** ini tidak mengeluarkan login *panel staf* di HP yang sama. Login panel yang tersimpan tetap berlaku sampai 7 hari, seperti sekarang. Untuk HP hilang yang juga dipakai membuka panel, akunnya harus dinonaktifkan sementara di Kelola Akses, lalu passwordnya diganti, karena password juga bisa tersimpan di HP itu. Pencabutan login panel adalah pekerjaan terpisah.
- **Panel → Kelola Akses**, pada akun terpilih: "Perangkat Inbox Pasien" dengan nama perangkat, terakhir dipakai, dan "Keluarkan" (`access.manage`, tercatat di audit akses).

## 9. Server

**Migrasi** (dijalankan sebelum kode):
- Tabel `staff_inbox_devices`: `id`, `staff_id`, `token_hash` (unik), `label`, `created_at`, `last_used_at`, `expires_at`, `remember`, `revoked_at`, `push_enabled`, `push_endpoint`, `push_endpoint_hash` (unik, boleh NULL), `push_p256dh`, `push_auth`.
- Kolom `community_chat_messages.client_message_id` CHAR(36) NULL, unik bersama (`room_id`, `sender_type`, `sender_id`).

**API baru `/api/staff-inbox`** (no-store):

| Alamat | Masuk dengan | Guna |
|---|---|---|
| `POST /devices` | email + password staf, dan izin `community_chat.view` | membuat sesi perangkat dan cookie |
| `POST /session` | cookie | token 15 menit, nama, id, dan izin tulis |
| `DELETE /session` | cookie | keluar |
| `PUT /push`, `DELETE /push`, `POST /push/test` | cookie | notifikasi perangkat ini |
| `GET /push/key` | cookie | kunci VAPID yang sudah dipakai |
| `GET /devices`, `DELETE /devices/:id` | token staf | perangkat sendiri |

Rute yang memakai cookie juga mewajibkan header `X-Staff-Inbox: 1`. Semua rute didaftarkan di `accessControlRegistry.js`; izin `community_chat.view` diperiksa oleh layanan sesinya sendiri. Alamat push hanya diterima dari FCM, Mozilla, dan Apple (`validateSubscription` di `AssistantDafPushService.js`).

**Perubahan API chat yang ada** (tambahan; tanpa parameter baru, jawabannya tidak berubah):
- `GET /rooms/:slug/messages` menerima `before=<id>` atau `after=<id>`. Dengan `own_ids=1`, pesan milik pemanggil sendiri membawa `client_message_id`; id milik orang lain tidak pernah dikirim.
- `POST /rooms/:slug/messages` menerima `client_message_id` (UUID). Kiriman ulang dengan id yang sama mengembalikan pesan yang sudah tersimpan, tanpa pesan, notifikasi, atau push kedua.

- `POST /rooms/:slug/read` cukup dengan `community_chat.view` (sekarang `write`), supaya staf yang hanya bisa membaca dapat menandai pesan sudah dibaca. Rute ini hanya mengubah tanda baca milik staf itu sendiri. Berlaku juga di panel dan Chat Komunitas.

**Berkas aplikasi** di folder baru `staff-inbox/`, disajikan Nginx di `/inbox-pasien/` (blok `location` baru, no-store). Tidak ditaruh di `public/` karena folder itu juga menyajikan portal pasien, dan tidak di bawah `/staff/` karena alamat itu milik PWA panel. Halamannya `noindex` dengan CSP ketat.

**Sakelar:** `STAFF_INBOX_APP_LIVE=true`. Mati = semua `/api/staff-inbox` menjawab 404 dan tidak ada push. Ini juga cara mundurnya. Kode lama mengabaikan tabel dan kolom baru.

## 10. Panel staf

- Menu "Lainnya" di panel versi HP mendapat "Pasang Inbox Pasien di HP" **[usulan]**. Tidak ditaruh di halaman Inbox Pasien, karena halaman itu juga dipakai pasien.
- Kelola Akses mendapat daftar perangkat (bagian 8).
- Tiga tempat pembersihan service worker dan cache (bagian 2) dibatasi pada milik panel dan sisa lama di alamat utama, sehingga `/inbox-pasien/` tidak tersentuh. HP yang belum memuat versi panel baru masih bisa mematikan notifikasi sekali; aplikasi memulihkannya saat dibuka lagi.
- Versi panel naik satu dan mengikuti aturan staging rilis staf.

## 11. Pengujian

- **Unit:** sesi (dibuat, diperpanjang, kedaluwarsa, dicabut, akun nonaktif, izin dicabut, password diganti); penerima push; push tanpa isi pesan; kedua jalur pemicu; kiriman ulang; `before`/`after`; pasien ditolak di semua `/api/staff-inbox`; token panel ditolak di `POST /devices`; panel tidak menghapus service worker `/inbox-pasien/`; batas 100 KB.
- **Browser** (server lokal, API tiruan, 390×844): masuk dengan dan tanpa "Ingat password", password tidak ada di penyimpanan aplikasi, daftar, balas, gagal lalu kirim ulang, tutup lalu buka lagi, balasan staf lain, buka dari notifikasi, tanpa koneksi.
- **Database sementara di VPS:** migrasi dan alur sesi serta kiriman ulang.
- **Memori:** heap halaman dengan 200 pesan diukur dan dibandingkan dengan panel staf. Angkanya dilaporkan apa adanya.
- **HP asli:** Android dan, jika ada, iPhone. Termasuk: buka panel staf di HP yang sama, tekan "Perbarui Aplikasi", lalu pastikan notifikasi Inbox tetap datang. Pesan uji hanya dari akun uji milik pemilik (P2026510), bukan pasien nyata.
- Seluruh tes unit dibandingkan dengan commit dasar sebelum terbit.

## 12. Urutan terbit

1. Staging versi panel, lalu migrasi, lalu kode, lalu muat ulang backend dan Nginx (`nginx -t` dahulu). Sakelar mati.
2. Nyalakan, lalu uji di HP pemilik dengan P2026510.
3. Setelah berhasil, beri tahu staf cara memasang.

## 13. Diserahkan kepada pembangun

Susunan berkas, gaya visual (mengikuti Inbox Pasien yang ada: Inter diganti font sistem, hitam-putih), dan bentuk ikon.
