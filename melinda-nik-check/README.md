# Cek NIK ke BPJS (komputer RSIA Melinda)

Program kecil ini mengambil antrean NIK dari Sisiwanita tiap menit, mencocokkannya dengan BPJS VClaim, lalu mengirim balik
hasilnya saja. Pasien yang diambil hanya yang sudah menyetujui.

**Syarat:** satu komputer yang selalu menyala, tersambung internet, dengan [Node.js](https://nodejs.org) versi 20 ke atas.
Port jaringan tidak perlu dibuka.

## Pasang

1. Salin folder ini ke komputer Melinda, misalnya `C:\cek-nik`.
2. Buka PowerShell, lalu isi key BPJS **VClaim** (Cons ID, Secret Key, User Key). Key tampil sebagai bintang:

       cd C:\cek-nik
       node nik-check.js setup

3. Coba jalankan. Harus muncul "Layanan cek NIK berjalan":

       node nik-check.js

4. Supaya menyala sendiri setiap komputer hidup, buka PowerShell **sebagai Administrator**:

       schtasks /Create /TN "Cek NIK Sisiwanita" /SC ONSTART /RU SYSTEM /TR "cmd /c cd /d C:\cek-nik && node nik-check.js >> log.txt 2>&1"
       schtasks /Run /TN "Cek NIK Sisiwanita"

## Menghentikan

    schtasks /End /TN "Cek NIK Sisiwanita"
    schtasks /Change /TN "Cek NIK Sisiwanita" /DISABLE

Tanpa program ini Sisiwanita tetap berjalan; NIK hanya tetap "belum dicek" dan staf melihat KTP.

`settings.json` berisi key BPJS dan rahasia Sisiwanita. Jangan dikirim lewat chat atau disalin ke komputer lain.
