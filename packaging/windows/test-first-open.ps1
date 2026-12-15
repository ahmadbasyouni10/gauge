#Requires -Version 5.1
# Run in its own Windows PowerShell process. No installer, trial or smoke mode.
param([ValidatePattern('\A[0-9a-f]{32}\z')][string]$CheckId = [guid]::NewGuid().ToString('N'))
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. "$PSScriptRoot\test-path.ps1"

function Wait-GaugeFirstOffer($Process, $Timer, [long]$Started, [string]$Marker) {
    while ($Timer.ElapsedMilliseconds -lt 60000) {
        $Process.Refresh()
        if ($Process.HasExited) { throw 'Gauge exited before the first offer.' }
        # The app creates the file before writing the timestamp. Wait for both.
        if ($Process.MainWindowHandle -ne [IntPtr]::Zero -and $Process.MainWindowTitle -ceq 'Gauge' -and
            [IO.File]::Exists($Marker) -and [IO.FileInfo]::new($Marker).Length -gt 0) {
            $stamp = [IO.File]::ReadAllText($Marker)
            # Windows PowerShell and Rust can read the wall clock at different
            # resolutions. Keep the strict deadline on both clocks.
            $observed = $Timer.ElapsedMilliseconds
            if ($stamp -cnotmatch '\A[0-9]{13}\z' -or [long]$stamp -lt $Started -or
                [long]$stamp - $Started -gt ($observed + 100) -or
                [long]$stamp - $Started -ge 60000 -or $observed -ge 60000) {
                throw 'Invalid or late first offer timestamp.'
            }
            return [long]$stamp - $Started
        }
        Start-Sleep -Milliseconds 50
    }
    throw 'Expected a visible Gauge window with an enabled test action in under 60 seconds.'
}

function Test-GaugeFirstOpen {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
        $PSVersionTable.PSVersion.Major -ne 5 -or -not [Environment]::Is64BitProcess) {
        throw 'Run this check with non-admin 64-bit Windows PowerShell 5.1.'
    }
    $shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Gauge.lnk'
    $app = Join-Path $local 'Programs\Gauge\gauge-desktop.exe'
    $cli = Join-Path $local 'Programs\Gauge\gauge.exe'
    foreach ($path in $shortcut, $app, $cli) {
        $file = Get-Item -LiteralPath $path -Force
        if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Expected regular installed files and a current-user shortcut.'
        }
    }
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    if ($link.TargetPath -ne $app -or $link.Arguments) { throw 'Unexpected shortcut target or arguments.' }
    foreach ($name in $saved.Keys) {
        if ($name -ne 'PSModulePath') { [Environment]::SetEnvironmentVariable($name, $null) }
    }
    $env:GAUGE_HOME = $folder
    $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $folder 'WebView2'
    $env:GAUGE_RECORD_FIRST_OFFER = 'shortcut'
    $marker = Join-Path $folder 'first-offer-ms'
    Invoke-GaugeSystemPath {
        $closed = $false
        $timer = [Diagnostics.Stopwatch]::StartNew()
        $started = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $process = Start-Process -FilePath $shortcut -PassThru
        if (-not $process) { throw 'The shortcut returned no process.' }
        try {
            # Keep the original handle through exit. Never search by name or PID.
            $null = $process.Handle
            if ([DateTimeOffset]::new($process.StartTime).ToUnixTimeMilliseconds() -lt $started) {
                throw 'The shortcut returned a pre-existing process.'
            }
            try {
                $elapsed = Wait-GaugeFirstOffer $process $timer $started $marker
            } finally {
                if (-not $process.HasExited -and $process.MainModule.FileName -eq $app) {
                    $closed = $process.CloseMainWindow() -and $process.WaitForExit(10000)
                }
            }
            if (-not $closed -or $process.ExitCode -ne 0) {
                throw 'The installed Gauge window did not close cleanly on request.'
            }
        } finally {
            $process.Dispose()
        }
        # The CLI can initialize SQLite itself. Require the GUI's database first.
        $db = Get-Item -LiteralPath (Join-Path $folder 'gauge.sqlite3') -Force
        if ($db.PSIsContainer -or ($db.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            $db.Length -lt 512 -or -not [IO.Directory]::Exists($env:WEBVIEW2_USER_DATA_FOLDER)) {
            throw 'Gauge did not initialize the separate database and browser profile.'
        }
        $history = & $cli history
        if ($LASTEXITCODE -ne 0 -or ($history -join '') -cnotmatch '\A\s*\[\s*\]\s*\z' -or
            (Test-Path -LiteralPath (Join-Path $folder 'models')) -or
            (Test-Path -LiteralPath (Join-Path $folder 'runtimes'))) {
            throw 'Expected no measurements or downloads on first open.'
        }
        return $elapsed
    }
}

$saved = @{ PSModulePath = $env:PSModulePath; GAUGE_HOME = $null; WEBVIEW2_USER_DATA_FOLDER = $null; GAUGE_RECORD_FIRST_OFFER = $null }
foreach ($name in [Environment]::GetEnvironmentVariables().Keys) {
    if ($name -match '^(GAUGE_|WEBVIEW2_|HF_|CARGO_|NODE_|GITHUB_|ACTIONS_|OLLAMA_MODELS$|HUGGINGFACE_HUB_CACHE$)') {
        $saved[$name] = [Environment]::GetEnvironmentVariable($name)
    }
}
$created = $false
try {
    # The parent can be PowerShell 7. Load only Windows PowerShell modules.
    $env:PSModulePath = "$PSHOME\Modules"
    $local = [Environment]::GetFolderPath('LocalApplicationData')
    $folder = Join-Path $local ("Gauge check " + [char]0x03a9 + " $CheckId")
    New-Item -ItemType Directory -Path $folder | Out-Null
    $created = $true
    $ready = Test-GaugeFirstOpen
    $result = "ok $ready"
    Write-Output "Gauge.lnk opened with no arguments. First enabled offer in $ready ms. Closed cleanly."
} catch {
    $result = "Failed at line $($_.InvocationInfo.ScriptLineNumber) ($($_.Exception.GetType().Name))."
    throw
} finally {
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name]) }
    # runas returns before its child exits. Publish only a complete result.
    if ($created -and $PSBoundParameters.ContainsKey('CheckId')) {
        $pending = Join-Path $folder 'result.tmp'
        [IO.File]::WriteAllText($pending, $result)
        [IO.File]::Move($pending, (Join-Path $folder 'result.txt'))
    }
}
