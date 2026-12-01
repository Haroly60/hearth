# Hearth shortcuts in the Start menu and on the desktop (start without a terminal).
#   powershell -ExecutionPolicy Bypass -File scripts\windows-shortcuts.ps1
# Re-run after moving the program folder.
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { Write-Host "ОШИБКА: не найден node.exe (Node.js). Запусти сначала scripts\windows-setup.ps1" -ForegroundColor Red; exit 1 }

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
  $s.IconLocation = "$repo\desktop\build\icon.ico,0"
  $s.Description = "Hearth — музыкальный плеер"
  $s.Save()
  Write-Host "[ok] $lnk" -ForegroundColor Green
}
Write-Host "Готово: Hearth в меню «Пуск» и на рабочем столе. Можно закрепить на панели задач (правый клик по запущенной программе)."
