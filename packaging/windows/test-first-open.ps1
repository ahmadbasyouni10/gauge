#Requires -Version 5.1
# Run in its own Windows PowerShell process. No installer, trial or smoke mode.
param([ValidatePattern('\A[0-9a-f]{32}\z')][string]$CheckId = [guid]::NewGuid().ToString('N'))
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. "$PSScriptRoot\test-path.ps1"

function Read-GaugeOfferStamp([string]$Marker) {
    try {
        return [IO.File]::ReadAllText($Marker)
    } catch [IO.IOException] {
        # The bytes can be visible before Rust closes the file. Only sharing
        # and lock violations should wait for the next poll (Win32 32 and 33).
        if ($_.Exception.GetBaseException().HResult -notin 0x80070020, 0x80070021) { throw }
    }
}

function Test-GaugeMarkerSharing([string]$Folder) {
    # After the real launch, reproduce the race on an unrelated file. Match
    # Rust's sharing flags and leave the actual timestamp alone.
    $probe = Join-Path $Folder 'sharing-probe'
    $writer = [IO.File]::Open($probe, 'CreateNew', 'Write', 'ReadWrite, Delete')
    try {
        $writer.WriteByte([byte][char]'x')
        $writer.Flush()
        if ($null -ne (Read-GaugeOfferStamp $probe)) { throw 'Read the probe before the writer closed.' }
    } finally {
        $writer.Dispose()
    }
    if ((Read-GaugeOfferStamp $probe) -cne 'x') { throw 'Missed the probe after the writer closed.' }
}

function Wait-GaugeFirstOffer($Process, $Timer, [long]$Started, [string]$Marker) {
    while ($Timer.ElapsedMilliseconds -lt 60000) {
        $Process.Refresh()
        if ($Process.HasExited) { throw 'Gauge exited before the first offer.' }
        $script:stage = 'window'
        $stamp = if ($Process.MainWindowHandle -ne [IntPtr]::Zero -and $Process.MainWindowTitle -ceq 'Gauge') {
            $script:stage = 'marker'
            if ([IO.File]::Exists($Marker)) { Read-GaugeOfferStamp $Marker }
        }
        if ($null -ne $stamp) {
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

function Assert-GaugeLaunch($Process, [IntPtr]$Handle, [datetime]$Started, [string]$App) {
    $Process.Refresh()
    if ($Handle -eq [IntPtr]::Zero -or $Process.Handle -ne $Handle -or
        $Process.StartTime.ToUniversalTime() -ne $Started -or $Process.MainModule.FileName -ne $App) {
        throw 'Refusing to stop a process that cannot be identified as this Gauge launch.'
    }
}

function Close-GaugeLaunch($Process, [IntPtr]$Handle, [datetime]$Started, [string]$App) {
    if ($Process.HasExited) { return $false }
    Assert-GaugeLaunch $Process $Handle $Started $App
    if ($Process.CloseMainWindow() -and $Process.WaitForExit(10000)) { return $Process.ExitCode -eq 0 }
    # Never look up a replacement by name or PID. An unreadable identity or
    # failed permission check throws before we can force this test window shut.
    if (-not $Process.HasExited) {
        Assert-GaugeLaunch $Process $Handle $Started $App
        $Process.Kill()
        if (-not $Process.WaitForExit(5000)) { throw 'Gauge did not exit during cleanup.' }
    }
    return $false
}

function Test-GaugeFirstOpen {
    $script:stage = 'role'
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
        $PSVersionTable.PSVersion.Major -ne 5 -or -not [Environment]::Is64BitProcess) {
        throw 'Run this check with non-admin 64-bit Windows PowerShell 5.1.'
    }
    $script:stage = 'files'
    $shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Gauge.lnk'
    $app = Join-Path $local 'Programs\Gauge\gauge-desktop.exe'
    $cli = Join-Path $local 'Programs\Gauge\gauge.exe'
    foreach ($path in $shortcut, $app, $cli) {
        $file = Get-Item -LiteralPath $path -Force
        if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Expected regular installed files and a current-user shortcut.'
        }
    }
    $script:stage = 'shortcut'
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
    if ($link.TargetPath -ne $app -or $link.Arguments) { throw 'Unexpected shortcut target or arguments.' }
    foreach ($name in $saved.Keys) {
        if ($name -ne 'PSModulePath') { [Environment]::SetEnvironmentVariable($name, $null) }
    }
    $env:GAUGE_HOME = $folder
    $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $folder 'WebView2'
    $env:GAUGE_RECORD_FIRST_OFFER = 'shortcut'
    $marker = Join-Path $folder 'first-offer-ms'
    $script:stage = 'path'
    Invoke-GaugeSystemPath {
        $script:stage = 'launch'
        $timer = [Diagnostics.Stopwatch]::StartNew()
        $started = [DateTimeOffset]::UtcNow
        $process = Start-Process -FilePath $shortcut -PassThru
        if (-not $process) { throw 'The shortcut returned no process.' }
        try {
            $handle = $process.Handle
            $createdAt = $process.StartTime.ToUniversalTime()
            if ($createdAt -lt $started.UtcDateTime) {
                throw 'The shortcut returned a pre-existing process.'
            }
            try {
                $elapsed = Wait-GaugeFirstOffer $process $timer $started.ToUnixTimeMilliseconds() $marker
                $script:stage = 'close'
            } finally {
                $closed = Close-GaugeLaunch $process $handle $createdAt $app
            }
            if (-not $closed) {
                throw 'The installed Gauge window did not close cleanly on request.'
            }
        } finally {
            $process.Dispose()
        }
        # The CLI can initialize SQLite itself. Require the GUI's database first.
        $script:stage = 'profile'
        $db = Get-Item -LiteralPath (Join-Path $folder 'gauge.sqlite3') -Force
        if ($db.PSIsContainer -or ($db.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            $db.Length -lt 512 -or -not [IO.Directory]::Exists($env:WEBVIEW2_USER_DATA_FOLDER)) {
            throw 'Gauge did not initialize the separate database and browser profile.'
        }
        $script:stage = 'history'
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
$script:stage = 'startup'
try {
    # The parent can be PowerShell 7. Load only Windows PowerShell modules.
    $env:PSModulePath = "$PSHOME\Modules"
    $local = [Environment]::GetFolderPath('LocalApplicationData')
    $folder = Join-Path $local ("Gauge check " + [char]0x03a9 + " $CheckId")
    New-Item -ItemType Directory -Path $folder | Out-Null
    $created = $true
    $ready = Test-GaugeFirstOpen
    if ($PSBoundParameters.ContainsKey('CheckId')) {
        $script:stage = 'sharing'
        Test-GaugeMarkerSharing $folder
    }
    $result = "ok $ready"
    Write-Output "Gauge.lnk opened with no arguments. First enabled offer in $ready ms. Closed cleanly."
} catch {
    # Keep user paths and exception text out of the hosted log.
    $cause = $_.Exception.GetBaseException()
    $result = "Failed during $script:stage at line $($_.InvocationInfo.ScriptLineNumber) ($($cause.GetType().Name), $($cause.HResult))."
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
