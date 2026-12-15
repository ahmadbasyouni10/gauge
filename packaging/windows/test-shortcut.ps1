#Requires -Version 7.0
# Unlike test-installer.ps1 this exercises normal per-user registration.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Installer, [switch]$DownloadTest)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $IsWindows -or -not [Environment]::Is64BitProcess -or
    $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:RUNNER_OS -cne 'Windows' -or $env:GITHUB_RUN_ID -cnotmatch '\A[0-9]+\z') {
    throw 'The shortcut check requires a disposable GitHub-hosted Windows runner.'
}
. "$PSScriptRoot\test-path.ps1"

function Get-GaugeFileHash([string]$Path) {
    $file = Get-Item -LiteralPath $Path -Force
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Expected a regular file in the shortcut test.'
    }
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}

$package = Get-Item -LiteralPath $Installer
if ($package.DirectoryName -ne (Get-Item -LiteralPath $env:GAUGE_DIST).FullName -or
    $package.Name -cnotmatch '\AGauge-(\d+\.\d+\.\d+)-windows-x64-(?:offline|webview2-required)-setup\.exe\z') {
    throw 'Expected the current Windows installer in the distribution directory.'
}
$version = $Matches[1]
if ([version]$version -lt [version]'0.3.0') { throw 'Older installers cannot preserve unrelated shortcuts.' }
$Installer = $package.FullName
$hash = (Get-GaugeFileHash $Installer).ToLowerInvariant()
if ([IO.File]::ReadAllText("$Installer.sha256") -cne "$hash  $($package.Name)$([Environment]::NewLine)") {
    throw 'Installer checksum or filename mismatch.'
}

$programs = [Environment]::GetFolderPath('Programs')
$local = [Environment]::GetFolderPath('LocalApplicationData')
if (-not $programs -or -not $local -or $local -ne $env:LOCALAPPDATA) { throw 'Unexpected runner profile.' }
$dest = Join-Path $local 'Programs\Gauge'
$app = Join-Path $dest 'gauge-desktop.exe'
$cli = Join-Path $dest 'gauge.exe'
$data = Join-Path $local 'Gauge'
$database = Join-Path $data 'gauge.sqlite3'
$webData = Join-Path $local 'com.gauge.local'
$uninstaller = Join-Path $dest 'Uninstall.exe'
$record = Join-Path $dest 'gauge-install.ini'
$key = 'Microsoft\Windows\CurrentVersion\Uninstall\com.gauge.local'
$registration = "HKCU:\Software\$key"
$primary = Join-Path $programs 'Gauge.lnk'
$second = Join-Path $programs 'Gauge (2).lnk'
$third = Join-Path $programs 'Gauge (3).lnk'
$preserved = @{}

function Assert-GaugeFreshProfile {
    foreach ($keyName in 'GAUGE_HOME', 'GAUGE_USE_BUNDLED_CPU', 'GAUGE_RECORD_FIRST_OFFER', 'GAUGE_LIBRARY',
             'WEBVIEW2_USER_DATA_FOLDER', 'WEBVIEW2_BROWSER_EXECUTABLE_FOLDER', 'HF_HOME', 'HF_HUB_CACHE', 'OLLAMA_MODELS') {
        if (Test-Path -LiteralPath "Env:$keyName") { throw "Unexpected $keyName override for the default launch." }
    }
    if (Test-Path -LiteralPath $data) { throw 'Refusing to open an existing Gauge data folder.' }
    # Tauri can create the empty parent even when earlier tests redirect WebView2.
    if (Test-Path -LiteralPath $webData) {
        $folder = Get-Item -LiteralPath $webData -Force
        if (-not $folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            (Get-ChildItem -LiteralPath $webData -Force)) {
            throw 'Refusing to open an existing WebView2 profile for Gauge.'
        }
    }
}

# Refuse existing installs, registrations and shortcuts before creating any fixture.
Assert-GaugeFreshProfile
foreach ($base in @('HKCU:\Software', 'HKLM:\Software', 'HKCU:\Software\WOW6432Node', 'HKLM:\Software\WOW6432Node')) {
    if (Test-Path -LiteralPath "$base\$key") { throw 'Gauge is already registered.' }
}
foreach ($menu in @($programs, [Environment]::GetFolderPath('CommonPrograms'))) {
    if (-not $menu -or ((Get-Item -LiteralPath $menu -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Get-ChildItem -LiteralPath $menu -Filter 'Gauge*.lnk' -Force)) {
        throw 'Expected a Start menu with no Gauge shortcuts.'
    }
}
foreach ($base in @((Join-Path $local 'Programs'), $env:ProgramFiles, [Environment]::GetFolderPath('ProgramFilesX86'))) {
    if ((Test-Path -LiteralPath $base) -and
        (((Get-Item -LiteralPath $base -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
         (Get-ChildItem -LiteralPath $base -Filter 'Gauge' -Force))) {
        throw 'Expected an unused Gauge installation directory.'
    }
}

function Invoke-GaugeShortcutCheck([int]$Slot) {
    $file = if ($Slot) { $Installer } else { $uninstaller }
    if (-not $Slot -and (Get-GaugeFileHash $file) -ne $script:installedUninstallerHash) {
        throw 'The installed uninstaller changed unexpectedly.'
    }
    $process = Invoke-GaugeSystemPath {
        Start-Process -FilePath $file -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
    }
    if ($process.ExitCode -ne 0) { throw "Shortcut setup failed with exit code $($process.ExitCode)." }

    foreach ($path in $preserved.Keys) {
        if ((Get-GaugeFileHash $path) -ne $preserved[$path]) { throw 'Setup changed an unrelated shortcut.' }
    }
    $links = @(Get-ChildItem -LiteralPath $programs -Filter 'Gauge*.lnk' -Force)
    if ($links.Count -ne ($preserved.Count + [int]($Slot -gt 0))) { throw 'Unexpected Start menu link count.' }
    if (-not $Slot) {
        if ((Test-Path -LiteralPath $dest) -or (Test-Path -LiteralPath $registration)) {
            throw 'Uninstall left program files or user registration behind.'
        }
        return
    }

    $entry = Get-ItemProperty -LiteralPath $registration
    $command = '"' + $uninstaller + '"'
    if ($entry.DisplayName -cne 'Gauge' -or $entry.DisplayVersion -cne $version -or
        $entry.InstallLocation -ne $dest -or $entry.DisplayIcon -ne $app -or
        $entry.UninstallString -ne $command -or $entry.QuietUninstallString -ne "$command /S") {
        throw 'Incorrect current-user registration.'
    }
    $text = Get-Content -LiteralPath $record -Raw
    if ($text -notmatch '(?m)^scope=user\r?$' -or $text -notmatch '(?m)^id=com\.gauge\.local\r?$' -or
        $text -notmatch "(?m)^shortcut=$Slot\r?$" -or (Get-GaugeFileHash $app) -ne $expectedApp) {
        throw 'Incorrect installation record or desktop executable.'
    }
    $script:installedUninstallerHash = Get-GaugeFileHash $uninstaller
    $linkPath = if ($Slot -eq 1) { $primary } else { Join-Path $programs "Gauge ($Slot).lnk" }
    $null = Get-GaugeFileHash $linkPath
    $link = $shell.CreateShortcut($linkPath)
    if ($link.TargetPath -ne $app -or $link.Arguments) { throw 'Incorrect Gauge shortcut target or arguments.' }
}

function Get-GaugeDatabaseHash {
    $folder = Get-Item -LiteralPath $data -Force
    if (-not $folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Expected a regular default Gauge data folder.'
    }
    foreach ($name in 'models', 'runtimes', 'first-offer-ms') {
        if (Test-Path -LiteralPath (Join-Path $data $name)) { throw "Default launch unexpectedly created $name." }
    }
    if (-not (Test-Path -LiteralPath $database -PathType Leaf) -or (Get-Item -LiteralPath $database).Length -lt 512) {
        throw 'The default Gauge database is missing or incomplete.'
    }
    return Get-GaugeFileHash $database
}

function Assert-GaugeRuntimeQuote($Setup, [bool]$MissingVc) {
    if ($Setup.blocked -or -not $Setup.runtimeId -or $Setup.bundledCpu -ne $MissingVc) {
        throw 'Default runtime choice does not match the available Visual C++ libraries.'
    }
    if ($MissingVc) {
        if ($Setup.backend -ne 'cpu' -or $Setup.layers -ne 0 -or $Setup.runtimeBytes -ne 0) {
            throw 'The bundled CPU fallback must require no runtime download.'
        }
    } elseif ($Setup.runtimeBytes -le 0) {
        throw 'Expected the size of a pinned runtime download on the fresh profile.'
    }
}

function Test-GaugeDefaultProfile {
    Assert-GaugeFreshProfile
    $link = $shell.CreateShortcut($primary)
    if ($link.TargetPath -ne $app -or $link.Arguments) { throw 'The original Start menu shortcut changed.' }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    $process = Start-Process -FilePath $primary -ArgumentList '--smoke' -WindowStyle Hidden -PassThru
    if (-not $process -or -not $process.WaitForExit(60000)) {
        throw 'Default Gauge.lnk launch did not finish within 60 seconds.'
    }
    $timer.Stop()
    if ($timer.ElapsedMilliseconds -ge 60000) { throw 'Default Gauge.lnk launch exceeded its 60-second budget.' }
    if ($process.ExitCode -ne 0) { throw "Default Gauge.lnk launch failed with exit code $($process.ExitCode)." }

    # History can create a database itself. Require the GUI's file before invoking the CLI.
    $null = Get-GaugeDatabaseHash
    $history = & $cli history
    if ($LASTEXITCODE -ne 0 -or ($history -join '') -cnotmatch '\A\s*\[\s*\]\s*\z') {
        throw 'Expected the installed CLI to read an empty default history.'
    }
    $report = & $cli recommend
    if ($LASTEXITCODE -ne 0) { throw 'The installed CLI could not produce a default recommendation.' }
    $offer = ($report | ConvertFrom-Json).setup
    $missingVc = $false
    foreach ($dll in 'msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll') {
        if (-not [IO.File]::Exists((Join-Path ([Environment]::SystemDirectory) $dll))) { $missingVc = $true }
    }
    Assert-GaugeRuntimeQuote $offer $missingVc
    Write-Host "Default CLI offer quoted $($offer.runtimeBytes) bytes for the runtime. No trial started."

    # Write a real folder preference without manufacturing a measurement. Keep
    # the empty folder and database on this disposable runner until it expires.
    $before = Get-GaugeDatabaseHash
    $empty = New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ('gauge-empty-' + [guid]::NewGuid().ToString('N')))
    $result = & $cli link $empty.FullName
    if ($LASTEXITCODE -ne 0 -or ($result | ConvertFrom-Json).linked -ne $true -or (Get-GaugeDatabaseHash) -eq $before) {
        throw 'The installed CLI did not save a folder choice in the default database.'
    }
    return $timer.ElapsedMilliseconds
}

$expectedApp = Get-GaugeFileHash (Join-Path $env:GAUGE_BIN 'gauge-desktop.exe')
$shell = New-Object -ComObject WScript.Shell

# When requested, the only trial is the very first launch through Gauge.lnk.
# Keep the offline shortcut check in its own fresh profile either way.
Invoke-GaugeShortcutCheck 1
if ((Get-GaugeFileHash $cli) -ne (Get-GaugeFileHash (Join-Path $env:GAUGE_BIN 'gauge.exe'))) {
    throw 'Incorrect installed CLI.'
}
& "$PSScriptRoot\test-binaries.ps1" -Installer $Installer -Installed $dest
$smoke = Join-Path $PSScriptRoot '..\smoke.mjs'
$launcher = Join-Path $PSHOME 'pwsh.exe'
if ($DownloadTest) {
    & node $smoke $app --smoke-test $primary $launcher
    if ($LASTEXITCODE -ne 0) { throw 'Start menu CPU trial failed.' }
}
& node $smoke $app --smoke $primary $launcher
if ($LASTEXITCODE -ne 0) { throw 'Offline Start menu launch failed.' }
$elapsed = Invoke-GaugeSystemPath { Test-GaugeDefaultProfile }
$savedDatabase = Get-GaugeDatabaseHash
Invoke-GaugeShortcutCheck 0
if ((Get-GaugeDatabaseHash) -ne $savedDatabase) { throw 'Uninstall changed the default Gauge database.' }
$message = "Gauge.lnk opened the default Windows profile and exited in $elapsed ms. Uninstall preserved the database."
Write-Output $message
Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value $message

$scratch = Join-Path $env:RUNNER_TEMP ('gauge-link-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $scratch | Out-Null
$target = Join-Path $scratch 'unrelated.txt'
$fixture = Join-Path $scratch 'unrelated.lnk'
[IO.File]::WriteAllText($target, 'Shortcut fixture')
$targetHash = Get-GaugeFileHash $target
$link = $shell.CreateShortcut($fixture)
$link.TargetPath = $target
$link.Save()
[IO.File]::Copy($fixture, $primary, $false)
$preserved[$primary] = Get-GaugeFileHash $fixture

# The current installer handles both fresh installs and same-version updates.
Invoke-GaugeShortcutCheck 2
$link = $shell.CreateShortcut($second)
$link.Description = 'Custom description that must survive an update'
$link.Save()
$custom = Get-GaugeFileHash $second
Invoke-GaugeShortcutCheck 2
if ((Get-GaugeFileHash $second) -ne $custom) { throw 'The update recreated a customized shortcut.' }
Invoke-GaugeShortcutCheck 0

# A changed command line is no longer ours. Its replacement needs the next
# free slot. Retarget that link before uninstall to exercise the second guard.
Invoke-GaugeShortcutCheck 2
$link = $shell.CreateShortcut($second)
$link.Arguments = '--fixture'
$link.Save()
$preserved[$second] = Get-GaugeFileHash $second
Invoke-GaugeShortcutCheck 3
$link = $shell.CreateShortcut($third)
$link.TargetPath = $target
$link.Save()
$preserved[$third] = Get-GaugeFileHash $third
Invoke-GaugeShortcutCheck 0

if ((Get-GaugeDatabaseHash) -ne $savedDatabase) { throw 'Reinstall or update changed the default Gauge database.' }

# On any failed assertion leave the runner intact for inspection. Never
# clean up a changed file or a whole directory tree.
foreach ($path in $preserved.Keys) {
    if ((Get-GaugeFileHash $path) -ne $preserved[$path]) { throw 'The test fixture changed before cleanup.' }
    Remove-Item -LiteralPath $path
}
if ((Get-GaugeFileHash $target) -ne $targetHash -or (Get-GaugeFileHash $fixture) -ne $preserved[$primary]) {
    throw 'The temporary shortcut fixture changed before cleanup.'
}
Remove-Item -LiteralPath $fixture, $target
[IO.Directory]::Delete($scratch)
Write-Output 'Start menu fallback, update, retargeting and uninstall checks passed.'
