# Hearth on Windows 11 (hub). Run in PowerShell from the project folder:
#   powershell -ExecutionPolicy Bypass -File scripts\windows-setup.ps1
# Installs uv, Node.js LTS, ffmpeg and Tailscale with winget (skips what is already there),
# then the project's dependencies. Safe to re-run.
$ErrorActionPreference = "Stop"

function Have($cmd) { [bool](Get-Command $cmd -ErrorAction SilentlyContinue) }
function WingetInstall($id) {
  winget install --id $id -e --accept-source-agreements --accept-package-agreements --silent
}

if (-not (Have "uv"))        { WingetInstall "astral-sh.uv" }
if (-not (Have "node"))      { WingetInstall "OpenJS.NodeJS.LTS" }
if (-not (Have "ffmpeg"))    { WingetInstall "Gyan.FFmpeg" }
if (-not (Have "tailscale")) { WingetInstall "Tailscale.Tailscale" }

# winget changes PATH for new shells only
$env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")

Push-Location core;    uv sync;  Pop-Location
Push-Location desktop; npm ci;   Pop-Location

Write-Host ""
Write-Host "Готово. Запуск:  cd desktop; npm run dev" -ForegroundColor Green
Write-Host "Затем: Настройки -> Синхронизация -> включить «Этот компьютер — главный»."
Write-Host "Когда Windows спросит про брандмауэр для python.exe — разрешить для частных сетей."
