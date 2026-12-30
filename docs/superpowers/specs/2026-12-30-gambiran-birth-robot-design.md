# Robot Data Kelahiran RSUD Gambiran (lewat ONE)

Tanggal: 30 Desember 2026. Status: **menunggu persetujuan pengguna**. Belum ada kode dan belum ada request ke Medify.

## Tujuan dan alasan

Pasien Klinik Privat yang melahirkan di RSUD Gambiran jarang tercatat lengkap di klinik. Data kelahirannya dipakai untuk
**Ucapan Kelahiran** di staff panel dan **kartu kelahiran** di portal pasien. Robot membaca data itu dari Medify Gambiran
melalui ONE, lalu mengirimnya sebagai usulan. Dokter atau bidan yang menyetujui.

## Keputusan pengguna

1. Sesedikit mungkin request; tidak membebani server; tidak memaksa satu hal berulang kali.
2. Lewat ONE.
3. Sumber hanya **Ranap Kirana** dan **Rawat Jalan BKIA**. Yang lain tidak dibuka.
4. DPJP: dr. Dibya, dr. Tri Aji, dr. Latifa. (dr. Dibya tetap termasuk adalah tafsiran penulis; dikoreksi bila salah.)

## Bukan sasaran

- Ruangan, poli, dan DPJP lain; RSIA Melinda; RS Bhayangkara.
- Kasus bayi, CPPT, resep, penunjang, laporan operasi, APGAR, formulir SatuSehat.
- Data lama 2026. Itu pekerjaan terpisah dengan persetujuan dan hitungan request sendiri.
- Jadwal otomatis. Diputuskan setelah tahap tombol terbukti baik.

## Larangan (anti-goals)

- Kartu ucapan terbit, atau kehamilan ditutup, tanpa persetujuan dokter/bidan (CLAUDE.md §71).
- Ucapan selamat untuk bayi yang meninggal.
- Data pasien yang bukan pasien Klinik Privat tersimpan, tercatat di log, atau dikirim ke DokterDibya.
- Robot menulis apa pun ke Medify.

## Cara yang dipertimbangkan

| Cara | Untung rugi |
|---|---|
| **A. Daftar dulu, buka yang cocok saja (dipilih)** | 2 request daftar per jalan, lalu 1 halaman per ibu yang cocok |
| B. Cari per pasien | Minimal 1 request per kandidat, dan perlu nomor RM Gambiran yang sering belum ada |
| C. Hidupkan perayap COMM | Terlalu luas; pembacaan latarnya dijeda sejak 6 Okt 2026 (COMM `284432f`) |

## Yang boleh dibuka di Medify

Daftar ini ditulis di kode sebagai satu-satunya alamat yang diizinkan. Alamat lain ditolak sebelum dikirim.

| Permintaan | Isi | Per jalan |
|---|---|---|
| `GET /login`, `POST /login` dan pemeriksaan sesi dari klien ONE | sesi | sekali |
| `GET /api/rawatinap/transaksi/get`, `bangsal_id[]=14`, `dokter_id[]` tiga dokter | daftar Kirana | 1 (paling banyak 2 halaman) |
| `GET /api/rawatjalan/transaksi/get`, `poliklinik_id[]=5`, tiga dokter, `status_batal=all` | daftar BKIA | 1 (paling banyak 2 halaman) |
| `GET /kasus/{id}/alat-bantu/persalinan` | persalinan dan bayi | 1 per ibu yang cocok, dari daftar Kirana saja |

- ID dokter: dr. Dibya 795 (terbukti untuk rawat inap). dr. Latifa 955 dan dr. Tri Aji 1025 berasal dari daftar kamar
  operasi; berlakunya di dua daftar ini **perlu diuji**.
- Guna BKIA hanya satu: mengenali nomor RM Gambiran pasien Klinik Privat, supaya barisnya di Kirana bisa dicocokkan dengan
  pasti. Kasus BKIA tidak pernah dibuka.
- **Penyaring dokter BKIA belum terbukti.** Pada 18 Nov hasilnya 0 baris, tetapi dengan format `status_batal[]` yang salah.
  Format yang benar (24 Nov) baru dicoba untuk semua dokter. Jika uji tahap 1 menunjukkan penyaring tidak bekerja, langkah
  BKIA **dimatikan** dan ditanyakan ke pengguna. Robot tidak beralih sendiri ke "semua dokter".

## Alur satu kali jalan

1. Pengguna menekan "Ambil data kelahiran" di ONE. Paling sering sekali sehari.
2. ONE meminta kandidat ke DokterDibya. Tidak ada kandidat = selesai tanpa menyentuh Medify.
3. ONE login sekali, lalu membaca daftar BKIA: dari akhir jendela sukses terakhir sampai kemarin, paling lama 14 hari.
   Jalan pertama: 7 hari terakhir. Nomor RM dari pasien yang cocok pasti langsung dipakai di langkah berikut.
4. ONE membaca daftar Kirana menurut tanggal pulang untuk jendela yang sama.
5. Pencocokan di memori ONE. Baris yang tidak cocok langsung dibuang.
6. Untuk ibu yang cocok pasti dan belum pernah dibuka, ditambah kasus tertunda dari jalan sebelumnya: baca halaman persalinannya. Nomor RM di halaman harus sama dengan
   baris daftar; bila tidak, hasil dibuang dan dicatat sebagai gagal.
7. Hasil dikirim ke DokterDibya dan ringkasan jumlah ditampilkan (tanpa nama di log).

**Kandidat:** pasien dengan kunjungan Klinik Privat yang (a) punya kehamilan `ongoing` berusia ≥ 20 minggu, atau (b) punya
kehamilan yang berakhir ≤ 60 hari lalu dan kartu atau data bayinya belum lengkap. Yang dikirim: ID pasien, nama, tanggal
lahir, NIK, dan nomor RM Gambiran bila ada. ONE tidak menyimpan daftar kandidat. Kehamilan yang berakhir sebagai keguguran,
lahir mati, atau ektopik **bukan** kandidat.

**Catatan di ONE** hanya untuk ibu yang cocok pasti: ID kasus, ID pasien klinik, nomor RM, jumlah percobaan, status. Ini
dipakai untuk kasus tertunda dan percobaan kedua tanpa membaca daftar lagi. Setelah kasus selesai, nomor RM dihapus; ID kasus
tetap disimpan agar tidak pernah dibuka ulang.

**Cocok pasti:** nomor RM Gambiran yang sudah dikenal, atau NIK, atau nama lengkap + tanggal lahir yang sama persis, dan
tepat satu kandidat. Hanya nama yang sama: kasusnya **tidak dibuka** dan data RS-nya tidak disimpan atau dikirim. Layar ONE
hanya menyebut nama pasien klinik itu setelah jalan, supaya bisa diperiksa sendiri. Identitas apa saja yang ada di baris daftar
perlu diuji. Jika baris tidak memuat NIK maupun tanggal lahir, hanya pasien dengan RM yang dikenal bisa cocok otomatis.

## Batas beban

- Paling banyak **15 request** per jalan, login termasuk. Satu per satu, jeda ≥ 12 detik.
- Perkiraan biasa: 2 login + 2 daftar + jumlah ibu yang cocok. Ukuran daftar rawat inap 12-16 KB per baris (terukur),
  BKIA ~5 KB per baris (terukur). Ukuran halaman persalinan belum diketahui.
- Lebih dari 100 baris: halaman kedua. Lebih dari 200: berhenti, jendela tidak digeser, pengguna diberi tahu.
- Berhenti seketika, tanpa mengulang: 403, 429, sesi habis, timeout, 5xx, atau satu respons > 8 detik.
- Setelah berhenti, tombol terkunci sampai besok. Setelah **dua** jalan gagal berturut-turut, robot mati sampai pengguna
  menyalakannya lagi.
- Percobaan per kasus dicatat **sebelum** request dikirim, sehingga crash tidak menyebabkan pembacaan ulang.
- Isian kosong: dicoba sekali lagi paling cepat 7 hari kemudian. Setelah dua kali, kasus itu ditutup dan tidak pernah dibuka
  lagi. Staf tidak diberi tanda, karena ibu bisa saja dirawat tanpa melahirkan. Perawatan berikutnya adalah kasus baru.
- Robot memakai pengaman Gambiran yang sudah ada di ONE (`upstream-governor.js`), bukan pengaman sendiri. **Akibatnya:** satu
  403 pada robot juga menutup akses Gambiran di ONE untuk dokter selama 1 jam, dan 403 kedua dalam 24 jam menangguhkannya.
  Karena itu tombol dipakai di luar jam poli dan operasi.
- Bila batas 15 tercapai, sisa ibu yang cocok menunggu jalan berikutnya.

## Data yang diambil

| Data | Sumber | Bila kosong |
|---|---|---|
| Cara lahir | `macam_persalinan` | dokter/bidan mengisi |
| Jenis kelamin, berat, panjang, anak ke, hidup/mati | isian bayi di halaman yang sama | dokter/bidan atau ibu mengisi |
| Tanggal dan jam lahir | halaman yang sama bila ada (**belum pasti**) | tanggal diisi dokter/bidan saat menyetujui |
| Nama bayi, foto | tidak diambil | ibu mengisi di portal |

Formulir SatuSehat punya isian waktu persalinan, tetapi berada di halaman lain, jadi tidak dibuka. Untuk SC, tanggal dari
jadwal operasi milik klinik sendiri ditampilkan sebagai petunjuk (`birthPrefill` yang sudah ada), tanpa request.

Nilai yang tidak dikenali tidak ditebak; dikirim sebagai kosong.

## Bagian DokterDibya

- **Tabel `hospital_birth_proposals`** (migrasi baru): pasien, kehamilan, fasilitas, ID kasus RS, nomor RM RS, tanggal, jam,
  cara lahir, `babies` JSON (jenis kelamin, berat, panjang, hidup), status `pending|approved|rejected`,
  pemutus dan waktunya. Unik per fasilitas + ID kasus, sehingga kiriman ganda tidak membuat baris kedua.
- **Endpoint layanan:** ambil kandidat dan kirim usulan. Kunci API sendiri, terpisah dari kunci COMM.
- **Halaman Ucapan Kelahiran:** bagian "Usulan dari RSUD Gambiran" di atas daftar kartu, dengan tombol Setujui dan Tolak.
  Hanya dokter/bidan (`assertCanClose`). Formulir persetujuan terisi data usulan dan dapat diubah.
- **Bayi hidup wajib dipastikan.** Bila Medify kosong atau tidak dikenali, dokter/bidan harus memilih "Bayi hidup" per bayi.
  Tanpa itu Setujui tidak bisa ditekan.
- **Setujui**, dalam satu transaksi: menutup kehamilan, tempat lahir "RSUD Gambiran", dan mengisi kartu dengan tanggal, jam,
  jenis kelamin, berat, panjang. Bayi kembar mendapat satu kartu per bayi. `MarkDelivered` sekarang membuka transaksinya
  sendiri dan hanya membuat satu kartu, jadi intinya dipecah menjadi fungsi yang dipakai bersama; "Sudah Lahir" tetap sama.
- **Kehamilan yang sudah ditutup** memakai jalur terpisah: tidak ditutup lagi dan tidak menambah kartu bila kartunya sudah ada.
  Hasil `unknown` boleh menjadi `lahir_hidup` saat disetujui. Bila data RS berbeda dengan catatan klinik, keduanya ditampilkan
  dan tidak ada yang berubah otomatis.
- **Tidak menimpa:** isian yang sudah ada dari staf atau ibu tetap; hanya kolom kosong yang diisi.
- **Nomor RM** disimpan ke `patient_external_ids` begitu cocok pasti (dari BKIA atau Kirana), tanpa menunggu persetujuan
  kelahiran. RM yang bertentangan dengan yang tersimpan tidak menimpa.
- **Bayi meninggal atau lahir mati** (salah satu bayi): tidak ada usulan kartu. Hanya tanda netral untuk dokter/bidan di
  "Riwayat perlu dicek".

## Bagian portal pasien

`GET /api/patient/birth-pending` ditambah isian kartu yang sudah ada. Formulir "Lengkapi Data Kelahiran" sudah dapat
menampilkannya. Ibu memeriksa, menambah nama dan foto, menyimpan, lalu
kartu tampil seperti sekarang. Sebelum disetujui, portal tidak menampilkan apa pun.

- **Berat 3 digit diterima.** Sekarang server dan formulir hanya menerima 4 digit, sehingga ibu dari bayi < 1.000 gram tidak
  bisa menyelesaikan formulirnya. Batasnya menjadi 3-4 digit (perhatikan batas ukuran `patient-menu-shell.js`).
- **Kembar:** ibu mengisi formulir satu per satu. Beranda tetap menampilkan satu kartu, yaitu anak dengan nomor terbesar;
  kartu lainnya ada di Pengaturan. Menampilkan dua kartu di Beranda di luar pekerjaan ini.

## Aturan ONE dan izin

`AGENTS.md` ONE melarang polling latar belakang dan pembacaan pasien yang tidak dibuka pengguna. Tombol ini membaca ibu yang
cocok tanpa pengguna membukanya satu per satu. **Persetujuan dokumen ini berarti pengecualian sempit untuk tombol ini saja.**
Jadwal otomatis memerlukan persetujuan terpisah.

Data yang dibaca mencakup pasien dr. Tri Aji dan dr. Latifa dengan akun dr. Dibya. Disarankan ada izin tertulis RSUD Gambiran
untuk pembacaan otomatis ini. Dasar hukumnya belum diverifikasi.

## Tahapan

1. **Uji sekali**, atas izin pengguna: paling banyak 7 request. Login; daftar Kirana 5 baris dengan tanggal pulang dan tiga
   dokter; daftar BKIA 5 baris dengan tiga dokter; satu halaman persalinan dari kasus yang ditunjuk pengguna. Yang dicetak:
   jumlah baris, nama kolom, ukuran, ada/tidaknya isian. Tidak ada nama atau nilai. Yang gagal tidak dicoba dengan varian lain.
2. **Sesuaikan dokumen ini** dengan hasil uji, lalu bangun dan uji dengan data buatan.
3. **Tombol** selama 3-4 minggu; pengguna memeriksa setiap usulan dan catatan request.
4. **Jadwal mingguan** bila disetujui terpisah.

Cara kembali: matikan sakelar robot di ONE. Usulan yang belum diputuskan tidak berpengaruh pada kartu atau kehamilan.

## Pengujian

- ONE: alamat di luar daftar ditolak; batas 15; berhenti pada 403/429/timeout/5xx tanpa ulang; crash tidak membaca ulang;
  dua kali kosong = selesai; kasus tertunda dilanjutkan tanpa membaca ulang daftar; baris tidak cocok tidak tersimpan; nama saja tidak membuka kasus.
- DokterDibya: kiriman ganda; status hidup kosong menahan Setujui; keguguran bukan kandidat; isian staf/ibu tidak tertimpa; kembar; bayi meninggal; kehamilan sudah ditutup; hanya
  dokter/bidan; usulan tidak terlihat di portal.
- Portal: simpan, tutup, buka lagi sebagai pasien di sesi baru (CLAUDE.md §9.5).

## Diserahkan ke pembangun

Nama endpoint, bentuk tabel catatan di ONE, tata letak bagian usulan, dan teks ringkasan setelah jalan.
