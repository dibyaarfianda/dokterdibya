# Wajib Lapor Persalinan Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pop up laporan kehamilan yang sudah ada juga menanyakan tempat, tanggal, dan cara lahir untuk kehamilan `ended` yang datanya kosong (dalam 2 tahun), plus push + bell harian untuk kedua kelompok.

**Architecture:** Aturan murni di `PatientBirthDetailsRules.js`; `PatientPregnancyReportService` menambah `kind: 'complete'` pada `status()` dan cabang `submit()`. Form pasien di modul baru `birth-details-prompt.js` yang dipanggil oleh `pregnancy-report-prompt.js` saat `kind === 'complete'` (berkas lama tidak membesar). Job push harian baru `PregnancyReportPushJob.js`.

**Tech Stack:** Node/Express, MySQL (`dibyaklinik`), Jest (unit + fake DOM `vm`), vanilla JS portal.

**Spec:** `docs/superpowers/specs/2026-12-20-pregnancy-birth-details-prompt-design.md`

## Global Constraints

- Kelompok 1 (`kind: 'ongoing'`) berperilaku persis seperti sekarang; respons status hanya menambah `kind`.
- Pop up kelompok 2 tidak bisa ditutup: tanpa tombol tutup/lewati, klik latar dan Escape tidak menutup. Tidak ada jawaban "Data ini tidak sesuai".
- Jawaban pasien hanya mengisi kolom yang kosong saat dibaca `FOR UPDATE`; `status` tetap `ended`; `ended_by_patient` tidak diubah; tidak pernah insert baris, tidak menyentuh `birth_congratulations`/`pregnancy_outcomes`.
- `needs_review = 1`; `review_reason = 'Dilengkapi pasien'`, atau `'Jawaban pasien tidak cocok dengan tanggal'` (keputusan 11).
- Kolom baru `patient_birth_report` (JSON) dan `patient_birth_report_at` (DATETIME), migrasi `staff/backend/migrations/20261220_pregnancy_birth_details_report.sql` + tabel `pregnancy_report_pushes`. Tanpa `CREATE TABLE` runtime.
- Jendela: tanggal acuan `ended_on` → `hpl` → `hpht + 280`, harus ada dan ≥ hari ini − 2 tahun (WIB, hitungan hari kalender, tanpa `toISOString`).
- Cara lahir: Normal → `'Spt B (Spontan)'`, `'SC (Caesar)'`, `'Vakum'`, `'Forceps'`. SC/Vakum/Forceps dengan indikasi kosong → `delivery_indication = 'Menurut pasien, indikasi belum diisi'`.
- Teks pasien netral, tidak pernah menyebut outcome tersimpan. Outcome diketahui → judul bagian "Tempat dan cara persalinan".
- Pesan 409: `'Data kehamilan sudah berubah. Muat ulang halaman.'` (konstanta `STALE_MESSAGE` yang ada).
- Gerbang, semua OFF saat deploy: `BIRTH_DETAILS_PROMPT_LIVE=true` + `BIRTH_DETAILS_PROMPT_PATIENTS` (koma, kosong = semua); `PREGNANCY_REPORT_PUSH_LIVE=true`.
- Push: judul `'Mohon lengkapi data persalinan Ibu'`, isi kosong, link `/patient-menu.html`, type `'system'`, tanpa `popup_on_open`; maks 100 pasien per jalan; kelompok 1 dulu.
- Versi: pasien `20261220lapor1` (semua `?v=` dan `CACHE_VERSION`), staf versi berikutnya yang belum dipakai (saat menulis: `v604`; cek `origin/main` dan folder rilis sebelum bump).
- Commit tanpa baris Co-Authored-By (CLAUDE.md).

## Review Focus

- Pasien dengan dua kehamilan berkelayakan → yang ditanya yang terbaru, setelah dijawab berikutnya muncul (dikunci di Task 2).
- Kiriman ganda (dua tab) → kiriman kedua 409, bukan menulis dua kali (Task 2).
- Staf mengisi kolom di antara status dan kirim → kolom staf tidak ditimpa; jika baris tak lagi layak → 409 (Task 2).
- Respons `status`/POST tidak pernah memuat `outcome` atau isi `patient_birth_report` (Task 3).
- Job push dijalankan dua kali sehari / dua proses → satu push per siklus (Task 5).

---

### Task 1: Migrasi + aturan murni kelompok 2

**Files:**
- Create: `staff/backend/migrations/20261220_pregnancy_birth_details_report.sql`
- Create: `staff/backend/services/PatientBirthDetailsRules.js`
- Test: `staff/backend/tests/unit/PatientBirthDetailsRules.test.js`

**Interfaces:**
- Produces:
  - `referenceDate(row) -> 'YYYY-MM-DD' | null` (ended_on → hpl → hpht+280)
  - `needsOf(row) -> { outcome, ended_on, place, method }` (boolean, true = kosong; `outcome` true hanya jika `'unknown'`; `place`/`method` dihitung hanya untuk `lahir_hidup`/`lahir_mati` atau outcome `unknown`)
  - `isEligible(row, todayStr) -> boolean` (status `ended`, `patient_birth_report_at` null, dalam 2 tahun, dan outcome `unknown` atau lahir dengan `place`/`method` kosong)
  - `pickEligible(rows, todayStr) -> row | null` (terbaru menurut `referenceDate` desc, lalu `id` desc)
  - `labelOf(row) -> string` (`'Kehamilan dengan perkiraan lahir <Bulan YYYY>'` dari hpl, else ended_on, else hpht+280)
  - `normalizeBirthDetails(body, row, { today, patientId }) -> { cols, report }` — throws `PatientReportError(400, ...)`
  - `REVIEW_REASON_COMPLETED = 'Dilengkapi pasien'`, `REVIEW_REASON_MISMATCH = 'Jawaban pasien tidak cocok dengan tanggal'`, `PATIENT_INDICATION = 'Menurut pasien, indikasi belum diisi'`, `WINDOW_YEARS = 2`

Migrasi: `ALTER TABLE pregnancies ADD COLUMN patient_birth_report JSON NULL, ADD COLUMN patient_birth_report_at DATETIME NULL` (idempoten seperti migrasi lain di folder: cek `information_schema` atau pola yang dipakai `20261219_patient_health_events.sql`), dan `CREATE TABLE IF NOT EXISTS pregnancy_report_pushes (id BIGINT AUTO_INCREMENT PK, pregnancy_id BIGINT NOT NULL, patient_id VARCHAR(64) NOT NULL, cycle_key VARCHAR(32) NOT NULL, sent_at DATETIME NULL, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_prp_preg_cycle (pregnancy_id, cycle_key))`, collation tabel sama dengan `pregnancies`.

`normalizeBirthDetails` body: `{ answer: 'lahir'|'keguguran'|'ektopik', ended_on?, place?, delivery?: 'normal'|'sc'|'vakum'|'forceps' }`.
- Outcome diketahui (`need.outcome` false): `answer` diabaikan; wajib `place` bila `need.place`, wajib `delivery` bila `need.method`.
- Outcome `unknown`: `answer` wajib. `lahir` → `place` + `delivery` wajib; `ended_on` wajib bila baris tidak punya. Keguguran/ektopik → `ended_on` wajib bila kosong, `place` opsional.
- Tanggal dari pasien: aturan `normalizePatientReport` (≥ HPHT, ≤ hari ini, lahir 20–45 mg, ≤ 45 mg), pesan sama.
- Tanggal sudah ada di baris + outcome `unknown`: tanpa cek rentang; bila lahir < 20 mg atau keguguran ≥ 20 mg (ektopik tidak dicek) → `cols` tanpa outcome/term, `review_reason = REVIEW_REASON_MISMATCH`.
- `cols` hanya berisi kolom yang kosong di `row`; selalu `needs_review: 1`, `review_reason`, `patient_birth_report` (JSON string: `{ answer, ended_on, place, delivery, filled: [nama kolom] }`), `patient_birth_report_at` (diisi service), `updated_by: 'patient:<id>'`. `ga_weeks_at_end`/`term` dihitung bila kosong dan HPHT + tanggal ada (`gaWeeksAt`, `termForGa`, cap 127). Lahir → `outcome 'lahir_hidup'`. Keguguran → `lossTypeForGa(ga)`.

- [ ] **Step 1: Tulis uji yang gagal** — `PatientBirthDetailsRules.test.js`:
  - `isEligible`: true untuk unknown + ended_on null + hpl 2026-03-01 (today 2026-12-20); false bila `patient_birth_report_at` ada; false bila referensi 2024-12-19 (lebih 2 tahun); true untuk 2024-12-20; false bila status `ongoing`; false untuk lahir_hidup dengan method+place terisi; true untuk lahir_hidup tanpa place; false bila semua tanggal null.
  - `pickEligible`: dua baris layak (hpl 2025-06-01 dan 2026-05-01) → yang 2026.
  - `labelOf({hpl:'2026-03-10'})` → `'Kehamilan dengan perkiraan lahir Maret 2026'`.
  - `normalizeBirthDetails`: row lahir_hidup dengan method `'SC (Caesar)'`, place null, `{place:'RSIA Melinda'}` → `cols` memuat `delivery_place` saja dari kolom data (tidak ada `delivery_method`), `review_reason 'Dilengkapi pasien'`.
  - row unknown, hpht 2025-06-01, ended_on null, `{answer:'lahir', ended_on:'2026-03-05', place:'RS X', delivery:'normal'}` → `outcome 'lahir_hidup'`, `delivery_method 'Spt B (Spontan)'`, `ended_on '2026-03-05'`, `term` terisi, tanpa `delivery_indication`.
  - `delivery:'sc'` dengan indikasi kosong → `delivery_indication 'Menurut pasien, indikasi belum diisi'`; dengan indikasi terisi → tidak ada `delivery_indication` di `cols`.
  - row unknown dengan `ended_on` 38 mg setelah HPHT + `{answer:'keguguran'}` → tidak ada `outcome`, `review_reason 'Jawaban pasien tidak cocok dengan tanggal'`.
  - tanggal di masa depan → 400 `'Tanggal tidak boleh di masa depan.'`; lahir tanpa place → 400 `'Tempat bersalin wajib diisi.'`; `delivery:'x'` → 400 `'Cara persalinan tidak valid.'`; `answer` tak dikenal pada unknown → 400 `'Jawaban tidak valid.'`.
- [ ] **Step 2:** `cd staff/backend && JWT_SECRET=test node node_modules/jest/bin/jest.js --coverage=false tests/unit/PatientBirthDetailsRules.test.js` → FAIL (module not found).
- [ ] **Step 3:** Tulis migrasi dan `PatientBirthDetailsRules.js` (pakai `toDateString`, `dayNumber`, `gaWeeksAt`, `lossTypeForGa`, `termForGa`, `PatientReportError` dari modul yang ada).
- [ ] **Step 4:** Jalankan lagi → PASS.
- [ ] **Step 5:** Commit `feat(pregnancy-report): rules and migration for completing birth details`.

### Task 2: Service — status `kind` + submit `complete` + reopen

**Files:**
- Modify: `staff/backend/services/PatientPregnancyReportService.js`
- Test: `staff/backend/tests/unit/PatientPregnancyReportService.test.js`

**Interfaces:**
- Consumes: Task 1 exports.
- Produces:
  - `status(patientId) -> { ask, kind: 'ongoing'|'complete'|null, hpht, reason, pregnancy_id?, need?, known?: { ended_on }, label? }`
  - `submit(patientId, body)`: `body.kind === 'complete'` → `{ completed: true }`; selain itu perilaku lama.
  - `isBirthDetailsOpen(patientId, env = process.env) -> boolean` (gerbang `BIRTH_DETAILS_PROMPT_LIVE` + `BIRTH_DETAILS_PROMPT_PATIENTS`), diekspor dari service untuk Task 5.
  - Factory menerima `env` opsional (default `process.env`).

`status`: aturan lama dulu; bila `ask` → `kind 'ongoing'`. Jika tidak dan gerbang terbuka → `pickEligible(rows, today)` → `kind 'complete'` dengan `pregnancy_id`, `need`, `known.ended_on`, `hpht`, `label`, `reason: null`. Tanpa outcome di respons.
`submit` complete: dalam transaksi `SELECT_ALL FOR UPDATE`; baris = id `body.pregnancy_id` milik pasien; 409 `STALE_MESSAGE` bila tidak ada, gerbang tertutup, ada kehamilan ongoing yang sedang ditanya (status lama ask), `!isEligible`, atau bukan hasil `pickEligible`. `UPDATE ... WHERE id = ? AND status = 'ended' AND patient_birth_report_at IS NULL`; `affectedRows 0` → 409. `patient_birth_report_at = NOW()`. Log activity tanpa isi jawaban (pola logger yang ada: hanya `patientId`, `pregnancyId`).
`reopen`: tambah `patient_birth_report` dan `patient_birth_report_at` ke `REOPEN_NULL_COLUMNS`.

- [ ] **Step 1: Tulis uji yang gagal** (ikuti fake db di berkas uji yang ada):
  - gerbang tertutup → baris unknown layak tidak ditanya (`ask false`).
  - gerbang terbuka + kehamilan ongoing lewat HPL + baris unknown → `kind 'ongoing'`.
  - hanya baris layak → `kind 'complete'`, `pregnancy_id` = terbaru, respons tidak punya kunci `outcome`.
  - `BIRTH_DETAILS_PROMPT_PATIENTS='P9'` → P1 tidak ditanya.
  - submit complete sukses → SQL UPDATE berisi `patient_birth_report_at = NOW()` dan `AND patient_birth_report_at IS NULL`; `delivery_method` tidak ada di SET bila baris sudah punya.
  - submit kedua untuk baris yang sudah dijawab → 409 `'Data kehamilan sudah berubah. Muat ulang halaman.'`.
  - `pregnancy_id` pasien lain → 409.
  - submit complete saat baris bukan yang terbaru layak → 409.
  - reopen mengosongkan `patient_birth_report` dan `patient_birth_report_at`.
  - Uji lama tetap lulus.
- [ ] **Step 2:** jalankan berkas uji → FAIL.
- [ ] **Step 3:** Implementasi.
- [ ] **Step 4:** jalankan `PatientPregnancyReportService.test.js` dan `PatientPregnancyReportRules.test.js` → PASS.
- [ ] **Step 5:** Commit `feat(pregnancy-report): ask to complete ended pregnancies (gated)`.

### Task 3: Route meneruskan kind

**Files:**
- Modify: `staff/backend/routes/patient-pregnancy-report.js`
- Test: `staff/backend/tests/unit/PatientPregnancyReportRoutes.test.js`

**Interfaces:**
- Consumes: Task 2 `status`/`submit`.
- Produces: `GET /status` → `{ success, ask, kind, hpht, reason, pregnancy_id, need, known, label }` (kunci kelompok 2 hanya bila `kind === 'complete'`); `POST /` meneruskan body (tanpa `patient_id`), pesan sukses sama.

- [ ] **Step 1:** Uji: status `kind 'complete'` diteruskan dengan `need`/`label`; status lama tetap `{ask,hpht,reason}` + `kind 'ongoing'`; respons tidak pernah punya `outcome` walau service (fake) mengembalikannya; POST meneruskan `kind`/`pregnancy_id` dan membuang `patient_id`.
- [ ] **Step 2:** FAIL. **Step 3:** Implementasi (salin kunci eksplisit, bukan spread). **Step 4:** PASS. **Step 5:** Commit `feat(pregnancy-report): status route passes the question kind`.

### Task 4: Form pasien `birth-details-prompt.js`

**Files:**
- Create: `public/scripts/birth-details-prompt.js`
- Modify: `public/scripts/pregnancy-report-prompt.js` (di `check()`: `data.kind === 'complete'` → `global.BirthDetailsPrompt.open(data)`; jika modul tak ada → tidak membuka apa pun)
- Modify: `public/patient-menu.html`, `public/album-usg.html` (tambah `<script src="/scripts/birth-details-prompt.js?v=20261220lapor1"></script>` SEBELUM `pregnancy-report-prompt.js`), semua `?v=` → `20261220lapor1` di berkas `public/` yang memakai versi pasien, `public/sw.js` `CACHE_VERSION = '20261220lapor1'` dan tambah `'/scripts/birth-details-prompt.js'` ke daftar precache di samping prompt lama.
- Test: `staff/backend/tests/unit/BirthDetailsPromptUi.test.js` (salin harness fake DOM dari `PregnancyReportPromptUi.test.js`)

**Interfaces:**
- Consumes: respons status Task 3.
- Produces: `window.BirthDetailsPrompt = { open(statusData) -> boolean }`. POST `/api/patient/pregnancy-report` body `{ kind:'complete', pregnancy_id, answer?, ended_on?, place?, delivery? }`. Sukses → layar terima kasih dengan tombol "Tutup" yang memuat ulang halaman; 409 → pesan + muat ulang; 400 → pesan di form.

Pakai kelas CSS `ppr-*` dari prompt lama (gaya disuntik oleh `pregnancy-report-prompt.js`; modul baru memanggil `ensureStyle` lewat API kecil atau menyuntik gaya sendiri dengan id yang sama — pilih satu dan uji). Semua teks lewat `textContent`, ukuran px (tanpa vh).

Layar:
- Judul `'Lengkapi data persalinan'`; subjudul `label + '. Jawaban Ibu membantu dokter menjaga catatan Ibu tetap terbaru.'`.
- `need.outcome`: tombol `'Sudah melahirkan'`, `'Keguguran'`, `'Hamil di luar kandungan'`, lalu form.
- Outcome diketahui: langsung form dengan judul bagian `'Tempat dan cara persalinan'`.
- Field: tanggal (hanya bila `need.ended_on`), tempat (label `'Tempat bersalin (RS / klinik / bidan)'`, maks 120), cara lahir chip `Normal`, `SC`, `Vakum`, `Forceps` (bila perlu).
- Ringkasan + `'Ya, benar'` / `'Ubah'`.
- Tidak ada tombol tutup/lewati; klik overlay & Escape tidak menutup.

- [ ] **Step 1:** Uji: `open({kind:'complete', need:{outcome:true,ended_on:true,place:true,method:true}, label:'Kehamilan dengan perkiraan lahir Maret 2026', pregnancy_id:7})` menampilkan tiga pilihan dan tidak ada tombol bertuliskan Tutup/Nanti/Lewati; outcome diketahui (`need.outcome:false, place:true, method:false`) → judul bagian "Tempat dan cara persalinan", tidak ada field cara lahir, tidak ada kata "melahirkan"; klik overlay tidak menghapus kartu; alur lengkap mengirim body persis `{kind:'complete',pregnancy_id:7,answer:'lahir',ended_on:'2026-03-05',place:'RS X',delivery:'normal'}`; respons 400 menampilkan pesannya; `pregnancy-report-prompt.js` memanggil `BirthDetailsPrompt.open` saat `kind 'complete'` dan tetap membuka form lama saat `kind 'ongoing'`; kedua halaman memuat skrip baru sebelum prompt lama.
- [ ] **Step 2:** FAIL. **Step 3:** Implementasi + versi. **Step 4:** jalankan uji ini dan `PregnancyReportPromptUi.test.js` → PASS. **Step 5:** Commit `feat(portal): mandatory birth details prompt`.

### Task 5: Job push harian

**Files:**
- Create: `staff/backend/services/PregnancyReportPushJob.js`
- Modify: `staff/backend/services/appointmentScheduler.js` (cron `'0 10 * * *'` Asia/Jakarta, pola `startHealthReminderJob`)
- Test: `staff/backend/tests/unit/PregnancyReportPushJob.test.js`

**Interfaces:**
- Consumes: `createPatientPregnancyReportService(...).status`, `isBirthDetailsOpen`, `pushNotificationService.sendToPatient(patientId, title, body, data)`.
- Produces: `createPregnancyReportPushJob({ db, env, now, report, push, logger }) -> { run() -> { sent, skipped } }`; `runPregnancyReportPush()`.

Kandidat: pasien dengan `pregnancies.status='ongoing'` (kelompok 1) lalu pasien dengan baris `ended` yang cocok kasar (outcome unknown, atau lahir dengan place/method kosong, dalam 2 tahun) bila gerbang kelompok 2 terbuka; tiap pasien dicek dengan `status()`; hanya `ask` yang lanjut. `cycle_key`: kelompok 1 = `report_snoozed_until` (YYYY-MM-DD) atau `'first'`; kelompok 2 = `'complete'`. Klaim: `INSERT IGNORE INTO pregnancy_report_pushes (pregnancy_id, patient_id, cycle_key)`; `affectedRows 0` → lewati. Lalu insert `patient_notifications` (lihat kolom yang dipakai `HealthReminderJob.js`, type `'system'`, title tetap, message `''`, link `/patient-menu.html`), `sendToPatient`, `UPDATE ... SET sent_at = NOW()`. Gagal kirim dicatat (hitungan saja), tidak diulang. Berhenti setelah 100 pasien terkirim. Tidak jalan bila `PREGNANCY_REPORT_PUSH_LIVE !== 'true'`.

Catatan: kelompok 1 butuh `pregnancy_id` untuk klaim — `status()` kelompok 1 belum mengembalikannya; ambil dari baris ongoing yang dibaca job sendiri.

- [ ] **Step 1:** Uji: gerbang off → tidak ada query tulis; dua kali `run()` hari yang sama → satu notifikasi; snooze baru → kirim lagi; batas 100 (pasien ke-101 tidak dikirim); kelompok 1 sebelum kelompok 2; `status()` ask false → tidak dikirim; teks notifikasi persis `'Mohon lengkapi data persalinan Ibu'` dan tidak memuat outcome.
- [ ] **Step 2:** FAIL. **Step 3:** Implementasi + daftarkan cron (log `'[Scheduler] Pregnancy report push job started (daily 10:00 WIB; PREGNANCY_REPORT_PUSH_LIVE gated)'`). **Step 4:** PASS. **Step 5:** Commit `feat(pregnancy-report): daily push for unanswered birth questions (gated)`.

### Task 6: Staf melihat jawaban pasien + dokumentasi + versi staf

**Files:**
- Modify: `staff/backend/services/PregnancyEpisodeService.js` (`hydrate`: parse `patient_birth_report` dengan `parseJson(..., null)`)
- Modify: `staff/public/scripts/sunday-clinic/components/shared/pregnancy-history-card.js` (badge `'Dilengkapi pasien'` bila `patient_birth_report_at`; satu baris kecil "Menurut pasien: <tempat>, <cara>, <tanggal>" dari `patient_birth_report`; badge `'Jawaban pasien tidak cocok dengan tanggal'` bila `review_reason` itu)
- Modify: `staff/public/scripts/legacy/patient-tools.js` (riwayat kehamilan di modal kunjungan: `' (dilengkapi pasien)'` bila `patient_birth_report_at`)
- Modify: versi staf (`index-adminlte.html` semua `vNNN`, `staff/public/sw.js`), `CLAUDE.md` bagian baru "### 93. Wajib Lapor Persalinan (20 December 2026)" (ringkas: siapa ditanya, gerbang, tabel/kolom, push, versi, urutan deploy: migrasi sebelum ff-merge)
- Test: `staff/backend/tests/unit/PregnancyHistoryCardUi.test.js`

- [ ] **Step 1:** Uji: kartu dengan `patient_birth_report_at` + report `{place:'RS X',delivery:'sc',filled:['delivery_place']}` menampilkan "Dilengkapi pasien" dan "RS X"; semua teks di-escape (input `<b>` tampil sebagai teks); `hydrate` mengubah string JSON jadi objek.
- [ ] **Step 2:** FAIL. **Step 3:** Implementasi + versi + CLAUDE.md. **Step 4:** PASS. **Step 5:** Commit `feat(staff): show patient-completed birth details (staff vNNN)`.

### Task 7: Verifikasi menyeluruh

- [ ] **Step 1:** Seluruh unit suite lokal; bandingkan daftar gagal dengan base (15 suite lingkungan yang diketahui).
- [ ] **Step 2:** Skrip scratch-DB `staff/backend/scripts/verify-birth-details-isolated.js` (pola `verify-health-events-isolated.js`): jalankan migrasi dua kali; buat pasien dengan baris unknown + baris lahir tanpa tempat; `status` → baris terbaru; submit; baris kedua ditanya; submit ganda 409; kolom staf tidak tertimpa; job push dua kali → satu baris `pregnancy_report_pushes`.
- [ ] **Step 3:** Uji browser lokal `staff/backend/tests/browser/birth-details.cjs` (pola `health-events.cjs`, API tiruan, 390x844): pop up tampil, tidak tertutup lewat overlay/Escape, kirim, layar terima kasih.
- [ ] **Step 4:** Commit `test: birth details verifier and browser check`.
