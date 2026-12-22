# Monochrome

Desain staff panel dokterdibya.com dan PWA "DB Staff". Tidak berlaku untuk SISIwanita atau portal pasien.
Status 22 Desember 2026: contoh tampilan saja. Kode panel belum diubah dan rancangan tahap 1 belum disetujui.

- Kanvas: https://claude.ai/artifact/9YXLxSyEDgp9ESZRgvwu65 (pribadi)
- `gambar/`: hasil tangkapan layar tiap halaman. Anamnesa ada di gambar 7 (menggantikan gambar 3).
- `kanvas/`: berkas kanvas. `gen.py` dan `fan.py` membuatnya, dijalankan dari akar proyek:
  `python docs/design/monochrome/gen.py <folder yang berisi folder project>`
- Semua data pasien dan harga hanya contoh.

## Aturan gaya

- Hitam pekat berarti "sekarang": pasien yang diperiksa, tombol utama, menu aktif di HP.
- Warna: `#000000`, `#5C5C5C` teks abu-abu, `#B8B8B8` selesai, `#EDEDED` kerangka, `#F3F3F3` kelompok isi, `#FFFFFF`.
- Merah medis `#C8102E` hanya untuk alergi dan tanda bahaya, selalu dengan ikon dan tulisan. Batal, hapus, stok sedikit dan tagihan belum lunas tetap hitam putih.
- Huruf: Hanken Grotesk.
- Status dibedakan dengan bentuk: titik penuh diperiksa, cincin terkonfirmasi, cincin putus-putus menunggu, centang selesai, silang dibatalkan.

## Urutan pengerjaan yang diusulkan

1. Kerangka panel, halaman masuk, ikon dan warna PWA, menu bawah.
2. Klinik Privat dan halaman periksa.
3. Halaman lain.
