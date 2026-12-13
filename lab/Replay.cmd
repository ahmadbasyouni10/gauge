@echo off
setlocal
cd /d "%~dp0"
set "NODE=%ProgramFiles%\nodejs\node.exe"
if exist "%NODE%" goto ready
for /f "usebackq delims=" %%P in (`powershell.exe -NoProfile -Command "(Get-AppxPackage 'OpenAI.CodexPrimaryRuntime*').InstallLocation"`) do if exist "%%P\dependencies\native\node\bin\node.exe" set "NODE=%%P\dependencies\native\node\bin\node.exe"
if exist "%NODE%" goto ready
echo Install Node.js 24 to run the replay lab.
pause
exit /b 1
:ready
echo Run after gaming. Start one llama.cpp server first. Pause other conversations during the test.
echo The test replaces the prompt cache in slot zero. It does not edit your chat history.
set "PORT=8080"
choice /c 12Q /m "1 Qwen 9B on 8080, 2 Qwen4 on 8081, Q quit"
if errorlevel 3 exit /b 0
if not errorlevel 1 exit /b 0
if errorlevel 2 set "PORT=8081"
choice /c 123Q /m "1 Quick pair (4 requests), 2 Full matrix (32 requests), 3 Three repeats (96 requests), Q quit"
if errorlevel 4 exit /b 0
if not errorlevel 1 exit /b 0
if errorlevel 3 (
    "%NODE%" replay.mjs --port %PORT% --save --matrix --repeats 3
) else if errorlevel 2 (
    "%NODE%" replay.mjs --port %PORT% --save --matrix
) else (
    "%NODE%" replay.mjs --port %PORT% --save
)
pause
