# Exercise the actual installer and uninstaller without changing the current user install.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$DesktopExe,
    [string]$CliExe,
    [string]$PreviousInstaller,
    [switch]$KeepInstalled,
    [switch]$Launch,
    [switch]$DownloadTest
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($DownloadTest -and -not $Launch) { throw 'A CPU trial requires the installed application launch check.' }
$Installer = (Get-Item -LiteralPath $Installer).FullName
$DesktopExe = (Get-Item -LiteralPath $DesktopExe).FullName
$source = Split-Path -Parent $DesktopExe
$leaf = 'Gauge isolated ' + [char]0x03A9 + ' ' + [guid]::NewGuid().ToString('N')
$dest = Join-Path ([IO.Path]::GetFullPath([IO.Path]::GetTempPath())) $leaf
$arguments = "/S /ISOLATED /D=$dest"
$app = Join-Path $dest 'gauge-desktop.exe'
$record = Join-Path $dest 'gauge-install.ini'
$uninstaller = Join-Path $dest 'Uninstall.exe'
$fixture = Join-Path $dest 'saved-result.json'
$registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\com.gauge.local'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Gauge.lnk'

function Invoke-GaugeSetupTest([string]$File, [string]$Arguments, [int]$Expected = 0) {
    $process = Start-Process -FilePath $File -ArgumentList $Arguments -PassThru -Wait -WindowStyle Hidden
    if ($process.ExitCode -ne $Expected) {
        throw "Expected exit $Expected from $([IO.Path]::GetFileName($File)), got $($process.ExitCode)."
    }
}

function Get-GaugeRegistrationState {
    $values = if (Test-Path -LiteralPath $registration) {
        Get-ItemProperty -LiteralPath $registration | Select-Object DisplayName,DisplayVersion,InstallLocation,UninstallString,QuietUninstallString
    }
    $link = if (Test-Path -LiteralPath $shortcut) { (Get-FileHash -LiteralPath $shortcut).Hash }
    return (@($values, $link) | ConvertTo-Json -Compress)
}

function Assert-GaugePayload([string]$Expected, [string]$Installed) {
    if ((Get-FileHash -LiteralPath $Expected).Hash -ne (Get-FileHash -LiteralPath $Installed).Hash) {
        throw "Installed content differs for $([IO.Path]::GetFileName($Installed))."
    }
}

$before = Get-GaugeRegistrationState
if (Test-Path -LiteralPath $dest) { throw 'The isolated test directory already exists.' }
if (Test-Path -LiteralPath "$Installer.sha256") {
    $sum = (Get-Content -LiteralPath "$Installer.sha256" -Raw).Split(' ')[0]
    if ($sum -ne (Get-FileHash -LiteralPath $Installer).Hash) { throw 'Installer checksum mismatch.' }
}
if ($PreviousInstaller) {
    $PreviousInstaller = (Get-Item -LiteralPath $PreviousInstaller).FullName
    Invoke-GaugeSetupTest $PreviousInstaller $arguments
} else {
    Invoke-GaugeSetupTest $Installer $arguments
}
if ((Get-Content -LiteralPath $record -Raw) -notmatch '(?m)^scope=isolated\r?$') {
    throw 'The first install did not record isolated scope.'
}
[IO.File]::WriteAllText($fixture, '{"sentinel":true}')
$handle = [IO.File]::Open($app, 'Open', 'Read', 'Read')
try { Invoke-GaugeSetupTest $Installer $arguments 14 } finally { $handle.Dispose() }
Invoke-GaugeSetupTest $Installer $arguments
if ($PreviousInstaller) { Invoke-GaugeSetupTest $PreviousInstaller $arguments 16 }
Assert-GaugePayload $DesktopExe $app
$metadata = Get-Content -LiteralPath $record -Raw
if ($metadata -match '(?m)^loader=1\r?$') {
    Assert-GaugePayload (Join-Path $source 'WebView2Loader.dll') (Join-Path $dest 'WebView2Loader.dll')
    # Simulate a loader collision. A failed activation must restore all prior files.
    $originalRecord = [IO.File]::ReadAllBytes($record)
    try {
        [IO.File]::WriteAllText($record, $metadata.Replace('loader=1', 'loader=0'), [Text.Encoding]::ASCII)
        $old = Get-ChildItem -LiteralPath $dest -File -Force | Get-FileHash
        Invoke-GaugeSetupTest $Installer $arguments 18
        $restored = Get-ChildItem -LiteralPath $dest -File -Force | Get-FileHash
        if (Compare-Object $old $restored -Property Path,Hash) { throw 'Rollback failed to restore the old files.' }
    } finally { [IO.File]::WriteAllBytes($record, $originalRecord) }
}
if (-not $CliExe -and (Test-Path -LiteralPath (Join-Path $source 'gauge.exe'))) {
    $CliExe = Join-Path $source 'gauge.exe'
}
if ($CliExe) { Assert-GaugePayload $CliExe (Join-Path $dest 'gauge.exe') }
if ([IO.File]::ReadAllText($fixture) -ne '{"sentinel":true}') { throw 'An update changed the result fixture.' }
if ($before -ne (Get-GaugeRegistrationState)) { throw 'Isolated setup changed user registration.' }
if ($Launch) {
    if (-not $CliExe) { throw 'The launch check requires the installed CLI.' }
    $smoke = Join-Path $PSScriptRoot '..\smoke.mjs'
    & node $smoke $app --smoke
    if ($LASTEXITCODE -ne 0) { throw 'First-launch check failed.' }
    if ($DownloadTest) {
        & node $smoke $app --smoke-test
        if ($LASTEXITCODE -ne 0) { throw 'Installed CPU trial failed.' }
    }
}
if ($KeepInstalled) {
    # CI can now launch the installed application explicitly and own its lifetime.
    Get-Item -LiteralPath $app
    return
}

Invoke-GaugeSetupTest $uninstaller '/S'
$remaining = @(Get-ChildItem -LiteralPath $dest -Force)
if ($remaining.Count -ne 1 -or $remaining[0].FullName -ne $fixture -or [IO.File]::ReadAllText($fixture) -ne '{"sentinel":true}') {
    throw 'Expected only the untouched result fixture after uninstall.'
}
Invoke-GaugeSetupTest $Installer $arguments 15
if ($before -ne (Get-GaugeRegistrationState)) { throw 'Isolated uninstall changed user registration.' }
Remove-Item -LiteralPath $fixture
Remove-Item -LiteralPath $dest
Write-Output 'Isolated installation, locked update, replacement and uninstall checks passed.'
