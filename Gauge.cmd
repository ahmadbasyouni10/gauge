@echo off
setlocal
cd /d "%~dp0"
set "NODE=%ProgramFiles%\nodejs\node.exe"
if exist "%NODE%" goto ready
for /f "usebackq delims=" %%P in (`powershell.exe -NoProfile -Command "(Get-AppxPackage 'OpenAI.CodexPrimaryRuntime*').InstallLocation"`) do if exist "%%P\dependencies\native\node\bin\node.exe" set "NODE=%%P\dependencies\native\node\bin\node.exe"
if exist "%NODE%" goto ready
echo Install Node.js 24 to run Gauge.
pause
exit /b 1
:ready
curl.exe -fsS http://127.0.0.1:4317/api/history >nul 2>nul
if errorlevel 1 start "Gauge" /min "%NODE%" server\app.mjs
for /l %%I in (1,1,12) do (
  curl.exe -fsS http://127.0.0.1:4317/api/history >nul 2>nul && goto show
  timeout /t 1 /nobreak >nul
)
echo Gauge could not start. Check port 4317.
pause
exit /b 1
:show
start "" http://127.0.0.1:4317/
