@echo off
setlocal
cd /d "%~dp0"
set "NODE=%ProgramFiles%\nodejs\node.exe"
if exist "%NODE%" goto ready
for /f "usebackq delims=" %%P in (`powershell.exe -NoProfile -Command "(Get-AppxPackage 'OpenAI.CodexPrimaryRuntime*').InstallLocation"`) do if exist "%%P\dependencies\native\node\bin\node.exe" set "NODE=%%P\dependencies\native\node\bin\node.exe"
if exist "%NODE%" goto ready
echo Install Node.js 24 and read coding\INSTALL.md
pause
exit /b 1
:ready
"%NODE%" coding\suggest.mjs --interactive
pause
