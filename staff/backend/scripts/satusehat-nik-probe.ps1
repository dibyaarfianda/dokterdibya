# Uji akses SATUSEHAT produksi untuk mengecek NIK. Dijalankan sendiri oleh pemegang kode akses, dengan NIK miliknya:
#   powershell -ExecutionPolicy Bypass -File staff/backend/scripts/satusehat-nik-probe.ps1
# Hanya membaca. Kode akses dan NIK diketik di layar, tidak ditampilkan, tidak disimpan, tidak dikirim ke Sisiwanita.
# Dokumentasi: https://satusehat.kemkes.go.id/platform/docs/id/master-data/master-patient-index/rest-api-mpi/
param([string]$Base = 'https://api-satusehat.kemkes.go.id')
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Read-Secret([string]$Label) {
    $secure = Read-Host $Label -AsSecureString
    return (New-Object System.Net.NetworkCredential('', $secure)).Password.Trim()
}
# Pesan galat bisa memuat alamat yang berisi NIK, jadi hanya kode statusnya yang ditampilkan.
function Get-Status($Failure) {
    if ($Failure.Exception.Response) { return 'HTTP ' + [int]$Failure.Exception.Response.StatusCode }
    return 'tidak tersambung'
}

$clientId = Read-Secret 'Client ID (tidak tampil)'
$clientSecret = Read-Secret 'Client Secret (tidak tampil)'
$nik = (Read-Secret 'NIK Anda sendiri (tidak tampil)') -replace '[\s.]', ''
$name = (Read-Host 'Nama sesuai KTP, tanpa gelar').Trim()
$birth = (Read-Host 'Tanggal lahir (TTTT-BB-HH, contoh 1980-05-17)').Trim()
if ($nik -notmatch '^\d{16}$') { Write-Host 'NIK harus 16 angka.'; exit 1 }
$date = [datetime]::MinValue
if (-not [datetime]::TryParseExact($birth, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture, 'None', [ref]$date)) {
    Write-Host 'Tanggal lahir harus ditulis seperti 1980-05-17.'; exit 1
}
$wrongBirth = $date.AddDays(1).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)

try {
    $login = Invoke-RestMethod -Method Post -Uri "$Base/oauth2/v1/accesstoken?grant_type=client_credentials" `
        -ContentType 'application/x-www-form-urlencoded' -Body @{ client_id = $clientId; client_secret = $clientSecret }
} catch {
    Write-Host "1. Kode akses   : DITOLAK ($(Get-Status $_))"; exit 1
}
if (-not $login.access_token) { Write-Host '1. Kode akses   : DITOLAK (tidak ada token)'; exit 1 }
Write-Host '1. Kode akses   : AKTIF'
$headers = @{ Authorization = 'Bearer ' + $login.access_token }

function Find-Count([string]$Query) {
    try {
        $found = Invoke-RestMethod -Method Get -Uri "$Base/fhir-r4/v1/Patient?$Query" -Headers $headers
        return "$([int]$found.total) pasien ditemukan"
    } catch { return Get-Status $_ }
}
function Get-Query([string]$Name, [string]$Birth, [string]$Nik) {
    return 'name=' + [uri]::EscapeDataString($Name) + "&birthdate=$Birth&nik=$Nik"
}
Write-Host "2. Data benar   : $(Find-Count (Get-Query $name $birth $nik))   (diharapkan 1)"
Write-Host "3. Nama salah   : $(Find-Count (Get-Query 'Zzqx Bukan Nama' $birth $nik))   (diharapkan 0)"
Write-Host "4. Tanggal salah: $(Find-Count (Get-Query $name $wrongBirth $nik))   (diharapkan 0)"
Write-Host "5. NIK karangan : $(Find-Count (Get-Query $name $birth '9999995005950001'))   (diharapkan 0)"
Write-Host 'Kirimkan kelima baris di atas ke Claude. Tidak ada kode akses atau NIK di dalamnya.'
