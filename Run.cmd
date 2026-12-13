@echo off
cd /d "%~dp0"
call "%~dp0PowerShell7.cmd" "%~dp0Run.ps1"
if errorlevel 1 pause
