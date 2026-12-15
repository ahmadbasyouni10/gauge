#Requires -Version 7.0
# Build only on a Windows x64 host with MSVC, Git and CMake. Use a fresh,
# separately checked-out llama.cpp tree. No build tools are shipped to the user.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Source,
    [Parameter(Mandatory)][string]$Destination
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Assert-GaugeCpuImports([string]$Path) {
    # Check the actual PE, since the build host already has redistributables.
    # This target has no delay-loaded dependencies. Review any new import.
    $system = @(
        'advapi32', 'bcrypt', 'comdlg32', 'crypt32', 'dbghelp', 'dnsapi', 'gdi32',
        'iphlpapi', 'kernel32', 'mswsock', 'ncrypt', 'netapi32', 'normaliz', 'ntdll',
        'ole32', 'oleaut32', 'powrprof', 'psapi', 'rpcrt4', 'secur32', 'shell32',
        'shlwapi', 'user32', 'userenv', 'version', 'winhttp', 'wininet', 'winmm',
        'wintrust', 'ws2_32', 'wtsapi32'
    )
    $image = [System.Reflection.PortableExecutable.PEReader]::new([IO.File]::OpenRead($Path))
    try {
        $headers = $image.PEHeaders
        $pe = $headers.PEHeader
        if ($headers.CoffHeader.Machine -ne 'Amd64' -or $pe.Magic -ne 'PE32Plus' -or
            $pe.Subsystem -ne 'WindowsCui' -or $pe.DelayImportTableDirectory.Size) {
            throw 'Expected a Windows x64 console program with no delayed imports.'
        }
        $table = $pe.ImportTableDirectory
        $reader = $image.GetSectionData($table.RelativeVirtualAddress).GetReader()
        $names = @()
        # Each IMAGE_IMPORT_DESCRIPTOR is 20 bytes. Its name RVA starts at byte 12.
        for ($offset = 12; $offset + 4 -le $table.Size; $offset += 20) {
            $reader.Offset = $offset
            $rva = $reader.ReadInt32()
            if (!$rva) { break }
            $name = $image.GetSectionData($rva).GetReader()
            $dll = $name.ReadUTF8([Math]::Min(260, $name.Length)).Split([char]0)[0]
            if ($dll -notmatch '^([a-z0-9_]+)\.dll$' -or $Matches[1] -notin $system) {
                throw "Unexpected CPU server dependency $dll. Check the static build."
            }
            $names += $dll
        }
        if ('kernel32.dll' -notin $names) { throw 'Missing CPU server import table.' }
        Write-Host "CPU server imports $($names -join ', ')"
    } finally { $image.Dispose() }
}

function Test-GaugeCpuServer([string]$Path, [string]$Commit) {
    # Parse the runner's CPU options before --version exits. No server, model,
    # download or performance measurement is part of this packaging check.
    $info = [Diagnostics.ProcessStartInfo]::new($Path)
    $info.WorkingDirectory = [IO.Path]::GetDirectoryName($Path)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.Environment.Clear()
    foreach ($name in 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'LOCALAPPDATA') {
        $info.Environment[$name] = [Environment]::GetEnvironmentVariable($name)
    }
    $info.Environment['PATH'] = "$env:SystemRoot\System32;$env:SystemRoot"
    $info.Arguments = @(
        '--host 127.0.0.1 --port 0 --offline --no-webui --no-agent --no-webui-mcp-proxy'
        '--cors-origins localhost --no-cors-credentials --no-slots --parallel 1'
        '--reasoning off --fit off --split-mode none --device none --cache-ram 0'
        '--no-cache-prompt --no-context-shift --no-log-prefix --no-log-timestamps'
        '--log-colors off --alias gauge --cache-type-k f16 --cache-type-v f16'
        '--ctx-size 4096 --threads 1 --gpu-layers 0 --no-kv-offload --no-op-offload'
        '--version'
    ) -join ' '
    $process = [Diagnostics.Process]::Start($info)
    try {
        $out = $process.StandardOutput.ReadToEndAsync()
        $err = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit(30000)) {
            $process.Kill()
            $process.WaitForExit()
            throw 'CPU server version check timed out.'
        }
        $report = $out.GetAwaiter().GetResult() + $err.GetAwaiter().GetResult()
        if ($process.ExitCode -ne 0 -or !$report.Contains("build 13171, commit $Commit") -or
            $report -notmatch 'built with MSVC [^\r\n]+ for x64') {
            throw "CPU server version check failed ($($process.ExitCode)). $report"
        }
        Write-Host $report.Trim()
    } finally { $process.Dispose() }
}

function Get-GaugeHeaderNotices([string]$Root, [string]$License) {
    # Some vendors keep the terms only in a header. Extract those comments
    # directly from the checked-out revision instead of maintaining copies.
    $markers = [ordered]@{
        'vendor/miniaudio/miniaudio.h' = 'This software is available as a choice'
        'vendor/stb/stb_image.h' = 'This software is available under 2 licenses'
        'vendor/sheredom/subprocess.h' = 'This is free and unencumbered software'
        'vendor/hash/sha1/sha1.c' = 'SHA-1 in C'
    }
    foreach ($file in $markers.Keys) {
        $header = [IO.File]::ReadAllText((Join-Path $Root $file)).Replace("`r`n", "`n")
        $start = $header.IndexOf($markers[$file], [StringComparison]::Ordinal)
        if ($start -lt 0) { throw "Missing license comment in $file." }
        $end = $header.IndexOf('*/', $start, [StringComparison]::Ordinal)
        if ($end -lt 0) { throw "Incomplete license comment in $file." }
        "$file`n`n$($header.Substring($start, $end - $start).TrimEnd())`n"
    }

    # The amalgamated JSON header carries several distinct MIT attributions.
    $file = 'vendor/nlohmann/json.hpp'
    $credits = [IO.File]::ReadAllLines((Join-Path $Root $file)) -match 'SPDX-FileCopyrightText:|Copyright \(c\)'
    $terms = $License.IndexOf('Permission is hereby granted', [StringComparison]::Ordinal)
    if (!$credits -or $terms -lt 0) { throw 'Missing MIT license or JSON credits.' }
    "$file`n`n$(($credits | Sort-Object -Unique) -join "`n")`n`n$($License.Substring($terms))"
}

function Write-GaugeNewNotice([string]$Path, [string]$Text) {
    # Keep the pinned UTF-8 bytes and refuse a file created during compilation.
    $bytes = [Text.Encoding]::UTF8.GetBytes($Text)
    $stream = [IO.File]::Open($Path, 'CreateNew', 'Write', 'None')
    try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
}

if (!$IsWindows -or !$env:RUNNER_TEMP) { throw 'A Windows build host with RUNNER_TEMP is required.' }
$commit = '88405c1afe4557e6e90e078650d94d61a3a568aa'
$src = (Get-Item -LiteralPath $Source).FullName
$dest = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
$cpu = Join-Path $dest 'cpu'
$licensePath = Join-Path $dest 'llama-LICENSE.txt'
$noticesPath = Join-Path $dest 'llama-NOTICES.txt'
if (Test-Path -LiteralPath $dest) {
    $existing = @(Get-ChildItem -LiteralPath $dest -Force -Name)
    foreach ($output in $cpu, $licensePath, $noticesPath) {
        if ([IO.Path]::GetFileName($output) -in $existing) {
            throw 'Use a fresh destination for the CPU server and both notice files.'
        }
    }
}
$head = & git.exe -C $src rev-parse --verify HEAD
if ($LASTEXITCODE -ne 0 -or $head -cne $commit) { throw 'Expected the pinned llama.cpp b13171 checkout.' }
$changes = & git.exe -C $src status --porcelain --ignored --untracked-files=all
if ($LASTEXITCODE -ne 0 -or $changes) { throw 'The llama.cpp checkout must be clean, including ignored files.' }

# The upstream app collects licenses/LICENSE-*. Also retain the vendors' own
# notices, including cpp-httplib and xxHash, in this server-only distribution.
$files = & git.exe -C $src ls-files -- 'licenses/LICENSE-*' 'vendor/**/LICENSE*' 'vendor/**/NOTICE*' 'vendor/**/COPYING*'
if ($LASTEXITCODE -ne 0 -or 'vendor/cpp-httplib/LICENSE' -notin $files -or 'vendor/hash/xxhash/LICENSE' -notin $files) {
    throw 'Missing third-party notices in the pinned source.'
}
$license = [IO.File]::ReadAllText((Join-Path $src 'LICENSE')).Replace("`r`n", "`n").TrimEnd() + "`n"
$notices = foreach ($file in $files) {
    $body = [IO.File]::ReadAllText((Join-Path $src $file)).Replace("`r`n", "`n").TrimEnd()
    if (!$body) { throw "Empty upstream notice in $file." }
    "$file`n`n$body`n"
}
$notices += Get-GaugeHeaderNotices $src $license

# A shallow checkout reports a commit count of one. Preserve the upstream
# release number and the exact source revision in this distinct Gauge build.
$build = Join-Path $env:RUNNER_TEMP ('gauge-cpu-' + [guid]::NewGuid().ToString('N'))
$options = @(
    '-A', 'x64', '-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded'
    '-DLLAMA_BUILD_NUMBER=13171', "-DLLAMA_BUILD_COMMIT=$commit"
    '-DBUILD_SHARED_LIBS=OFF', '-DGGML_BACKEND_DL=OFF', '-DGGML_CPU_ALL_VARIANTS=OFF'
    '-DGGML_CPU=ON', '-DGGML_CUDA=OFF', '-DGGML_VULKAN=OFF', '-DGGML_RPC=OFF'
    '-DGGML_BLAS=OFF', '-DGGML_LLAMAFILE=OFF', '-DGGML_OPENMP=OFF', '-DGGML_CCACHE=OFF'
    # GGML_NATIVE=OFF alone enables other x86 extensions on native builds.
    '-DGGML_NATIVE=OFF', '-DGGML_SSE42=OFF', '-DGGML_AVX=OFF', '-DGGML_AVX2=OFF'
    '-DGGML_BMI2=OFF', '-DGGML_AVX_VNNI=OFF', '-DGGML_AVX512=OFF'
    '-DLLAMA_BUILD_TESTS=OFF', '-DLLAMA_BUILD_EXAMPLES=OFF', '-DLLAMA_BUILD_APP=OFF'
    '-DLLAMA_BUILD_SERVER=ON', '-DLLAMA_BUILD_UI=OFF', '-DLLAMA_USE_PREBUILT_UI=OFF'
    '-DLLAMA_OPENSSL=OFF', '-DLLAMA_BUILD_BORINGSSL=OFF', '-DLLAMA_BUILD_LIBRESSL=OFF'
    '-DLLAMA_CONNECT=OFF', '-DLLAMA_LLGUIDANCE=OFF'
    '-DGGML_OPENMP_FETCH=OFF', '-DGGML_CPU_KLEIDIAI=OFF', '-DFETCHCONTENT_FULLY_DISCONNECTED=ON'
)
& cmake.exe -S $src -B $build @options
if ($LASTEXITCODE -ne 0) { throw 'CPU server configuration failed.' }
& cmake.exe --build $build --config Release --target llama-server --parallel 2
if ($LASTEXITCODE -ne 0) { throw 'CPU server compilation failed.' }

$exe = Join-Path $cpu 'llama-server.exe'
[IO.Directory]::CreateDirectory($cpu) | Out-Null
[IO.File]::Copy((Join-Path $build 'bin\Release\llama-server.exe'), $exe)
Assert-GaugeCpuImports $exe
Test-GaugeCpuServer $exe $commit
if (@(Get-ChildItem -LiteralPath $cpu -Force).Count -ne 1) { throw 'Unexpected CPU runtime files.' }
Write-GaugeNewNotice $licensePath $license
Write-GaugeNewNotice $noticesPath ($notices -join "`n")
