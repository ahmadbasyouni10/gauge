@echo off
setlocal
set "PS7=%ProgramFiles%\PowerShell\7\pwsh.exe"
if exist "%PS7%" goto ready
for /f "usebackq delims=" %%P in (`powershell.exe -NoProfile -Command "(Get-AppxPackage 'OpenAI.CodexPrimaryRuntime*').InstallLocation"`) do if exist "%%P\dependencies\native\powershell\pwsh.exe" set "PS7=%%P\dependencies\native\powershell\pwsh.exe"
if exist "%PS7%" goto ready
echo PowerShell 7 is required. See https://aka.ms/powershell
exit /b 1
:ready
"%PS7%" -NoProfile -File %*
exit /b %errorlevel%
