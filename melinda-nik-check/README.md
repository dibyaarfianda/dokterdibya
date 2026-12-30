# Cek NIK ke BPJS (komputer RSIA Melinda)

Program kecil ini mengambil antrean NIK dari Sisiwanita tiap menit, mencocokkannya dengan BPJS VClaim, lalu mengirim balik
hasilnya saja. Pasien yang diambil hanya yang sudah menyetujui.

**Syarat:** satu komputer Windows yang selalu menyala dan tersambung internet, dengan [Node.js](https://nodejs.org) LTS
(versi 20 ke atas). Port jaringan tidak perlu dibuka.

## Pasang

1. Salin folder ini ke komputer Melinda.
2. Buka PowerShell **sebagai Administrator** di folder itu, lalu:

       powershell -ExecutionPolicy Bypass -File .\pasang.ps1

3. Isi Cons ID, Secret Key, dan User Key **VClaim**. Yang tampil hanya bintang. (Bila diminta "Rahasia Sisiwanita", isi dari
   server; folder yang sudah disiapkan tidak memintanya.)
4. Bila muncul "Layanan cek NIK berjalan", selesai. Hapus folder asalnya. Yang dipakai adalah `C:\cek-nik`, yang hanya bisa
   dibuka Administrator.

Ganti key: jalankan `C:\cek-nik\pasang.ps1` lagi dengan cara yang sama. Catatan kerja (tanpa NIK dan nama): `C:\cek-nik\log.txt`.

## Menghentikan (PowerShell sebagai Administrator)

    Stop-ScheduledTask "Cek NIK Sisiwanita"
    Disable-ScheduledTask "Cek NIK Sisiwanita"

Tanpa program ini Sisiwanita tetap berjalan; NIK hanya tetap "belum dicek" dan staf melihat KTP.

`settings.json` berisi key BPJS dan rahasia Sisiwanita. Jangan dikirim lewat chat atau disalin ke komputer lain.
