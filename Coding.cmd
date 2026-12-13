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
if not defined GAUGE_TOOLS if exist "runs\linux-tools.txt" set /p GAUGE_TOOLS=<"runs\linux-tools.txt"
echo Gauge - local coding study. Close other local servers and games before testing.
echo 1. Quick - one Gauge bug, two models and two harnesses, twice
echo 2. Full - five coding tasks, two models and two harnesses, twice
echo 3. Preview the full test plan
echo 4. Check the installed clients offline without loading a model
choice /c 1234Q /m "Select 1, 2, 3, 4, or Q to quit"
if errorlevel 5 exit /b 0
if not errorlevel 1 exit /b 0
if errorlevel 4 (
 "%NODE%" coding\study.mjs --check
) else if errorlevel 3 (
 "%NODE%" coding\study.mjs --config coding\study.example.json
) else if errorlevel 2 (
 "%NODE%" coding\study.mjs --config coding\study.example.json --execute
) else (
 "%NODE%" coding\study.mjs --config coding\transfer.json --execute
)
pause
