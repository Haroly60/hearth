# Hearth on Windows 11 (hub). Run in a NORMAL (not administrator) PowerShell from the project folder:
#   powershell -ExecutionPolicy Bypass -File scripts\windows-setup.ps1
# Installs uv, Node.js LTS, ffmpeg and Tailscale with winget (skips what is already there; machine-wide
# packages ask for elevation themselves via UAC), then the project's dependencies. Safe to re-run.
$ErrorActionPreference = "Stop"

function Fail($msg) {
  Write-Host ""
  Write-Host "ОШИБКА: $msg" -ForegroundColor Red
  exit 1
}

# winget refuses user-scope packages (uv, ffmpeg) from an elevated shell
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Fail "PowerShell запущен от администратора. Закрой его и запусти обычный PowerShell (без «Запуск от имени администратора») — winget сам попросит права, где они нужны."
}

if (-not (Test-Path "core\pyproject.toml") -or -not (Test-Path "desktop\package.json")) {
  Fail "запускай из папки проекта (где лежат core и desktop): cd `"$env:USERPROFILE\Music player`""
}

if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
  Fail "нет winget. Установи «App Installer» из Microsoft Store и запусти скрипт снова."
}

function Refresh-Path {
  $machine = [Environment]::GetEnvironmentVariable("Path", "Machine")
  $user = [Environment]::GetEnvironmentVariable("Path", "User")
  $links = Join-Path $env:LOCALAPPDATA "Microsoft\WinGet\Links"
  $uvbin = Join-Path $env:USERPROFILE ".local\bin"
  $ts = Join-Path $env:ProgramFiles "Tailscale"
  $env:Path = (@($machine, $user, $links, $uvbin, $ts) | Where-Object { $_ }) -join ";"
}

function Ensure($cmd, $id, $name) {
  Refresh-Path
  if (Get-Command $cmd -ErrorAction SilentlyContinue) {
    Write-Host "[ok] $name уже установлен" -ForegroundColor DarkGray
    return
  }
  Write-Host "[..] ставлю $name ($id)" -ForegroundColor Cyan
  winget install --id $id -e --accept-source-agreements --accept-package-agreements --silent
  $code = $LASTEXITCODE
  Refresh-Path
  if (Get-Command $cmd -ErrorAction SilentlyContinue) {
    Write-Host "[ok] $name" -ForegroundColor Green
    return
  }
  Fail "$name не установился (winget вернул код $code), команда «$cmd» не найдена. Попробуй вручную: winget install --id $id -e"
}

Ensure "uv"        "astral-sh.uv"         "uv (Python)"
Ensure "node"      "OpenJS.NodeJS.LTS"    "Node.js"
Ensure "ffmpeg"    "Gyan.FFmpeg"          "ffmpeg"
Ensure "tailscale" "Tailscale.Tailscale"  "Tailscale"

function Run($what, $dir, [scriptblock]$cmd) {
  Write-Host "[..] $what" -ForegroundColor Cyan
  Push-Location $dir
  try {
    & $cmd
    if ($LASTEXITCODE -ne 0) { Fail "$what завершилось с кодом $LASTEXITCODE (см. вывод выше)" }
  } finally {
    Pop-Location
  }
  Write-Host "[ok] $what" -ForegroundColor Green
}

# Hearth running = electron.exe / python.exe locked: npm ci / uv sync would fail with EPERM
$running = @(Get-Process electron,python -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$((Get-Location).Path)*" })
if ($running.Count) { Fail "Hearth сейчас запущен. Закрой его окно и запусти установку снова." }
Run "зависимости Core (uv sync)" "core" { uv sync }
$lock = Get-Item "desktop\package-lock.json"
$installed = Get-Item "desktop\node_modules\.package-lock.json" -ErrorAction SilentlyContinue
if ($installed -and $installed.LastWriteTime -ge $lock.LastWriteTime) {
  Write-Host "[ok] зависимости приложения уже актуальны" -ForegroundColor DarkGray
} else {
  Run "зависимости приложения (npm ci)" "desktop" { npm.cmd ci --no-audit --no-fund }
}

Run "сборка интерфейса" "desktop" { node scripts\launch.mjs --build-only }
& (Join-Path $PSScriptRoot "windows-shortcuts.ps1")

Write-Host ""
Write-Host "Готово. Запуск: ярлык Hearth в меню «Пуск» или на рабочем столе (первый запуск — до минуты)." -ForegroundColor Green
Write-Host "  Для разработки (с консолью): start-windows.cmd"
$policy = Get-ExecutionPolicy
if ($policy -in @("Restricted", "AllSigned", "Undefined")) {
  Write-Host ""
  Write-Host "PowerShell запрещает .ps1-скрипты (политика $policy), поэтому просто «npm» в PowerShell не сработает." -ForegroundColor Yellow
  Write-Host "Используй npm.cmd или разреши один раз (без прав администратора):"
  Write-Host "  Set-ExecutionPolicy -Scope CurrentUser RemoteSigned"
}
Write-Host "Затем: Настройки -> Синхронизация -> включить «Этот компьютер — главный»."
Write-Host "Когда Windows спросит про брандмауэр для python.exe — разрешить для частных сетей."
