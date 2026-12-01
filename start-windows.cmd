@echo off
rem Hearth: start the app on Windows (double-click or run from cmd/PowerShell).
rem Uses npm.cmd, so the PowerShell script execution policy does not matter.
rem After an update (git pull) dependencies are brought up to date first.
cd /d "%~dp0core"
call uv sync --quiet
if errorlevel 1 (echo uv sync failed & pause & exit /b 1)
cd /d "%~dp0desktop"
if not exist node_modules\.package-lock.json goto npmci
for /f %%i in ('powershell -NoProfile -Command "[int]((Get-Item package-lock.json).LastWriteTime -gt (Get-Item node_modules\.package-lock.json).LastWriteTime)"') do set NEWER=%%i
if "%NEWER%"=="1" goto npmci
goto run
:npmci
echo Updating app dependencies (npm ci)...
call npm.cmd install --no-audit --no-fund
if errorlevel 1 (echo npm ci failed & pause & exit /b 1)
:run
call npm.cmd run dev
if errorlevel 1 pause
