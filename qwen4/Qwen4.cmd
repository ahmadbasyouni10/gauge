@echo off
setlocal
cd /d "%~dp0"
call "..\PowerShell7.cmd" "%~dp0Qwen4.ps1" -Action Menu
pause
