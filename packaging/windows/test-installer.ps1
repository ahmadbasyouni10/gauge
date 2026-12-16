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
$uninstallProbe = Join-Path $dest 'uninstall-probe.exe'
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

function Get-GaugeInstallState {
    $folder = Get-Item -LiteralPath $dest -Force
    if ($folder.FullName -ne (Join-Path ([IO.Path]::GetFullPath([IO.Path]::GetTempPath())) $leaf) -or
        -not $folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Expected the isolated temporary installation folder.'
    }
    foreach ($item in Get-ChildItem -LiteralPath $dest -Force -Recurse) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link in the test folder.' }
        $hash = if ($item.PSIsContainer) { 'directory' } else { (Get-FileHash -LiteralPath $item.FullName).Hash }
        "$hash $($item.FullName)"
    }
}

function Assert-GaugeRejectedUpdate([int]$Expected, [string]$Setup = $Installer, [string]$Locked, [switch]$Uninstall) {
    $old = @(Get-GaugeInstallState)
    # The updater can still read the record. The removal check also
    # exercises a fully exclusive handle, including on the record itself.
    $share = if ($Uninstall) { 'None' } else { 'Read' }
    $handle = if ($Locked) { [IO.File]::Open($Locked, 'Open', 'Read', $share) }
    try {
        if ($Uninstall) {
            # Run a separate copy directly to get the child's real exit code.
            Invoke-GaugeSetupTest $uninstallProbe "/S _?=$dest" $Expected
        } else {
            Invoke-GaugeSetupTest $Setup $arguments $Expected
        }
    } finally {
        if ($handle) { $handle.Dispose() }
    }
    $restored = @(Get-GaugeInstallState)
    if (Compare-Object $old $restored -CaseSensitive) { throw 'Rejected setup changed the installation folder.' }
}

function Test-GaugeInterruptedSetup([switch]$Installed) {
    foreach ($name in '.gauge-next', '.gauge-previous') {
        $work = New-Item -Path (Join-Path $dest $name) -ItemType Directory
        $partial = Join-Path $work.FullName 'gauge-desktop.exe'
        [IO.File]::WriteAllText($partial, 'interrupted setup fixture')
        Assert-GaugeRejectedUpdate 17
        if ($Installed) {
            Assert-GaugeRejectedUpdate 17 -Uninstall
            if ($name -eq '.gauge-previous') {
                # The root record and locks take precedence over leftovers.
                Assert-GaugeRejectedUpdate 14 -Locked $record
                $saved = [IO.File]::ReadAllBytes($record)
                $text = [IO.File]::ReadAllText($record)
                $partialRecord = Join-Path $work.FullName 'gauge-install.ini'
                [IO.File]::Move($record, $partialRecord)
                Assert-GaugeRejectedUpdate 17 -Uninstall
                [IO.File]::Move($partialRecord, $record)
                [IO.File]::WriteAllText($record, $text.Replace('scope=isolated', 'scope=user'), [Text.Encoding]::ASCII)
                Assert-GaugeRejectedUpdate 15
                Assert-GaugeRejectedUpdate 15 -Uninstall
                $newer = $text -replace '(?m)^version=[0-9.]+', 'version=65535.65535.65535'
                [IO.File]::WriteAllText($record, $newer, [Text.Encoding]::ASCII)
                Assert-GaugeRejectedUpdate 16
                [IO.File]::WriteAllBytes($record, $saved)
            }
        }
        Remove-Item -LiteralPath $partial
        [IO.Directory]::Delete($work.FullName)
    }
}

$before = Get-GaugeRegistrationState
if (Test-Path -LiteralPath $dest) { throw 'The isolated test directory already exists.' }
Assert-GaugeInstallerChecksum $Installer
if ($PreviousInstaller) {
    $PreviousInstaller = (Get-Item -LiteralPath $PreviousInstaller).FullName
    Assert-GaugeInstallerChecksum $PreviousInstaller
} else {
    New-Item -Path $dest -ItemType Directory | Out-Null
    [IO.File]::WriteAllText($fixture, '{"sentinel":true}')
    Test-GaugeInterruptedSetup
    Assert-GaugeRejectedUpdate 15
    Remove-Item -LiteralPath $fixture
    [IO.Directory]::Delete($dest)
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
Assert-GaugeRejectedUpdate 14 -Locked $app
if (-not $PreviousInstaller) {
    [IO.File]::Copy($uninstaller, $uninstallProbe, $false)
    foreach ($locked in $uninstaller, $record) {
        Assert-GaugeRejectedUpdate 14 -Locked $locked
        Assert-GaugeRejectedUpdate 14 -Locked $locked -Uninstall
    }
    Test-GaugeInterruptedSetup -Installed
    # A confirmation window can belong to an older temporary uninstaller.
    $saved = [IO.File]::ReadAllBytes($record)
    $newer = [IO.File]::ReadAllText($record) -replace '(?m)^version=[0-9.]+', 'version=65535.65535.65535'
    [IO.File]::WriteAllText($record, $newer, [Text.Encoding]::ASCII)
    Assert-GaugeRejectedUpdate 16 -Uninstall
    [IO.File]::WriteAllBytes($record, $saved)
    Assert-GaugePayload $uninstaller $uninstallProbe
    Remove-Item -LiteralPath $uninstallProbe
}
Invoke-GaugeSetupTest $Installer $arguments
$installedVersion = Assert-GaugeInstallRecord $Installer
if ($PreviousInstaller) {
    if ([version]$installedVersion -le [version]$initialVersion) { throw 'The installer did not advance the version.' }
    Assert-GaugeRejectedUpdate 16 $PreviousInstaller
}
Assert-GaugePayload $DesktopExe $app
Assert-GaugeCpuPayload
$metadata = Get-Content -LiteralPath $record -Raw
if ($metadata -match '(?m)^loader=1\r?$') {
    Assert-GaugePayload (Join-Path $source 'WebView2Loader.dll') (Join-Path $dest 'WebView2Loader.dll')
}
foreach ($component in 'cli', 'loader') {
    if ($metadata -notmatch "(?m)^$component=1\r?$") { continue }
    # An older build may have left this name to someone else. Catch it
    # before activation. The hosted shortcut check exercises rollback.
    $originalRecord = [IO.File]::ReadAllBytes($record)
    [IO.File]::WriteAllText($record, $metadata.Replace("$component=1", "$component=0"), [Text.Encoding]::ASCII)
    Assert-GaugeRejectedUpdate 15
    [IO.File]::WriteAllBytes($record, $originalRecord)
}
if ($env:GAUGE_CPU_SHA256) {
    Assert-GaugeRejectedUpdate 14 -Locked $server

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
Write-Output 'Isolated installation, locked files, replacement and uninstall checks passed.'
if (-not $PreviousInstaller) { Write-Output 'Interrupted setup kept all files before and after the install record appeared.' }
