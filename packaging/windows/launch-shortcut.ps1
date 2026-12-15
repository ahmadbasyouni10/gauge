#Requires -Version 7.0
# smoke.mjs owns the fresh environment, deadline and result checks. Open the
# actual link through the Windows shell without changing its saved arguments.
param(
    [Parameter(Mandatory)][string]$Shortcut,
    [Parameter(Mandatory)][string]$App,
    [Parameter(Mandatory)][ValidateSet('smoke', 'smoke-test', 'smoke-default')][string]$Mode
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. "$PSScriptRoot\test-path.ps1"

if (-not $env:GAUGE_HOME -or $env:GAUGE_RECORD_FIRST_OFFER -cne '1' -or
    ($Mode -ne 'smoke' -and $env:GAUGE_USE_BUNDLED_CPU -cne '1')) {
    throw 'Use the smoke driver to prepare the shortcut test environment.'
}
if ($Shortcut -ne (Join-Path ([Environment]::GetFolderPath('Programs')) 'Gauge.lnk') -or
    $App -ne (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Programs\Gauge\gauge-desktop.exe')) {
    throw 'Expected the original current-user Gauge shortcut and installation.'
}
$link = (New-Object -ComObject WScript.Shell).CreateShortcut($Shortcut)
if ($link.TargetPath -ne $App -or $link.Arguments) { throw 'The Gauge shortcut changed before launch.' }
Invoke-GaugeSystemPath {
    $process = Start-Process -FilePath $Shortcut -ArgumentList "--$Mode" -WindowStyle Hidden -PassThru
    if (-not $process) { throw 'The Start menu shortcut did not launch Gauge.' }
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { exit $process.ExitCode }
}
$db = Get-Item -LiteralPath (Join-Path $env:GAUGE_HOME 'gauge.sqlite3') -Force
if ($db.PSIsContainer -or ($db.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $db.Length -lt 512) {
    throw 'The Start menu launch did not initialize the fresh profile.'
}
