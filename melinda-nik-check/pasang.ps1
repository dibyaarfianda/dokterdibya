# Memasang program cek NIK di komputer RSIA Melinda. Jalankan di PowerShell sebagai Administrator:
#   powershell -ExecutionPolicy Bypass -File .\pasang.ps1
# Aman dijalankan ulang, misalnya untuk mengganti key BPJS.
$ErrorActionPreference = 'Stop'
$target = 'C:\cek-nik'
$task = 'Cek NIK Sisiwanita'

$me = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $me.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host 'Buka PowerShell dengan klik kanan, Run as administrator, lalu ulangi.'; exit 1
}
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { Write-Host 'Node.js belum ada. Pasang versi LTS dari https://nodejs.org, buka ulang PowerShell, lalu ulangi.'; exit 1 }
$major = [int]((& $node.Source --version).TrimStart('v').Split('.')[0])
if ($major -lt 20) { Write-Host 'Node.js terlalu lama. Pasang versi LTS dari https://nodejs.org, lalu ulangi.'; exit 1 }
if ($node.Source -like "$env:SystemDrive\Users\*") { Write-Host 'Node.js terpasang hanya untuk satu akun. Pasang dari https://nodejs.org untuk semua akun, lalu ulangi.'; exit 1 }

if (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue) { Stop-ScheduledTask -TaskName $task }

# Folder hanya untuk SYSTEM dan Administrators: di sini tersimpan key BPJS.
New-Item -ItemType Directory -Force $target | Out-Null
& icacls $target /setowner '*S-1-5-32-544' /T /Q | Out-Null
& icacls $target /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' /Q | Out-Null
if ($LASTEXITCODE -ne 0) { Write-Host 'Izin folder C:\cek-nik tidak bisa diatur. Tidak ada yang dipasang.'; exit 1 }
if ($PSScriptRoot -ne $target) {
    foreach ($file in 'nik-check.js', 'bpjs-vclaim.js', 'compare.js', 'prompt.js', 'pasang.ps1', 'README.md') { Copy-Item (Join-Path $PSScriptRoot $file) $target -Force }
    $given = Join-Path $PSScriptRoot 'settings.json'
    if ((Test-Path $given) -and -not (Test-Path (Join-Path $target 'settings.json'))) { Copy-Item $given $target }
}
& icacls "$target\*" /reset /T /Q | Out-Null

& $node.Source (Join-Path $target 'nik-check.js') setup
if ($LASTEXITCODE -ne 0) { Write-Host 'Belum dipasang.'; exit 1 }

# Menyala saat komputer hidup; tiap 15 menit dinyalakan lagi bila ternyata mati. Tanpa batas waktu.
$command = '/c ""{0}" "{1}\nik-check.js" >> "{1}\log.txt" 2>&1"' -f $node.Source, $target
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument $command -WorkingDirectory $target
$triggers = @(
    (New-ScheduledTaskTrigger -AtStartup),
    (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 15))
)
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew
$system = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount
Register-ScheduledTask -TaskName $task -Action $action -Trigger $triggers -Settings $settings -Principal $system -Force | Out-Null
Start-ScheduledTask -TaskName $task
Start-Sleep -Seconds 5
Get-Content (Join-Path $target 'log.txt') -Tail 3
Write-Host 'Selesai. Hapus folder asal yang Anda salin; yang dipakai hanya C:\cek-nik.'
