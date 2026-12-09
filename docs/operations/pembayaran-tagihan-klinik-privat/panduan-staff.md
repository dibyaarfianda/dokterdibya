# Panduan Staff: Tagihan Klinik Privat dengan Pembayaran dari Portal Pasien

Berlaku mulai: **[tanggal fitur live]**. Untuk dokter, bidan, dan kasir Klinik Privat.

Inti perubahannya: **pasien memilih sendiri cara bayarnya di HP** (Virtual Account, QRIS, atau tunai). Kasir cukup mengonfirmasi tagihan, mencetak invoice, mengingatkan pasien untuk membuka portal, dan menerima uang tunai kalau pasien memilih tunai.

---

## Tutorial langsung di staff panel

Saat pertama kali membuka kartu tagihan Klinik Privat setelah fitur ini aktif, staff panel **menuntun Anda langkah demi langkah**: Konfirmasi, Cetak Invoice, membaca pilihan pasien, QR, sampai Tandai Lunas. Tutorial ini bisa diulang lewat tautan **"Lihat panduan"** di kartu tagihan.

## Ringkasan alur

```
Periksa → Tagihan disusun → [Konfirmasi] → [Cetak invoice] → Tagihan muncul di HP pasien
                                                                  │
                     ┌────────────────────────────────────────────┼────────────────────────┐
                     ▼                                            ▼                        ▼
              Virtual Account                                   QRIS                     Tunai
        (lunas otomatis saat masuk)                 (lunas otomatis saat masuk)    (kasir tandai lunas)
```

---

## Langkah kasir

### 1. Konfirmasi tagihan
Periksa isi tagihan, lalu tekan **Konfirmasi**. Pada tahap ini tagihan **belum terlihat** di HP pasien. Kartu tagihan menampilkan:
> *Belum terlihat di HP pasien. Cetak invoice untuk mengirim tagihan ke pasien.*

### 2. Cetak invoice
Tekan **Cetak Invoice**. Cetakan pertama sekaligus **mengirim tagihan ke HP pasien**, berupa pemberitahuan *"Tagihan Klinik Privat dr. Dibya"*. Kartu tagihan menampilkan:
> *Invoice dicetak. Tagihan sudah dikirim ke HP pasien.*

Mencetak ulang tidak mengirim pemberitahuan lagi.

### 3. Ingatkan pasien untuk membuka portal
Kalau pasien belum memilih cara bayar, kartu tagihan menampilkan:
> *Pasien belum memilih cara bayar. Minta pasien membuka portal dan memilih cara bayar.*

Contoh kalimat untuk pasien:
> "Bu, tagihannya sudah masuk ke HP. Silakan buka pemberitahuan dari portal, cek rinciannya, lalu tekan Bayar dan pilih Virtual Account, QRIS, atau tunai."

### 4. Lihat pilihan pasien di kartu tagihan

| Yang tampil di kartu tagihan | Artinya | Yang dilakukan kasir |
|---|---|---|
| *Pasien memilih bayar tunai (10.42)* | Pasien akan bayar tunai | Terima uang, lalu tekan **Tandai Lunas** |
| *Pasien sedang membayar online (VA BNI), belum masuk. Tanyakan dulu sebelum menerima tunai.* | Pasien sudah membuat VA atau QRIS | Tunggu. **Jangan terima tunai** sebelum bertanya ke pasien |
| QR code tampil di kartu tagihan | Pasien memilih QRIS dan QR masih berlaku | Kalau pasien kesulitan scan dari HP, tunjukkan layar ini atau cetak ulang invoice (QR ikut tercetak) |
| *Lunas otomatis, dibayar online (QRIS) 10.47* | Pembayaran online sudah masuk | Selesai. Tidak perlu menekan Tandai Lunas |

Saat pembayaran online masuk, staff panel juga menampilkan notifikasi *"Pembayaran online diterima…"*.

### 5. Kalau pasien membayar tunai
1. Terima uang sesuai **"Sisa dibayar"** di kartu tagihan. Saldo pasien sudah dipotong otomatis.
2. Tekan **Tandai Lunas**. Sistem mencatat pembayaran ini sebagai **Tunai**.

Kasir **tidak perlu memilih cara bayar**. Untuk tagihan utama, sementara ini tidak ada pembayaran debit atau transfer di meja kasir.

---

## Situasi khusus

**Pasien sudah membuat VA atau QRIS, lalu ingin bayar tunai**
- Minta pasien **tidak melanjutkan** pembayaran VA atau QRIS itu, lalu terima tunainya.
- Kalau VA atau QRIS itu tetap terbayar belakangan, uangnya masuk ke **saldo pasien** dan staff panel menampilkan peringatan. Tawarkan pencairan saldo, atau biarkan saldo dipakai di kunjungan berikutnya.

**Pasien tidak bisa scan QRIS dari galeri**
- Tunjukkan QR yang tampil di kartu tagihan, atau **cetak ulang invoice**. Selama QRIS pasien masih berlaku, QR ikut tercetak di invoice.
- QRIS berlaku **60 menit**. Kalau sudah lewat, pasien perlu memilih QRIS lagi di portal.

**Pasien tidak punya HP atau tidak bisa membuka portal**
- Terima tunai seperti biasa, lalu tekan **Tandai Lunas**.

**Tagihan diubah setelah dikirim ke pasien**
- Setelah perubahan disetujui, pasien otomatis menerima pemberitahuan lagi dengan nominal baru. Invoice tidak perlu dicetak ulang.

**Transfer dari bank lain gagal ("No. Rekening tujuan tidak valid")**
- Kemungkinan pasien memilih BI-FAST. Minta pasien mengulang transfer dengan **Realtime Online**.

**Tagihan tambahan**
- Alurnya sama: konfirmasi, cetak invoice, pasien memilih cara bayar. Pemberitahuannya berjudul *"Tagihan Tambahan Klinik Privat dr. Dibya"*.

---

## Closing
- Tagihan yang lunas lewat VA atau QRIS tercatat sebagai pembayaran dari saldo, sehingga tidak dihitung sebagai uang tunai di laci.
- Uang tunai di laci harus sama dengan tagihan yang ditandai lunas oleh kasir.
