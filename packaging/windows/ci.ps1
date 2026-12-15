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
$version = (Get-Content -Raw -LiteralPath 'desktop/src-tauri/tauri.conf.json' | ConvertFrom-Json).version
$package = & "$PSScriptRoot\package.ps1" -DesktopExe $exe -Toolchain MSVC -Version $version `
    -OutputDirectory $env:GAUGE_DIST -CacheDirectory $cache -FetchTools -RequireInstalledWebView2:$thin

if (-not $hasWebView) {
    # package.ps1 verified both the SHA-256 digest and the Microsoft signature.
    $runtime = Join-Path $cache 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
    $setup = Invoke-GaugeSystemPath {
        Start-Process -FilePath $runtime -ArgumentList '/silent /install' -WindowStyle Hidden -PassThru -Wait
    }
    if (-not (Test-GaugeWebView)) { throw "WebView2 setup did not complete (exit $($setup.ExitCode))." }
}

& "$PSScriptRoot\test-installer.ps1" -Installer $package.FullName -DesktopExe $exe -Launch `
    -DownloadTest:($env:GAUGE_CPU_TEST -in @('1', 'true'))

# Exercise the previous installer format using today's app and CLI. This
# checks migration of installed files and ownership. App data is untested.
$previousScript = Join-Path $env:GITHUB_WORKSPACE 'build\previous\packaging\windows\package.ps1'
$previousOutput = Join-Path $env:RUNNER_TEMP ('gauge-previous-' + [guid]::NewGuid().ToString('N'))
$previous = & $previousScript -DesktopExe $exe -CliExe (Join-Path $env:GAUGE_BIN 'gauge.exe') `
    -Toolchain MSVC -Version '0.2.0' -OutputDirectory $previousOutput -CacheDirectory $cache -RequireInstalledWebView2
& "$PSScriptRoot\test-installer.ps1" -Installer $package.FullName -DesktopExe $exe `
    -PreviousInstaller $previous.FullName

# This final check exercises the actual current-user install on the disposable runner.
& "$PSScriptRoot\test-shortcut.ps1" -Installer $package.FullName
