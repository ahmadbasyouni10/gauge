#Requires -Version 7.0
# Only the disposable GitHub runner may provision a missing WebView2 runtime.
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or
    $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:RUNNER_OS -cne 'Windows') {
    throw 'Use package.ps1 and test-installer.ps1 for local builds.'
}
. "$PSScriptRoot\test-path.ps1"

function Test-GaugeWebView {
    $key = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach ($base in @('HKLM:\Software\WOW6432Node', 'HKCU:\Software')) {
        $version = Get-ItemPropertyValue -LiteralPath "$base\$key" -Name pv -ErrorAction SilentlyContinue
        if ($version -and $version -ne '0.0.0.0') { return $true }
    }
    return $false
}

$hasWebView = Test-GaugeWebView
$thin = $hasWebView -and $env:GITHUB_EVENT_NAME -eq 'pull_request'
$cache = Join-Path $env:RUNNER_TEMP 'gauge-tools'
$exe = Join-Path $env:GAUGE_BIN 'gauge-desktop.exe'
$package = & "$PSScriptRoot\package.ps1" -DesktopExe $exe -Toolchain MSVC `
    -OutputDirectory $env:GAUGE_DIST -CacheDirectory $cache -FetchTools -RequireInstalledWebView2:$thin

# Reuse the compiler archive just verified by package.ps1. The test is
# built in a private directory and cannot enter the distribution.
$probe = [guid]::NewGuid().ToString('N')
$dir = Join-Path $env:RUNNER_TEMP "gauge-registration-$probe"
$key = "HKCU:\Software\Gauge-Registration-Test-$probe"
if (Test-Path -LiteralPath $key) { throw 'Expected a fresh registration fixture.' }
New-Item -ItemType Directory -Path $dir | Out-Null
[IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $cache 'nsis-3.13.zip'), $dir)
Copy-Item -LiteralPath "$PSScriptRoot\registration.nsh", "$PSScriptRoot\test-registration.nsi" -Destination $dir
& "$dir\nsis-3.13\makensis.exe" /V2 /WX "/DPROBE=$probe" "$dir\test-registration.nsi"
if ($LASTEXITCODE) { throw 'Could not compile the registration test.' }
$interrupted = Start-Process -FilePath "$dir\test-registration.exe" -WindowStyle Hidden -Wait -PassThru
if ($interrupted.ExitCode -ne 93 -or (Test-Path -LiteralPath $key)) {
    throw "Interrupted Windows registration left an entry or could not stage it (exit $($interrupted.ExitCode))."
}
Write-Output 'Interrupted setup left no Windows registration.'

if (-not $hasWebView) {
    # package.ps1 verified both the SHA-256 digest and the Microsoft signature.
    $runtime = Join-Path $cache 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
    $setup = Invoke-GaugeSystemPath {
        Start-Process -FilePath $runtime -ArgumentList '/silent /install' -WindowStyle Hidden -PassThru -Wait
    }
    if (-not (Test-GaugeWebView)) { throw "WebView2 setup did not complete (exit $($setup.ExitCode))." }
}

& "$PSScriptRoot\test-installer.ps1" -Installer $package.FullName -DesktopExe $exe -Launch

# Exercise the previous installer format using today's app and CLI. This
# checks migration of installed files and ownership. App data is untested.
$previousScript = Join-Path $env:GITHUB_WORKSPACE 'build\previous\packaging\windows\package.ps1'
$previousOutput = Join-Path $env:RUNNER_TEMP ('gauge-previous-' + [guid]::NewGuid().ToString('N'))
$previous = & $previousScript -DesktopExe $exe -CliExe (Join-Path $env:GAUGE_BIN 'gauge.exe') `
    -Toolchain MSVC -Version '0.2.0' -OutputDirectory $previousOutput -CacheDirectory $cache -RequireInstalledWebView2
& "$PSScriptRoot\test-installer.ps1" -Installer $package.FullName -DesktopExe $exe `
    -PreviousInstaller $previous.FullName

# This final check exercises the actual current-user install on the disposable runner.
& "$PSScriptRoot\test-shortcut.ps1" -Installer $package.FullName `
    -DownloadTest:($env:GAUGE_CPU_TEST -in @('1', 'true'))
