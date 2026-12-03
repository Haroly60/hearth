# Hearth shortcuts in the Start menu and on the desktop (start without a terminal).
#   powershell -ExecutionPolicy Bypass -File scripts\windows-shortcuts.ps1
# Re-run after moving the program folder or after the icon changes (setup and the updater do it).
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Host "ОШИБКА: не найден node.exe (Node.js). Запусти сначала scripts\windows-setup.ps1" -ForegroundColor Red; exit 1 }

# The Start menu caches an icon by its file path, so pointing the shortcut at the same build\icon.ico
# keeps showing the old picture. Copy it under a name that carries a hash of its content: a new icon
# gets a new path (Start reads it at once), an unchanged one keeps the same file.
$src = Join-Path $repo "desktop\build\icon.ico"
$bytes = [IO.File]::ReadAllBytes($src)
$sha = [Security.Cryptography.SHA256]::Create()
$hash = (-join ($sha.ComputeHash($bytes) | ForEach-Object { $_.ToString("x2") })).Substring(0, 8)
$iconDir = Join-Path $env:LOCALAPPDATA "Hearth\icons"
New-Item -ItemType Directory -Force -Path $iconDir | Out-Null
$icon = Join-Path $iconDir "hearth-$hash.ico"
if (-not (Test-Path $icon)) { Copy-Item $src $icon }
Get-ChildItem $iconDir -Filter "hearth-*.ico" | Where-Object { $_.FullName -ne $icon } |
  ForEach-Object { Remove-Item $_.FullName -Force -ErrorAction SilentlyContinue }

# sizes inside the .ico (ICONDIR: count at offset 4, 16-byte entries from offset 6, width 0 = 256)
$have = @()
$count = [BitConverter]::ToUInt16($bytes, 4)
for ($i = 0; $i -lt $count; $i++) { $w = $bytes[6 + 16 * $i]; if ($w -eq 0) { $w = 256 }; $have += [int]$w }
$missing = @(16, 24, 32, 48, 64, 128, 256) | Where-Object { $have -notcontains $_ }
if ($missing) { Write-Host "Внимание: в icon.ico нет размеров $($missing -join ', ') — значок может быть размытым" -ForegroundColor Yellow }

$sh = New-Object -ComObject WScript.Shell
$targets = @(
  (Join-Path ([Environment]::GetFolderPath("Programs")) "Hearth.lnk"),
  (Join-Path ([Environment]::GetFolderPath("Desktop")) "Hearth.lnk")
)
foreach ($lnk in $targets) {
  $s = $sh.CreateShortcut($lnk)
  $s.TargetPath = Join-Path $env:WINDIR "System32\wscript.exe"
  $s.Arguments = "`"$repo\scripts\hearth.vbs`" `"$node`""
  $s.WorkingDirectory = $repo
  $s.IconLocation = "$icon,0"
  $s.Description = "Hearth — музыкальный плеер"
  $s.Save()
  Write-Host "[ok] $lnk" -ForegroundColor Green
}

# let Start re-read the shortcuts (it restarts by itself)
Stop-Process -Name StartMenuExperienceHost -Force -ErrorAction SilentlyContinue
Write-Host "Значок: $icon"
Write-Host "Готово: Hearth в меню «Пуск» и на рабочем столе. Можно закрепить на панели задач (правый клик по запущенной программе)."
