# Cek NIK ke BPJS

Program kecil ini mengambil antrean NIK dari Sisiwanita tiap menit, mencocokkannya dengan BPJS VClaim memakai akses RSIA
Melinda, lalu mengirim balik hasilnya saja. Pasien yang diambil hanya yang sudah menyetujui.

Berjalan di server Sisiwanita sebagai layanan `cek-nik` (keputusan dr. Dibya, 30 Des 2026; sebelumnya dirancang untuk
komputer di Melinda). Terpisah dari aplikasi web, dengan akun terbatas.

- **Pasang** (sekali, sebagai root): `bash /var/www/dokterdibya/melinda-nik-check/server/install.sh`
- **Isi atau ganti key:** `cek-nik-setup`. Key tampil sebagai bintang, diuji dulu, lalu disimpan di
  `/etc/cek-nik/settings.json` (hanya root).
- **Catatan kerja** (tanpa NIK dan nama): `journalctl -u cek-nik`
- **Hentikan:** `systemctl disable --now cek-nik`. Sisiwanita tetap berjalan; NIK hanya tetap "belum dicek".
- Setelah kode di folder ini berubah: `systemctl restart cek-nik`.

`settings.json` berisi key BPJS dan rahasia Sisiwanita. Jangan dikirim lewat chat, disalin, atau dimasukkan ke git.
