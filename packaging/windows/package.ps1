#Requires -Version 7.0
# Run on the Windows build host. No PowerShell is required on the destination PC.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$DesktopExe,
    [Parameter(Mandatory)][ValidateSet('GNU', 'MSVC')][string]$Toolchain,
    [string]$CliExe,
    [string]$Version,
    [string]$OutputDirectory = (Join-Path $PSScriptRoot 'dist'),
    [string]$CacheDirectory = (Join-Path ([IO.Path]::GetTempPath()) 'gauge-windows-tools'),
    [switch]$FetchTools,
    [switch]$RequireInstalledWebView2
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

# Pin archives, even when they are already cached. The runtime is also Authenticode-checked.
function Get-GaugeBuildInput([string]$Name, [string]$Url, [string]$Sha256, [long]$Bytes) {
    $path = Join-Path $CacheDirectory $Name
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
        if (-not $FetchTools) {
            throw "Missing $Name in the build cache. Use -FetchTools to retrieve verified build inputs."
        }
        # The verified archive is copied from staging to the build cache.
        $scratchDrive = (Get-Item -LiteralPath $stage).PSDrive
        $cacheDrive = (Get-Item -LiteralPath $CacheDirectory).PSDrive
        $stagingBytes = if ($scratchDrive.Name -eq $cacheDrive.Name) { 2 * $Bytes } else { $Bytes }
        if (($null -ne $scratchDrive.Free -and $scratchDrive.Free -lt $stagingBytes) -or
            ($null -ne $cacheDrive.Free -and $cacheDrive.Free -lt $Bytes)) {
            throw "Not enough room for $Name in the build cache or temporary directory."
        }
        $partial = Join-Path $stage $Name
        & curl.exe --proto '=https' --proto-redir '=https' --fail --location --silent --show-error --retry 2 --max-time 600 --output $partial $Url
        if ($LASTEXITCODE -ne 0) { throw "Download failed for $Name." }
        if ((Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ne $Sha256) {
            throw "Unexpected SHA-256 for $Name. Review the upstream release before updating its pin."
        }
        Copy-Item -LiteralPath $partial -Destination $path
    }
    if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $Sha256) {
        throw "Bad cached SHA-256 for $Name. Keep the file for inspection and use a clean cache."
    }
    return $path
}

function Assert-GaugeMicrosoftFile([string]$Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $Path
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|,\s*)O=Microsoft Corporation(,|$)') {
        throw "Invalid Microsoft signature on $([IO.Path]::GetFileName($Path))."
    }
}

function Assert-GaugeExecutable([string]$Path, [switch]$Gui) {
    $image = [System.Reflection.PortableExecutable.PEReader]::new([IO.File]::OpenRead($Path))
    try {
        $headers = $image.PEHeaders
        if ($headers.CoffHeader.Machine -ne 'Amd64') { throw 'Only Windows x64 payloads are supported.' }
        if ($Gui -and $headers.PEHeader.Subsystem -ne 'WindowsGui') {
            throw 'Build the desktop executable with Windows GUI subsystem enabled for releases.'
        }
        # Each IMAGE_IMPORT_DESCRIPTOR is 20 bytes. Its DLL name RVA starts at byte 12.
        $table = $headers.PEHeader.ImportTableDirectory
        $imports = $image.GetSectionData($table.RelativeVirtualAddress).GetReader()
        $dynamicLoader = $false
        for ($offset = 12; $offset + 4 -le $table.Size; $offset += 20) {
            $imports.Offset = $offset
            $nameRva = $imports.ReadInt32()
            if (-not $nameRva) { break }
            $name = $image.GetSectionData($nameRva).GetReader()
            $dll = $name.ReadUTF8([Math]::Min(260, $name.Length)).Split([char]0)[0]
            if ($dll -eq 'WebView2Loader.dll') { $dynamicLoader = $true }
            if ($dll -match '^(vcruntime\d|msvcp\d|libgcc|libwinpthread|libstdc\+\+|sqlite3\.dll)') {
                throw "The package would be missing $dll. Link this dependency statically or review its redistribution."
            }
        }
        if ($Gui -and ($dynamicLoader -ne ($Toolchain -eq 'GNU'))) {
            throw 'The actual WebView2 loader import disagrees with -Toolchain. Check the Windows target and build output.'
        }
    } finally { $image.Dispose() }
}

function Add-GaugeCpuPayload([string]$From, [string]$To) {
    # A build without the bundled runtime is valid. A partial or stale bundle is not.
    $pins = [ordered]@{
        'cpu\llama-server.exe' = $env:GAUGE_CPU_SHA256
        'llama-LICENSE.txt'    = $env:GAUGE_CPU_LICENSE_SHA256
        'llama-NOTICES.txt'    = $env:GAUGE_CPU_NOTICES_SHA256
    }
    $cpu = Join-Path $From 'cpu'
    if (-not ($pins.Values -join '') -and -not (Test-Path -LiteralPath $cpu) -and
        -not (Test-Path -LiteralPath (Join-Path $From 'llama-LICENSE.txt')) -and
        -not (Test-Path -LiteralPath (Join-Path $From 'llama-NOTICES.txt'))) { return }
    foreach ($pin in $pins.Values) {
        if ($pin -cnotmatch '\A[0-9a-f]{64}\z') { throw 'Missing or invalid SHA-256 for the CPU bundle.' }
    }
    # The pinned upstream MIT license, encoded as UTF-8 with LF line endings.
    if ($env:GAUGE_CPU_LICENSE_SHA256 -ne '94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d') {
        throw 'Review the changed llama.cpp license before packaging it.'
    }
    $directory = Get-Item -LiteralPath $cpu -Force
    if (-not $directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The CPU payload must be a regular directory.'
    }
    $files = @(Get-ChildItem -LiteralPath $cpu -Force)
    if ($files.Count -ne 1 -or $files[0].Name -cne 'llama-server.exe') {
        throw 'The CPU directory must contain only llama-server.exe.'
    }
    foreach ($relative in $pins.Keys) {
        $item = Get-Item -LiteralPath (Join-Path $From $relative) -Force
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -eq 0) {
            throw "Expected a regular, nonempty file for $relative."
        }
        $staged = Join-Path $To $item.Name
        Copy-Item -LiteralPath $item.FullName -Destination $staged
        if ((Get-FileHash -LiteralPath $staged -Algorithm SHA256).Hash -ne $pins[$relative]) {
            throw "Unexpected SHA-256 for $relative."
        }
    }
    Assert-GaugeExecutable (Join-Path $To 'llama-server.exe')
    return "/DCPU_SHA256=$env:GAUGE_CPU_SHA256"
}

if ($env:OS -ne 'Windows_NT') { throw 'Run this packaging step on a Windows host.' }
if (-not $PSBoundParameters.ContainsKey('Version')) {
    $config = Join-Path $PSScriptRoot '..\..\desktop\src-tauri\tauri.conf.json'
    $Version = (Get-Content -Raw -LiteralPath $config | ConvertFrom-Json).version
}
if ($Version -cnotmatch '\A[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}\z') {
    throw 'Use a three-part Windows package version.'
}
if (($Version.Split('.') | ForEach-Object { [int]$_ } | Measure-Object -Maximum).Maximum -gt 65535) {
    throw 'Windows file version components cannot exceed 65535.'
}
$DesktopExe = (Get-Item -LiteralPath $DesktopExe).FullName
$source = Split-Path -Parent $DesktopExe
$icon = Join-Path $PSScriptRoot '..\..\desktop\src-tauri\icons\icon.ico'
if (-not $CliExe -and (Test-Path -LiteralPath (Join-Path $source 'gauge.exe') -PathType Leaf)) {
    $CliExe = Join-Path $source 'gauge.exe'
}
$CacheDirectory = [IO.Directory]::CreateDirectory($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($CacheDirectory)).FullName
$OutputDirectory = [IO.Directory]::CreateDirectory($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)).FullName
$leaf = 'gauge-package-' + [guid]::NewGuid().ToString('N')
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$stage = Join-Path $tempRoot $leaf
New-Item -Path $stage -ItemType Directory | Out-Null
try {
    $definitions = @('/V2', '/WX', "/DVERSION=$Version")
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'installer.nsi') -Destination $stage
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'registration.nsh') -Destination $stage
    $gui = Join-Path $stage 'gauge-desktop.exe'
    Copy-Item -LiteralPath $DesktopExe -Destination $gui
    Assert-GaugeExecutable $gui -Gui
    $definitions += @(Add-GaugeCpuPayload $source $stage)
    if ($CliExe) {
        $cli = Join-Path $stage 'gauge.exe'
        Copy-Item -LiteralPath $CliExe -Destination $cli
        Assert-GaugeExecutable $cli
        $definitions += '/DHAS_CLI'
    }
    if ($Toolchain -eq 'GNU') {
        $loader = Join-Path $stage 'WebView2Loader.dll'
        Copy-Item -LiteralPath (Join-Path $source 'WebView2Loader.dll') -Destination $loader
        Assert-GaugeMicrosoftFile $loader
        Assert-GaugeExecutable $loader
        $definitions += '/DHAS_LOADER'
    }
    if (Test-Path -LiteralPath $icon -PathType Leaf) {
        Copy-Item -LiteralPath $icon -Destination $stage
        $definitions += '/DHAS_ICON'
    }

    $zip = Get-GaugeBuildInput 'nsis-3.13.zip' 'https://github.com/tauri-apps/binary-releases/releases/download/nsis-3.13/nsis-3.13.zip' 'BA63DFFC4410EE89193E1CB5A41989991BD77C61068DA17E3156D136B7B0B3D8' 2363925
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, (Join-Path $stage 'tools'))
    $compiler = Join-Path $stage 'tools\nsis-3.13\makensis.exe'
    $variant = 'webview2-required'
    if (-not $RequireInstalledWebView2) {
        $variant = 'offline'
        $runtimeName = 'MicrosoftEdgeWebView2RuntimeInstallerX64.exe'
        $runtime = Get-GaugeBuildInput $runtimeName 'https://msedge.sf.dl.delivery.mp.microsoft.com/filestreamingservice/files/43207df9-e138-4c66-b6d4-73b5f82d6702/MicrosoftEdgeWebView2RuntimeInstallerX64.exe' '00E9D4B9A1FC262393234092F4AA5EC565479CAED2801D2DF01634A7429674EB' 295406344
        Copy-Item -LiteralPath $runtime -Destination $stage -Force
        Assert-GaugeMicrosoftFile (Join-Path $stage $runtimeName)
        $definitions += '/DHAS_RUNTIME'
    }
    Push-Location -LiteralPath $stage
    try {
        & $compiler @definitions 'installer.nsi' | Out-Host
        if ($LASTEXITCODE -ne 0) { throw "NSIS failed with code $LASTEXITCODE." }
    } finally { Pop-Location }

    $name = "Gauge-$Version-windows-x64-$variant-setup.exe"
    $dest = Join-Path $OutputDirectory $name
    Copy-Item -LiteralPath (Join-Path $stage 'Gauge-Setup.exe') -Destination $dest -Force
    $hash = (Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash.ToLowerInvariant()
    # Unix shasum treats a carriage return as part of the installer filename.
    [IO.File]::WriteAllText("$dest.sha256", "$hash  $name`n", [Text.Encoding]::ASCII)
    Get-Item -LiteralPath $dest
} finally {
    $actual = (Get-Item -LiteralPath $stage -Force).FullName
    if ($actual -eq [IO.Path]::GetFullPath((Join-Path $tempRoot $leaf)) -and (Split-Path -Leaf $actual) -eq $leaf) {
        Remove-Item -LiteralPath $actual -Recurse -Force
    }
}
