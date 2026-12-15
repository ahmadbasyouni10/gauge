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
. "$PSScriptRoot\test-path.ps1"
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
$cpu = Join-Path $dest 'cpu'
$server = Join-Path $cpu 'llama-server.exe'
$cpuPins = [ordered]@{
    'cpu\llama-server.exe' = $env:GAUGE_CPU_SHA256
    'llama-LICENSE.txt'    = $env:GAUGE_CPU_LICENSE_SHA256
    'llama-NOTICES.txt'    = $env:GAUGE_CPU_NOTICES_SHA256
}
$registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\com.gauge.local'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Gauge.lnk'

function Invoke-GaugeSetupTest([string]$File, [string]$Arguments, [int]$Expected = 0) {
    $process = Invoke-GaugeSystemPath {
        Start-Process -FilePath $File -ArgumentList $Arguments -PassThru -Wait -WindowStyle Hidden
    }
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

function Assert-GaugeInstallerChecksum([string]$File) {
    $sidecar = "$File.sha256"
    if (-not (Test-Path -LiteralPath $sidecar)) {
        if ($env:RUNNER_ENVIRONMENT -eq 'github-hosted' -or $env:GITHUB_ACTIONS -eq 'true' -or $env:CI -in @('1', 'true')) {
            throw 'CI requires a checksum file for each installer.'
        }
        return
    }
    # Both packaging generations write one SHA-256 and the exact basename.
    $line = [IO.File]::ReadAllText($sidecar)
    if ($line -cnotmatch '\A([0-9A-Fa-f]{64})  ([^\r\n]+)(?:\r?\n)?\z' -or
        $Matches[2] -cne [IO.Path]::GetFileName($File) -or
        $Matches[1] -ne (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash) {
        throw "Installer checksum or filename mismatch for $([IO.Path]::GetFileName($File))."
    }
}

function Assert-GaugeInstallRecord([string]$File) {
    $info = [Diagnostics.FileVersionInfo]::GetVersionInfo($File)
    $version = "$($info.ProductMajorPart).$($info.ProductMinorPart).$($info.ProductBuildPart)"
    $text = Get-Content -LiteralPath $record -Raw
    if ($text -notmatch '(?m)^scope=isolated\r?$' -or
        $text -notmatch '(?m)^version=(\d+\.\d+\.\d+)\r?$' -or $Matches[1] -ne $version) {
        throw "Expected an isolated Gauge $version install record."
    }
    return $version
}

function Assert-GaugeCpuPayload([switch]$Legacy) {
    $recordText = Get-Content -LiteralPath $record -Raw
    if ($Legacy -and $recordText -match '(?m)^cpu(?:_sha256)?=') {
        throw 'The previous installer unexpectedly wrote CPU ownership fields.'
    }
    if ($Legacy -or -not $env:GAUGE_CPU_SHA256) {
        if ($recordText -match '(?m)^cpu(?:=1|_sha256=)' -or (Test-Path -LiteralPath $cpu) -or
            (Test-Path -LiteralPath (Join-Path $dest 'llama-LICENSE.txt')) -or
            (Test-Path -LiteralPath (Join-Path $dest 'llama-NOTICES.txt'))) {
            throw 'Found an unexpected CPU bundle.'
        }
        return
    }
    if ($recordText -cnotmatch '(?m)^cpu=1\r?$' -or
        $recordText -cnotmatch '(?m)^cpu_sha256=([0-9a-f]{64})\r?$' -or $Matches[1] -cne $env:GAUGE_CPU_SHA256) {
        throw 'Installed CPU record does not match the compile-time pin.'
    }
    $files = @(Get-ChildItem -LiteralPath $cpu -Force)
    if ($files.Count -ne 1 -or $files[0].Name -cne 'llama-server.exe') {
        throw 'The installed CPU directory must contain only llama-server.exe.'
    }
    foreach ($relative in $cpuPins.Keys) {
        $installed = Join-Path $dest $relative
        $item = Get-Item -LiteralPath $installed -Force
        if ($item.Name -cne [IO.Path]::GetFileName($relative) -or $item.PSIsContainer -or
            ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Invalid installed CPU file at $relative." }
        Assert-GaugePayload (Join-Path $source $relative) $installed
        $hash = (Get-FileHash -LiteralPath $installed -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($hash -cne $cpuPins[$relative]) { throw "Installed SHA-256 mismatch for $relative." }
    }
}

function Assert-GaugeRejectedUpdate([int]$Expected, [string]$Setup = $Installer) {
    $old = Get-ChildItem -LiteralPath $dest -File -Force -Recurse | Get-FileHash
    Invoke-GaugeSetupTest $Setup $arguments $Expected
    $restored = Get-ChildItem -LiteralPath $dest -File -Force -Recurse | Get-FileHash
    if (Compare-Object $old $restored -Property Path,Hash) { throw 'Rejected update changed installed files.' }
}

$before = Get-GaugeRegistrationState
if (Test-Path -LiteralPath $dest) { throw 'The isolated test directory already exists.' }
Assert-GaugeInstallerChecksum $Installer
if ($PreviousInstaller) {
    $PreviousInstaller = (Get-Item -LiteralPath $PreviousInstaller).FullName
    Assert-GaugeInstallerChecksum $PreviousInstaller
}
$first = if ($PreviousInstaller) { $PreviousInstaller } else { $Installer }
Invoke-GaugeSetupTest $first $arguments
$initialVersion = Assert-GaugeInstallRecord $first
if ($PreviousInstaller -and [version]$initialVersion -lt [version]'0.3.0') {
    Assert-GaugeCpuPayload -Legacy
} elseif (-not $PreviousInstaller) {
    Assert-GaugeCpuPayload
}
[IO.File]::WriteAllText($fixture, '{"sentinel":true}')
$handle = [IO.File]::Open($app, 'Open', 'Read', 'Read')
try { Assert-GaugeRejectedUpdate 14 } finally { $handle.Dispose() }
Invoke-GaugeSetupTest $Installer $arguments
$installedVersion = Assert-GaugeInstallRecord $Installer
if ($PreviousInstaller) {
    if ([version]$installedVersion -le [version]$initialVersion) { throw 'The installer did not advance the version.' }
    Assert-GaugeRejectedUpdate 16 $PreviousInstaller
}
Assert-GaugePayload $DesktopExe $app
Assert-GaugeCpuPayload
$metadata = Get-Content -LiteralPath $record -Raw
$collision = if ($metadata -match '(?m)^loader=1\r?$') {
    Assert-GaugePayload (Join-Path $source 'WebView2Loader.dll') (Join-Path $dest 'WebView2Loader.dll')
    'loader'
} elseif ($env:GAUGE_CPU_SHA256 -and $metadata -match '(?m)^cli=1\r?$') {
    'cli'
}
if ($collision) {
    # Both files activate after the CPU bundle. Force a collision and check
    # that rollback also restores all three CPU files.
    $originalRecord = [IO.File]::ReadAllBytes($record)
    $notice = Join-Path $dest 'llama-NOTICES.txt'
    $originalNotice = $null
    if ($env:GAUGE_CPU_SHA256) { $originalNotice = [IO.File]::ReadAllBytes($notice) }
    try {
        if ($originalNotice) { [IO.File]::WriteAllText($notice, 'previous notice fixture') }
        [IO.File]::WriteAllText($record, $metadata.Replace("$collision=1", "$collision=0"), [Text.Encoding]::ASCII)
        Assert-GaugeRejectedUpdate 18
    } finally {
        [IO.File]::WriteAllBytes($record, $originalRecord)
        if ($originalNotice) { [IO.File]::WriteAllBytes($notice, $originalNotice) }
    }
}
if ($env:GAUGE_CPU_SHA256) {
    $handle = [IO.File]::Open($server, 'Open', 'Read', 'Read')
    try { Assert-GaugeRejectedUpdate 14 } finally { $handle.Dispose() }

    # Simulate an older install with no claim to the server or notices. Both
    # collisions must be harmless. Remove only our verified test payload.
    $legacy = $metadata -replace '(?m)^cpu(?:_sha256)?=.*\r?\n?', ''
    [IO.File]::WriteAllText($record, $legacy, [Text.Encoding]::ASCII)
    Assert-GaugeRejectedUpdate 15
    Remove-Item -LiteralPath $server
    [IO.Directory]::Delete($cpu)
    Assert-GaugeRejectedUpdate 15
    Remove-Item -LiteralPath (Join-Path $dest 'llama-LICENSE.txt'), (Join-Path $dest 'llama-NOTICES.txt')
    Invoke-GaugeSetupTest $Installer $arguments
    Assert-GaugeCpuPayload
    Assert-GaugePayload $DesktopExe $app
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
    & node $smoke $app --smoke-explore
    if ($LASTEXITCODE -ne 0) { throw 'Offline Explore check failed.' }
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
Remove-Item -LiteralPath $fixture
if ($env:GAUGE_CPU_SHA256) {
    # Also exercise an occupied runtime directory. The update must stop,
    # while uninstall may remove its server but must leave the other file.
    Invoke-GaugeSetupTest $Installer $arguments
    $foreign = Join-Path $cpu 'unrelated.txt'
    [IO.File]::WriteAllText($foreign, 'preserve this file')
    Assert-GaugeRejectedUpdate 15
    Invoke-GaugeSetupTest $uninstaller '/S'
    $remaining = @(Get-ChildItem -LiteralPath $dest -Recurse -Force)
    if ($remaining.Count -ne 2 -or $remaining.FullName -notcontains $cpu -or
        $remaining.FullName -notcontains $foreign -or [IO.File]::ReadAllText($foreign) -ne 'preserve this file') {
        throw 'Expected only the unrelated CPU directory fixture after uninstall.'
    }
    Remove-Item -LiteralPath $foreign
    [IO.Directory]::Delete($cpu)
}
if ($before -ne (Get-GaugeRegistrationState)) { throw 'Isolated uninstall changed user registration.' }
[IO.Directory]::Delete($dest)
if ($PreviousInstaller) {
    Write-Output "Isolated installer upgrade from $initialVersion to $installedVersion and downgrade rejection passed."
}
Write-Output 'Isolated installation, locked update, replacement and uninstall checks passed.'
