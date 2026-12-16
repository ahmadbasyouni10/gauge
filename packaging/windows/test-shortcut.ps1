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
. "$PSScriptRoot\restricted-host.ps1"

function Grant-GaugeHostedStep([string]$Mode) {
    # Only this guarded test host can authorize setup and the selected trial.
    # No grant is created for an unrequested mode. Never overwrite a grant.
    if ($Mode -in 'smoke-test', 'smoke-default' -and
        ($env:GITHUB_EVENT_NAME -cne 'workflow_dispatch' -or $env:GITHUB_RUN_ATTEMPT -cne '1')) {
        throw 'A model download requires a fresh manual dispatch.'
    }
    $request = @{
        id = [guid]::NewGuid().ToString('N')
        user = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        expires = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + 60000
        mode = $Mode
        name = $package.Name
        sha256 = if ($Mode -eq 'install') { $hash } else { $expectedApp }
    }
    $ticket = Get-GaugePermissionPath $Mode
    if ([IO.File]::Exists("$ticket.used")) { throw 'A hosted step was already requested.' }
    New-Item -ItemType File -Path $ticket -Value ($request | ConvertTo-Json -Compress) | Out-Null
}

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
$expectedChecksum = [Text.Encoding]::ASCII.GetBytes("$hash  $($package.Name)`n")
if (-not [Linq.Enumerable]::SequenceEqual([IO.File]::ReadAllBytes("$Installer.sha256"), $expectedChecksum)) {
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

function Invoke-GaugeShortcutCheck([int]$Slot, [switch]$KeepRegistration) {
    $file = if ($Slot) { $Installer } else { $uninstaller }
    if (-not $Slot -and (Get-GaugeFileHash $file) -ne $script:installedUninstallerHash) {
        throw 'The installed uninstaller changed unexpectedly.'
    }
    if ($Slot -eq 1) {
        Grant-GaugeHostedStep 'install'
        $code = Invoke-GaugeRestrictedStep 'install'
    } else {
        $process = Invoke-GaugeSystemPath {
            Start-Process -FilePath $file -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
        }
        $code = $process.ExitCode
    }
    if ($code -ne 0) { throw "Shortcut setup failed with exit code $code." }

    foreach ($path in $preserved.Keys) {
        if ((Get-GaugeFileHash $path) -ne $preserved[$path]) { throw 'Setup changed an unrelated shortcut.' }
    }
    $links = @(Get-ChildItem -LiteralPath $programs -Filter 'Gauge*.lnk' -Force)
    if ($links.Count -ne ($preserved.Count + [int]($Slot -gt 0))) { throw 'Unexpected Start menu link count.' }
    if (-not $Slot) {
        if ((Test-Path -LiteralPath $dest) -or (Test-Path -LiteralPath $registration) -ne $KeepRegistration.IsPresent) {
            throw 'Unexpected program files or Windows registration after uninstall.'
        }
        return
    }

    $entry = Get-ItemProperty -LiteralPath $registration
    $command = '"' + $uninstaller + '"'
    if ($entry.DisplayName -cne 'Gauge' -or $entry.DisplayVersion -cne $version -or
        $entry.InstallLocation -ne $dest -or $entry.DisplayIcon -ne $app -or
        $entry.UninstallString -ne $command -or $entry.QuietUninstallString -cne "$command /S" -or
        $entry.GaugeShortcutSlot -ne $Slot) {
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

function Get-GaugeRegistrationState {
    Get-ItemProperty -LiteralPath $registration |
        Select-Object DisplayName,DisplayVersion,DisplayIcon,InstallLocation,UninstallString,QuietUninstallString,NoModify,NoRepair,GaugeShortcutSlot |
        ConvertTo-Json -Compress
}

function Assert-GaugeRegistrationFailure([int]$Expected) {
    $before = Get-GaugeRegistrationState
    $files = Get-ChildItem -LiteralPath $dest -Force -Recurse -File | Get-FileHash
    $process = Invoke-GaugeSystemPath {
        Start-Process -FilePath $Installer -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
    }
    if ($process.ExitCode -ne $Expected) { throw "Expected setup exit $Expected, got $($process.ExitCode)." }
    $restored = Get-ChildItem -LiteralPath $dest -Force -Recurse -File | Get-FileHash
    if ((Compare-Object $files $restored -Property Path,Hash) -or
        (Test-Path -LiteralPath (Join-Path $dest '.gauge-previous')) -or
        (Test-Path -LiteralPath (Join-Path $dest '.gauge-next')) -or $before -cne (Get-GaugeRegistrationState)) {
        throw 'Rejected update changed installed files or Windows registration.'
    }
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

function Test-GaugeNormalShortcut {
    # Restrict the runner's own account. The child checks its effective role.
    $id = [guid]::NewGuid().ToString('N')
    $folder = Join-Path $local ("Gauge check " + [char]0x03a9 + " $id")
    if (Test-Path -LiteralPath $folder) { throw 'Expected an unused first-open profile.' }
    $result = Join-Path $folder 'result.txt'
    Start-GaugeRestrictedHost 'test-first-open.ps1' $id
    $timer = [Diagnostics.Stopwatch]::StartNew()
    while (-not [IO.File]::Exists($result)) {
        if ($timer.ElapsedMilliseconds -ge 90000) {
            if (-not [IO.Directory]::Exists($folder)) {
                throw 'Restricted Windows PowerShell created no profile. Check script access and execution policy.'
            }
            $web = [IO.Directory]::Exists((Join-Path $folder 'WebView2'))
            $db = [IO.File]::Exists((Join-Path $folder 'gauge.sqlite3'))
            $marker = [IO.File]::Exists((Join-Path $folder 'first-offer-ms'))
            throw "Restricted helper timed out. WebView2 folder = $web. Database = $db. First offer file = $marker."
        }
        Start-Sleep -Milliseconds 100
    }
    $report = [IO.File]::ReadAllText($result)
    if ($report -cmatch '\AFailed during [a-z]+ at line [0-9]+ \([a-zA-Z0-9]+, -?[0-9]+\)\.\z') {
        throw "Restricted shortcut check. $report"
    }
    if ($report -cnotmatch '\Aok ([0-9]{1,5})\z' -or [int]$Matches[1] -ge 60000) { throw 'Invalid first offer result.' }
    $message = "Gauge.lnk, no arguments, restricted Windows PowerShell 5.1. First enabled offer in $($Matches[1]) ms. Closed cleanly with empty history."
    Write-Output $message
    Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value $message
}

function Assert-GaugeRuntimeQuote($Setup) {
    if ($Setup.blocked -or $Setup.backend -cne 'cpu' -or $Setup.layers -ne 0 -or
        -not $Setup.bundledCpu -or $Setup.runtimeBytes -ne 0 -or
        $env:GAUGE_CPU_SHA256 -cnotmatch '\A[0-9a-f]{64}\z' -or
        $Setup.runtimeId -cne "b13171-win-static-$env:GAUGE_CPU_SHA256") {
        throw 'Expected the pinned installed CPU engine with no runtime download.'
    }
}

function Assert-GaugeArchiveQuote($Setup, [bool]$MissingVc) {
    $block = if ($MissingVc) { 'vcRuntime' }
    if ($Setup.blocked -cne $block -or $Setup.bundledCpu -or $Setup.backend -cne 'cpu' -or
        $Setup.layers -ne 0 -or $Setup.runtimeId -cne 'b13171-win-cpu' -or $Setup.runtimeBytes -ne 25741203) {
        throw 'The unbundled CPU quote did not match the pinned archive and available Visual C++ libraries.'
    }
}

function Test-GaugeUnbundledQuote {
    # native/tests/cli.rs builds this binary before CI supplies a CPU pin.
    $sourceCli = Join-Path $env:CARGO_TARGET_DIR 'debug\gauge.exe'
    if (-not [IO.File]::Exists($sourceCli)) { throw 'Missing the unbundled CLI from the native workspace tests.' }
    $missingVc = $false
    foreach ($dll in 'msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll') {
        if (-not [IO.File]::Exists((Join-Path ([Environment]::SystemDirectory) $dll))) { $missingVc = $true }
    }
    $folder = New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ('gauge-source-' + [guid]::NewGuid().ToString('N')))
    try {
        $env:GAUGE_HOME = $folder.FullName
        $report = & $sourceCli recommend --model q25-05 --layers 0
        if ($LASTEXITCODE -ne 0) { throw 'The unbundled CLI could not quote the CPU engine.' }
        $offer = ($report | ConvertFrom-Json).setup
        Assert-GaugeArchiveQuote $offer $missingVc
        Write-Host "Unbundled CLI quoted $($offer.runtimeBytes) runtime bytes. Missing Visual C++ libraries = $missingVc."
    } finally {
        Remove-Item -LiteralPath Env:GAUGE_HOME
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
    Assert-GaugeRuntimeQuote $offer
    Write-Host "Default CLI offer quoted $($offer.runtimeBytes) bytes for the runtime. No trial started."
    Test-GaugeUnbundledQuote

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

# Rehearse the same restricted launch offline before any optional transfer.
# Each check has its own profile and permission.
Invoke-GaugeShortcutCheck 1
if ((Get-GaugeFileHash $cli) -ne (Get-GaugeFileHash (Join-Path $env:GAUGE_BIN 'gauge.exe'))) {
    throw 'Incorrect installed CLI.'
}
& "$PSScriptRoot\test-binaries.ps1" -Installer $Installer -Installed $dest
$smoke = Join-Path $PSScriptRoot '..\smoke.mjs'
$launcher = Join-Path $PSHOME 'pwsh.exe'
# Exercise the DOS alias when the volume creates one. The profile itself
# must still have its full Unicode name on both sides of the role change.
$profileParent = New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ('Gauge smoke ' + [guid]::NewGuid().ToString('N')))
$files = New-Object -ComObject Scripting.FileSystemObject
$oldTemp, $oldTmp = $env:TEMP, $env:TMP
try {
    $alias = $files.GetFolder($profileParent.FullName).ShortPath
    $env:TEMP = $env:TMP = if ($alias) { $alias } else { $profileParent.FullName }
    Grant-GaugeHostedStep 'smoke'
    & node $smoke $app --smoke $primary $launcher
    if ($LASTEXITCODE -ne 0) { throw 'Offline Start menu launch failed.' }
} finally {
    $env:TEMP, $env:TMP = $oldTemp, $oldTmp
}
Test-GaugeNormalShortcut
$message = 'Installed with /S and opened Gauge.lnk offline under a restricted Windows PowerShell 5.1 account token.'
Write-Output $message
Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value $message
if ($DownloadTest) {
    $mode = if ($env:GAUGE_DEFAULT_TEST -ceq 'true') { 'smoke-default' } else { 'smoke-test' }
    Grant-GaugeHostedStep $mode
    & node $smoke $app --smoke-test $primary $launcher
    if ($LASTEXITCODE -ne 0) { throw 'Start menu CPU trial failed.' }
    Add-Content -LiteralPath $env:GITHUB_STEP_SUMMARY -Value 'The installed CPU test opened Gauge.lnk under the same restricted role.'
}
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

# Both an unreadable link and one which can be read but not deleted must
# block uninstall before any file, shortcut or registration is lost.
$probe = Join-Path $scratch 'remove-gauge.exe'
[IO.File]::Copy($uninstaller, $probe, $false)
if ((Get-GaugeFileHash $probe) -ne $installedUninstallerHash) { throw 'Unexpected uninstall probe.' }
$before = Get-GaugeRegistrationState
$beforeFiles = Get-ChildItem -LiteralPath $dest -Recurse -File -Force | Get-FileHash
foreach ($sharing in 'Read','None') {
    $handle = [IO.File]::Open($second, 'Open', 'Read', $sharing)
    try {
        $child = Start-Process -FilePath $probe -ArgumentList "/S _?=$dest" -WindowStyle Hidden -PassThru -Wait
        if ($child.ExitCode -ne 14) { throw "Locked shortcut allowed uninstall or failed late ($($child.ExitCode))." }
        if ($sharing -eq 'None') { Assert-GaugeRegistrationFailure 14 }
    } finally {
        $handle.Dispose()
    }
    $afterFiles = Get-ChildItem -LiteralPath $dest -Recurse -File -Force | Get-FileHash
    if ((Compare-Object $beforeFiles $afterFiles -Property Path,Hash) -or
        (Get-GaugeRegistrationState) -cne $before -or (Get-GaugeFileHash $second) -ne $custom) {
        throw 'A rejected uninstall changed the installation.'
    }
}
if ((Get-GaugeFileHash $probe) -ne $installedUninstallerHash) { throw 'Uninstall probe changed.' }
Remove-Item -LiteralPath $probe

# Follow the documented backup procedure in the disposable account. Keep
# the actual link and Windows entry while the local record moves away.
$folder = Get-Item -LiteralPath $dest -Force
if ($env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_ACTIONS -cne 'true' -or
    $folder.FullName -ne (Join-Path ([IO.Path]::GetFullPath($env:LOCALAPPDATA)) 'Programs\Gauge') -or
    ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    (Get-ChildItem -LiteralPath $dest -Recurse -Force -Attributes ReparsePoint) -or
    (Get-GaugeFileHash $uninstaller) -ne $installedUninstallerHash -or
    (Get-ItemPropertyValue -LiteralPath $registration -Name InstallLocation) -ne $dest) {
    throw 'Refusing to move an unverified installation.'
}
$backup = Join-Path $folder.Parent.FullName ('Gauge-backup-' + [guid]::NewGuid().ToString('N'))
$partial = New-Item -ItemType Directory -Path (Join-Path $dest '.gauge-next')
[IO.File]::WriteAllText((Join-Path $partial.FullName 'kept.txt'), 'Interrupted update')
[IO.Directory]::Move($folder.FullName, $backup)
Invoke-GaugeShortcutCheck 2
if ((Get-GaugeFileHash $second) -ne $custom -or
    [IO.File]::ReadAllText((Join-Path $backup '.gauge-next\kept.txt')) -cne 'Interrupted update') {
    throw 'Setup replaced the original shortcut or changed the backup.'
}

# Leave a valid newer registration without a program folder, just as after
# preserving an interrupted installation under a backup name.
if ((Get-GaugeFileHash $uninstaller) -ne $installedUninstallerHash -or
    (Get-ItemPropertyValue -LiteralPath $registration -Name InstallLocation) -ne $dest) {
    throw 'Refusing to change an unverified version.'
}
Set-ItemProperty -LiteralPath $registration -Name DisplayVersion -Value '65535.0.0'
Invoke-GaugeShortcutCheck 0 -KeepRegistration
$recovery = Start-Process -FilePath $Installer -ArgumentList '/S' -WindowStyle Hidden -PassThru -Wait
if ($recovery.ExitCode -ne 16 -or (Test-Path -LiteralPath $dest) -or
    (Get-ItemPropertyValue -LiteralPath $registration -Name DisplayVersion) -ne '65535.0.0') {
    throw 'Setup ignored the installed version after a recovery backup.'
}
Set-ItemProperty -LiteralPath $registration -Name DisplayVersion -Value $version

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

# Only use the entry this script just created in the empty hosted account.
# Force a failure after file activation by occupying the remaining link slots.
if ($env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_ACTIONS -cne 'true' -or
    (Get-ItemPropertyValue -LiteralPath $registration -Name InstallLocation) -ne $dest -or
    (Get-GaugeFileHash $uninstaller) -ne $installedUninstallerHash) {
    throw 'Refusing to change an unverified registration.'
}
foreach ($slot in 4..99) {
    $path = Join-Path $programs "Gauge ($slot).lnk"
    [IO.File]::Copy($fixture, $path, $false)
    $preserved[$path] = Get-GaugeFileHash $fixture
}
$notice = Join-Path $dest 'llama-NOTICES.txt'
if ((Get-GaugeFileHash $notice) -ne $env:GAUGE_CPU_NOTICES_SHA256) { throw 'Unexpected CPU notice before rollback.' }
$originalNotice = [IO.File]::ReadAllBytes($notice)
$originalRecord = [IO.File]::ReadAllBytes($record)
$prior = [IO.File]::ReadAllText($record).Replace("version=$version", 'version=0.2.0')
[IO.File]::WriteAllText($record, $prior, [Text.Encoding]::ASCII)
[IO.File]::WriteAllText($notice, 'previous notice fixture')
Set-ItemProperty -LiteralPath $registration -Name DisplayVersion -Value '0.2.0'
Assert-GaugeRegistrationFailure 18
[IO.File]::WriteAllBytes($record, $originalRecord)
[IO.File]::WriteAllBytes($notice, $originalNotice)
Set-ItemProperty -LiteralPath $registration -Name DisplayVersion -Value $version

# Change just one ownership signal at a time. Leave the last fixture in
# the disposable account so uninstall must preserve the retargeted entry.
$entry = Get-ItemProperty -LiteralPath $registration
foreach ($value in 0,100) {
    Set-ItemProperty -LiteralPath $registration -Name GaugeShortcutSlot -Value $value
    Assert-GaugeRegistrationFailure 15
}
Set-ItemProperty -LiteralPath $registration -Name GaugeShortcutSlot -Value $entry.GaugeShortcutSlot
Set-ItemProperty -LiteralPath $registration -Name QuietUninstallString -Value ($entry.QuietUninstallString -creplace '/S$', '/s')
Assert-GaugeRegistrationFailure 15
Set-ItemProperty -LiteralPath $registration -Name QuietUninstallString -Value $entry.QuietUninstallString
foreach ($field in 'DisplayName', 'DisplayVersion', 'DisplayIcon', 'InstallLocation', 'UninstallString', 'QuietUninstallString') {
    Set-ItemProperty -LiteralPath $registration -Name $field -Value $target
    Assert-GaugeRegistrationFailure 15
    if ($field -ne 'QuietUninstallString') {
        Set-ItemProperty -LiteralPath $registration -Name $field -Value $entry.$field
    }
}
$foreign = Get-GaugeRegistrationState
Invoke-GaugeShortcutCheck 0 -KeepRegistration
if ((Get-GaugeRegistrationState) -cne $foreign) { throw 'Uninstall changed a retargeted Windows entry.' }
Write-Output 'Registration rollback restored the previous files and version. A retargeted entry survived update and uninstall.'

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
