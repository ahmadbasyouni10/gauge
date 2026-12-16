#Requires -Version 5.1
# Only the hosted controller can issue a step. runas may rebuild the environment.
# Take no executable path, command line or environment values from its arguments.
param([Parameter(Mandatory)][ValidatePattern('\A[0-9a-f]{32}\z')][string]$CheckId)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$env:PSModulePath = "$PSHOME\Modules"
. "$PSScriptRoot\test-path.ps1"

function Assert-GaugeRegularItem([string]$Path, [bool]$Directory = $false) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -ne $Directory -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected file type in the hosted check.'
    }
}

function Get-GaugeVerifiedImage {
    if ($mode -ceq 'install') {
        if ($request.name -cnotmatch '\AGauge-\d+\.\d+\.\d+-windows-x64-(?:offline|webview2-required)-setup\.exe\z') {
            throw 'Expected the checked installer.'
        }
        $distribution = [IO.Path]::GetFullPath("$PSScriptRoot\..\..\build\distribution")
        Assert-GaugeRegularItem $distribution $true
        $file = Join-Path $distribution $request.name
        if ((Test-Path -LiteralPath $dest) -or (Test-Path -LiteralPath $shortcut) -or
            (Test-Path -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\com.gauge.local')) {
            throw 'Expected an unused current-user installation.'
        }
    } else {
        $file = Join-Path $dest 'gauge-desktop.exe'
        Assert-GaugeRegularItem $dest $true
        Assert-GaugeRegularItem $shortcut
        $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
        if ($link.TargetPath -ne $file -or $link.Arguments) { throw 'The shortcut changed.' }
    }
    Assert-GaugeRegularItem $file
    if ($request.sha256 -cnotmatch '\A[0-9A-Fa-f]{64}\z' -or
        (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $request.sha256) {
        throw 'The checked executable changed.'
    }
    return $file
}

function Invoke-GaugeUserStep {
    $script:stage = 'files'
    $file = Get-GaugeVerifiedImage
    foreach ($name in [Environment]::GetEnvironmentVariables().Keys) {
        if ($name -match '^(GAUGE_|WEBVIEW2_|HF_|CARGO_|NODE_|GITHUB_|ACTIONS_|RUNNER_|OLLAMA_MODELS$|HUGGINGFACE_HUB_CACHE$)') {
            [Environment]::SetEnvironmentVariable($name, $null)
        }
    }
    $script:stage = 'path'
    Invoke-GaugeSystemPath {
        $script:stage = 'permission'
        if ($request.expires -le [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) {
            throw 'The hosted permission expired before launch.'
        }
        if ($mode -ceq 'install') {
            $script:stage = 'setup'
            $setup = Start-Process -FilePath $file -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
            return $setup.ExitCode
        }

        $script:stage = 'profile'
        $folder = [string]$launch.folder
        Assert-GaugeSmokeFolder $folder
        $env:GAUGE_HOME = $folder
        $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $folder 'WebView2'
        $env:GAUGE_RECORD_FIRST_OFFER = '1'
        if ($mode -cne 'smoke') { $env:GAUGE_USE_BUNDLED_CPU = '1' }

        $script:stage = 'launch'
        $started = [DateTime]::UtcNow
        $process = Start-Process -FilePath $shortcut -ArgumentList "--$mode" -WorkingDirectory $folder -PassThru
        if (-not $process) { throw 'The shortcut returned no process.' }
        try {
            if ($process.StartTime.ToUniversalTime() -lt $started -or $process.MainModule.FileName -ne $file) {
                throw 'The shortcut did not start the checked executable.'
            }
            $limit = if ($mode -ceq 'smoke') { 60000 } else { 720000 }
            if (-not $process.WaitForExit($limit)) { throw 'The installed app did not exit.' }
            return $process.ExitCode
        } finally {
            $process.Dispose()
        }
    }
}

$local = [Environment]::GetFolderPath('LocalApplicationData')
$dest = Join-Path $local 'Programs\Gauge'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Gauge.lnk'
$control = Get-GaugeControlFolder $CheckId
Assert-GaugeRegularItem $control $true
$ticket = Join-Path $control 'request.json'
Assert-GaugeRegularItem $ticket
# Claim before doing any work. A second invocation cannot repeat a transfer.
$claimed = Join-Path $control 'claimed.json'
[IO.File]::Move($ticket, $claimed)
$stage = 'role'
try {
    Assert-GaugeRestrictedHost
    $stage = 'permission'
    $launch = [IO.File]::ReadAllText($claimed) | ConvertFrom-Json
    $mode = $launch.mode
    $request = Read-GaugePermission $mode
    if ($request.id -cne $CheckId) { throw 'Unexpected hosted permission.' }
    $code = Invoke-GaugeUserStep
    $report = "$CheckId $mode $code"
} catch {
    $cause = $_.Exception.GetBaseException()
    $report = "Failed during $stage at line $($_.InvocationInfo.ScriptLineNumber) ($($cause.GetType().Name), $($cause.HResult))."
}
# Publish a complete report without exposing paths, account details or errors.
$pending = Join-Path $control 'result.tmp'
[IO.File]::WriteAllText($pending, $report)
[IO.File]::Move($pending, (Join-Path $control 'result.txt'))
