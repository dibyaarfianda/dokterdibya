# Wajib Lapor Persalinan: kehamilan berjalan + data persalinan yang kosong

Tanggal: 20 Desember 2026. Memperluas "Laporan Akhir Kehamilan dari Pasien" (CLAUDE.md §49) dan "Birth Signals" (§71).

## Tujuan dan alasan

Klinik tidak tahu bagaimana banyak kehamilan berakhir. Pasien jarang kembali setelah melahirkan, sehingga catatan
kehamilan tetap "berjalan" lewat HPL, atau sudah ditutup tanpa tempat dan cara lahir. Pengguna (20 Des 2026) meminta
pasien yang belum ditandai lahir mendapat pertanyaan yang tidak bisa ditutup sebelum menjawab: sudah lahir, di RS mana,
cara lahir. Keputusan pengguna: **dua kelompok** ditanya, dan dibangun dengan **memperluas pop up laporan kehamilan
yang sudah ada** (cara 1).

Data produksi 20 Des 2026:

| Kelompok | Kehamilan | Pasien | Punya push |
|---|---|---|---|
| 1. Status `ongoing`, HPL lewat | 16 | 16 | 3 |
| 2a. `ended`, outcome `unknown` (HPL Jan–Nov 2026; 46 dari 49 tanpa `ended_on`, semua punya HPHT) | 49 | 46 | 5 |
| 2b/2c. `ended`, lahir, cara lahir atau tempat kosong, dalam 2 tahun | 268 | 267 | ~37 |

## Sasaran

- Kelompok 1 tetap memakai pop up yang ada (tanpa perubahan perilaku), ditambah push + bell agar pasien yang jarang membuka
  portal tetap tahu.
- Kelompok 2 mendapat jenis pertanyaan kedua di pop up yang sama: "Lengkapi data persalinan". Tidak bisa ditutup.
- Jawaban pasien hanya mengisi kolom yang kosong dan menandai kehamilan untuk dicek dokter/bidan.

## Bukan sasaran

- WhatsApp (aturan §76: hanya tiga jenis pesan pribadi; diputuskan lagi setelah melihat angka jawaban).
- Kehamilan yang selesai lebih dari 2 tahun lalu, atau tanpa tanggal sama sekali.
- Berat bayi untuk kelompok 2, kartu ucapan kelahiran, `birth_congratulations`, `pregnancy_outcomes`.
- Mengubah kolom yang sudah diisi staf. Mengubah aturan kelompok 1 (HPL/SC, "Masih hamil" 7 hari).

## Larangan (anti-goals)

- Kata-kata yang mengandaikan bayi lahir hidup kepada pasien yang hasil kehamilannya belum diketahui.
- Jawaban pasien menimpa data staf, membuat baris kehamilan baru, atau membuka kembali kehamilan yang sudah ditutup.
- Respons pasien yang menyebut hasil kehamilan yang dicatat klinik (aturan §46/§49: copy netral).

## Pendekatan

1. **Memperluas pop up yang ada (dipilih).** `GET /api/patient/pregnancy-report/status` menyebut jenis pertanyaan;
   `pregnancy-report-prompt.js` menggambar form yang sesuai. Satu pop up wajib di Beranda, gaya dan aturan tanggal
   sudah teruji. Biaya: berkas itu (540 baris) bertambah.
2. Pop up baru terpisah: kode lebih rapi, tetapi dua pop up wajib bisa berebut tampil dan UI ditulis dua kali.
3. Pop up notifikasi/pengumuman + halaman form: tercepat, tetapi bisa ditutup, jadi tidak memenuhi permintaan.

## Rancangan

### Siapa yang ditanya (server memutuskan, sekali per pembukaan halaman)

1. Jika aturan lama §49 bertanya untuk kehamilan `ongoing` terbaru → `kind: 'ongoing'` (respons sama seperti sekarang,
   plus `kind`). Kelompok 1 selalu didahulukan.
2. Jika tidak, kehamilan `ended` terbaru (urut `ended_on`/HPL/`hpht+280` menurun, lalu `id`) yang memenuhi **semua**:
   - tanggal acuan (`ended_on`, else `hpl`, else `hpht + 280`) ada dan ≥ hari ini − 2 tahun (WIB);
   - `outcome = 'unknown'`, **atau** `outcome IN ('lahir_hidup','lahir_mati')` dan (`delivery_method` kosong atau
     `delivery_place` kosong);
   - `patient_birth_report_at IS NULL` (belum pernah dijawab pasien);
   - gerbang kelompok 2 terbuka untuk pasien itu.
   → `kind: 'complete'`.
3. Selain itu `ask: false`.

Satu pertanyaan per pembukaan. Setelah menjawab, halaman dimuat ulang (perilaku `check()` sekarang), sehingga kehamilan
berikutnya (jika ada) ditanya berikutnya.

Respons `kind: 'complete'`:
`{ ask: true, kind: 'complete', pregnancy_id, need: { outcome, ended_on, place, method }, known: { ended_on, hpht },
label }`. `need.*` boolean = kolom itu kosong. `label` netral, contoh "Kehamilan dengan perkiraan lahir Maret 2026"
(dari HPL, else `ended_on`), tidak pernah menyebut outcome.

### Pop up `kind: 'complete'`

Judul "Lengkapi data persalinan". Subjudul memakai `label` + "Jawaban Ibu membantu dokter menjaga catatan Ibu tetap terbaru."
Tidak ada tombol tutup, klik latar tidak menutup, Escape tidak menutup (sama seperti `check()` sekarang).

- **Outcome belum diketahui** (`need.outcome`): pilihan "Sudah melahirkan", "Keguguran", "Hamil di luar kandungan"
  (kata yang sama dengan pop up §49), lalu field sesuai pilihan.
- **Sudah lahir / dipilih "Sudah melahirkan"**: field hanya yang `need`:
  - Tanggal lahir (jika `need.ended_on`).
  - Tempat bersalin (RS/klinik/bidan), teks bebas, wajib, maks 120 karakter (jika `need.place` atau outcome baru).
  - Cara lahir: Normal / SC (Caesar) / Vakum / Forceps (jika `need.method` atau outcome baru).
- **Keguguran / di luar kandungan**: tanggal (jika belum ada), tempat opsional.
- Ringkasan + "Ya, benar" sebelum mengirim (pola §49).
- Tidak ada tombol untuk melewati atau menolak pertanyaan (keputusan pengguna 20 Des 2026). Bila data klinik keliru,
  pasien tetap menjawab; jawaban yang bertentangan ditangani oleh keputusan 11.

Aturan tanggal = `normalizePatientReport`: tidak sebelum HPHT, tidak di masa depan, lahir 20–45 minggu, tidak > 45 minggu.
Jika baris sudah punya `ended_on`, tanggal tidak ditanya dan tidak diubah.

### Endpoint dan penyimpanan

`POST /api/patient/pregnancy-report` menerima `kind: 'complete'` + `pregnancy_id` + jawaban. Tanpa `kind` = perilaku lama.
Server membaca ulang baris dengan `FOR UPDATE`, menolak (409 "Data kehamilan sudah berubah. Muat ulang halaman.") bila baris
bukan milik pasien dari token, tidak lagi memenuhi aturan "siapa yang ditanya", atau sudah dijawab.

Penulisan (satu transaksi):
- Hanya kolom yang kosong saat dibaca: `outcome` (dari `unknown`), `ended_on`, `ga_weeks_at_end`, `term`,
  `delivery_method`, `delivery_place`. Outcome keguguran memakai `lossTypeForGa` (sama seperti §49).
- `status` tetap `ended`. `ended_by_patient` tidak diubah (itu khusus penutupan oleh pasien di §49; tombol "Buka kembali"
  tetap hanya untuknya).
- `needs_review = 1`, `review_reason = 'Dilengkapi pasien'`.
- Kolom baru `patient_birth_report` (JSON: jawaban mentah yang sudah divalidasi + daftar kolom yang diisi) dan
  `patient_birth_report_at` (DATETIME).
- `updated_by = 'patient:<id>'`. Activity log tanpa isi jawaban (hanya patient id + pregnancy id).

Respons pasien tidak pernah memuat outcome yang tersimpan.

### Push + bell (kedua kelompok)

Job harian 10:00 WIB (`appointmentScheduler.js`). Untuk tiap pasien yang saat itu akan ditanya (`status()` = ask),
kirim **sekali per siklus**:
- kelompok 1: siklus = tanggal snooze saat ini (atau `first`), jadi dikirim lagi setelah "Masih hamil" 7 hari habis;
- kelompok 2: sekali per kehamilan.

Kirim = satu baris `patient_notifications` (type `'system'`, judul "Mohon lengkapi data persalinan Ibu", tanpa isi,
link `/patient-menu.html`, **tanpa** `popup_on_open`) + `sendToPatient`. Klaim dulu di tabel baru
`pregnancy_report_pushes` (UNIQUE `pregnancy_id` + `cycle_key`) sebelum mengirim; gagal kirim tidak diulang.
Maks 100 pasien per jalan. Teks tidak pernah menyebut outcome.

### Gerbang (semua OFF saat deploy)

- `BIRTH_DETAILS_PROMPT_LIVE=true` membuka kelompok 2; `BIRTH_DETAILS_PROMPT_PATIENTS` = daftar pilot (kosong = semua).
- `PREGNANCY_REPORT_PUSH_LIVE=true` menyalakan job push (untuk kelompok 2 juga tunduk pada gerbang di atas).
- Kelompok 1 pop up tidak berubah dan tidak bergerbang.

### Staf

- "Riwayat perlu dicek" dan kartu riwayat kehamilan menampilkan alasan "Dilengkapi pasien" / "Jawaban pasien tidak
  cocok dengan tanggal" dan jawaban pasien (dari `patient_birth_report`), supaya staf tahu kolom mana yang berasal dari pasien.
- Tidak ada tombol baru: staf memperbaiki lewat "Ubah" seperti biasa.

### Migrasi

`2026122X_pregnancy_birth_details_report.sql`: kolom `patient_birth_report JSON NULL`, `patient_birth_report_at DATETIME NULL`
di `pregnancies`; tabel `pregnancy_report_pushes`. Dijalankan sebelum ff-merge (status endpoint membaca kolom baru).

## Keputusan yang saya ambil (cek saat membaca)

1. Batas 2 tahun dan kehamilan tanpa tanggal dilewati.
2. Pasien yang sudah menjawab tidak ditanya lagi untuk kehamilan itu, meski staf belum mengecek.
3. Tidak ada jalan keluar dari pop up wajib selain menjawab (keputusan pengguna).
4. Kehamilan berjalan selalu didahulukan; satu pertanyaan per pembukaan.
5. Push dikirim sekali per siklus, maks 100 per hari, tanpa WhatsApp.
6. Tempat bersalin teks bebas (bukan daftar RS).

7. "Normal" disimpan sebagai `'Spt B (Spontan)'`; SC/Vakum/Forceps dengan nilai `DELIVERY_METHODS` yang sama.
8. SC/Vakum/Forceps dari pasien: `delivery_indication = 'Menurut pasien, indikasi belum diisi'` (sama seperti
   pencatat pra-anamnesa, §63), hanya bila indikasi kosong.
9. `ga_weeks_at_end`/`term` yang kosong dihitung dari `ended_on` (lama atau dari jawaban) dan HPHT; tanpa HPHT tetap kosong.
10. Outcome sudah diketahui (termasuk `lahir_mati`): judul bagian netral "Tempat dan cara persalinan", tanpa pilihan
    outcome dan tanpa kata "melahirkan".
11. Outcome `unknown` dengan `ended_on` yang sudah ada: aturan rentang tanggal §49 tidak dipakai (tanggal bukan dari
    pasien). Bila jawaban bertentangan dengan usia kehamilan pada tanggal itu (lahir < 20 minggu, atau keguguran ≥ 20
    minggu), outcome **tidak** diisi; jawaban tetap disimpan di `patient_birth_report` dengan
    `review_reason = 'Jawaban pasien tidak cocok dengan tanggal'`. Pasien tidak terjebak.
12. "Buka kembali" (§49) juga mengosongkan `patient_birth_report` dan `patient_birth_report_at`.
13. Job push: kelompok 1 dulu, lalu kelompok 2, dalam batas 100. Push hanya butuh `PREGNANCY_REPORT_PUSH_LIVE`
    (kelompok 2 juga gerbangnya sendiri). Job tidak memeriksa kunci pra-anamnesa/modal kelahiran: pop up sendiri yang
    menunggu di halaman, seperti sekarang.
14. Hanya portal web (termasuk WebView aplikasi). Aplikasi Android native tidak diperbarui.

## Diserahkan ke pembangun

- Bentuk tepat respons dan nama fungsi, asal mengikuti kontrak di atas.
- Cara menampilkan jawaban pasien di kartu staf (ringkas, satu baris per kolom yang diisi).
- Versi aset pasien/staf dan uji browser (`tests/browser/`) mengikuti kebiasaan repo.
