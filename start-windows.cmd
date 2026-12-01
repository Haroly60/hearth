@echo off
rem Hearth: start the app on Windows (double-click or run from cmd/PowerShell).
rem Uses npm.cmd, so the PowerShell script execution policy does not matter.
cd /d "%~dp0desktop"
call npm.cmd run dev
if errorlevel 1 pause
