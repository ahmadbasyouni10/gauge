#Requires -Version 7.0
# Inspect the shipped files without loading them. The hosted VM has UAC off
# and developer runtimes installed, so a successful launch can hide both issues.
param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][string]$Installed)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (-not $IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:RUNNER_OS -cne 'Windows' -or $env:GITHUB_RUN_ID -cnotmatch '\A[0-9]+\z') {
    throw 'The binary checks require a disposable GitHub-hosted Windows runner.'
}

function Assert-GaugeManifest([xml]$Manifest, [string]$Name, [bool]$Setup) {
    # NSIS must explicitly request user privileges. Tauri's default manifest
    # can declare only Common Controls. Never allow a request for elevation.
    $levels = @($Manifest.SelectNodes("//*[local-name()='requestedExecutionLevel']"))
    if ($Setup -and $levels.Count -ne 1) {
        throw "Missing execution level in $Name. Check RequestExecutionLevel user in installer.nsi."
    }
    foreach ($entry in $levels) {
        if ($entry.GetAttribute('level') -cne 'asInvoker' -or $entry.GetAttribute('uiAccess') -cnotin '', 'false') {
            throw "Unexpected execution privileges in $Name. Use asInvoker without uiAccess."
        }
    }
}

$tools = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin\10.*\x64\mt.exe'
$mt = Get-ChildItem -Path $tools -File -ErrorAction SilentlyContinue |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
if (-not $mt) { throw 'Missing x64 mt.exe. Check the Windows SDK on the hosted image.' }
$remove = Join-Path $Installed 'Uninstall.exe'
$app = Join-Path $Installed 'gauge-desktop.exe'
$cli = Join-Path $Installed 'gauge.exe'
$server = Join-Path $Installed 'cpu\llama-server.exe'
foreach ($file in $Installer, $remove, $app, $cli, $server) {
    $name = [IO.Path]::GetFileName($file)
    $image = [System.Reflection.PortableExecutable.PEReader]::new([IO.File]::OpenRead($file))
    try {
        $header = $image.PEHeaders.PEHeader
        if ($header.DelayImportTableDirectory.Size) {
            throw "Unexpected delay-loaded dependencies in $name. Review dumpbin /IMPORTS for the release build."
        }
        # A console program can have no resource section or manifest.
        if (-not $header.ResourceTableDirectory.Size -and $file -in $cli, $server) { continue }
    } finally { $image.Dispose() }

    $output = Join-Path $env:RUNNER_TEMP ("gauge-" + [guid]::NewGuid().ToString('N') + '.manifest')
    & $mt.FullName -nologo "-inputresource:$file;#1" "-out:$output"
    if ($LASTEXITCODE -ne 0) { throw "Could not extract the application manifest from $name with mt.exe." }
    $manifest = [xml]::new()
    $manifest.Load($output)
    Assert-GaugeManifest $manifest $name ($file -in $Installer, $remove)
}
Write-Output 'Checked Windows execution privileges and delayed imports in setup and the installed executables.'
