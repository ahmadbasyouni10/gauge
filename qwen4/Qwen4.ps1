#requires -Version 7.0
[CmdletBinding()]
param(
    [ValidateSet('Plan', 'Menu', 'Download', 'Verify', 'Bench', 'Chat', 'Replay', 'Coding')]
    [string]$Action = 'Plan',
    [ValidateRange(0, 40)][int]$CpuExperts = 24,
    [ValidateSet('Desktop', 'Busy', 'Quiet')][string]$Scenario = 'Desktop',
    [switch]$Sweep,
    [switch]$AllowGaming
)
$ErrorActionPreference = 'Stop'
$benchRoot = Split-Path $PSScriptRoot
$runtime = Join-Path (Split-Path $benchRoot) 'LocalAI'
$dir = Join-Path $runtime 'qwen4'
$manifest = Get-Content "$PSScriptRoot\files.json" -Raw | ConvertFrom-Json
$weights = Join-Path $dir $manifest.files[0].target
$origin = 'http://127.0.0.1:8081'
Write-Host "Qwen4 35B   IQ3_XXS + Q8_0 n-gram   37.30 GB from scratch"
Write-Host $dir
if ($Action -eq 'Menu') {
    $choice = Read-Host '1 Download / resume   2 Verify   3 Quick benchmark   4 Chat   5 Coding (16K)   Enter to exit'
    $Action = switch ($choice) { '1' {'Download'} '2' {'Verify'} '3' {'Bench'} '4' {'Chat'} '5' {'Coding'} default {'Exit'} }
}
if ($Action -eq 'Coding' -and !$PSBoundParameters.ContainsKey('CpuExperts')) { $CpuExperts = 29 }
$contextSize = if ($Action -eq 'Coding') { '16384' } else { '8192' }
$common = @('-ngl','99','--n-cpu-moe',"$CpuExperts",'-fa','on','-ctk','q8_0','-ctv','q8_0')
$reasoning = if ($Action -in 'Replay','Coding') { '--reasoning','off','--cache-ram','0' } else { '--reasoning-effort','low' }
$chatArgs = $common + @('-a','local-qwen4','-c',$contextSize,'-np','1') + $reasoning +
    @('--offline','--host','127.0.0.1','--port','8081','--cors-origins',$origin,'--no-agent')
$depths = if ($Sweep) { '0,4096,8192,16384' } else { '0' }
$benchArgs = $common + @('-p','512','-n','128','-d',$depths,'-r','3','-o','json')

function Assert-WeightFile($Path, $Entry) {
    $file = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
    if (!$file -or $file.Length -ne $Entry.bytes) {
        throw "Missing or incomplete file at $Path. Run Download first."
    }
    Write-Host "Verifying SHA-256 of $($file.Name)"
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash -ne $Entry.sha256) {
        throw "SHA-256 mismatch. Move the suspect file aside before retrying Download: $Path"
    }
}

function Receive-Weights {
    $missing = [long]0
    foreach ($entry in $manifest.files) {
        $final = Join-Path $dir $entry.target
        if (Test-Path -LiteralPath $final) { continue }
        $part = Get-Item -LiteralPath "$final.part" -ErrorAction SilentlyContinue
        if ($part.Length -gt $entry.bytes) { throw "Unexpected partial file size: $part" }
        $missing += $entry.bytes - $part.Length
    }
    $drive = (Get-Item -LiteralPath $runtime).PSDrive
    if ($missing -gt 0 -and $drive.Free -lt ($missing + 2GB)) {
        throw 'Insufficient space for the remaining weight files and 2 GiB of headroom.'
    }
    New-Item -Type Directory -Path $dir -Force | Out-Null
    foreach ($entry in $manifest.files) {
        $final = Join-Path $dir $entry.target
        if (Test-Path -LiteralPath $final) {
            Assert-WeightFile $final $entry
            continue
        }
        $part = "$final.part"
        $uri = "https://huggingface.co/$($manifest.repo)/resolve/$($manifest.revision)/$($entry.source)"
        if ((Get-Item -LiteralPath $part -ErrorAction SilentlyContinue).Length -ne $entry.bytes) {
            Write-Host "Downloading $($entry.source)"
            & curl.exe --disable --fail --location --proto '=https' --continue-at - --retry 3 --connect-timeout 30 --progress-bar --output $part $uri
            if ($LASTEXITCODE -ne 0) { throw "Download interrupted. Run Download again to resume ($LASTEXITCODE)." }
        }
        Assert-WeightFile $part $entry
        Rename-Item -LiteralPath $part -NewName $entry.target
    }
    Write-Host 'Both files verified. No inference process was started.'
}

function Invoke-QwenBenchmark {
    $os = Get-CimInstance Win32_OperatingSystem
    $gpu = @(nvidia-smi.exe --query-gpu=name,memory.used,memory.total,driver_version --format=csv,noheader,nounits)
    $meta = [ordered]@{
        schema=1; profile=$Scenario; suite=$(if ($Sweep) {'Full'} else {'Quick'})
        os=$os.Caption; freeKiB=$os.FreePhysicalMemory; totalKiB=$os.TotalVisibleMemorySize
        gpu=$gpu; args=$benchArgs; sha256=$manifest.files[0].sha256; source=$manifest
    }
    $lines = & "$runtime\llama-bench.exe" -m $weights @benchArgs
    if ($LASTEXITCODE -ne 0) { throw "llama-bench exited with code $LASTEXITCODE." }
    $rows = @(($lines -join [Environment]::NewLine) | ConvertFrom-Json)
    if ($rows.Count -ne 2 * $depths.Split(',').Count) { throw 'Incomplete benchmark output.' }
    foreach ($d in $depths.Split(',')) {
        foreach ($n in 0,128) {
            $test = @($rows | Where-Object { $_.n_depth -eq [int]$d -and $_.n_gen -eq $n })
            $prompt = if ($n -eq 0) {512} else {0}
            if ($test.Count -ne 1 -or $test[0].n_prompt -ne $prompt -or $test[0].samples_ts.Count -ne 3 -or $test[0].avg_ts -le 0) {
                throw "Invalid result at depth $d with n_gen $n."
            }
            $test[0].model_filename = $manifest.files[0].target
        }
    }
    $id = (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '-' + $Scenario
    $folder = New-Item -ItemType Directory -Path "$benchRoot\runs\$id"
    $json = Join-Path $folder.FullName 'result.json'
    @{meta=$meta; rows=$rows} | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $json -Encoding utf8
    $rows | Format-Table n_depth,n_prompt,n_gen,avg_ts,stddev_ts
    Write-Host "Saved $json"
    Write-Host 'Refresh Gauge and open Run history to compare against the 9B baseline.'
}


switch ($Action) {
    'Exit' { return }
    'Plan' {
        Write-Host "llama-bench.exe -m $weights $benchArgs"
        Write-Host "llama-server.exe -m $weights $chatArgs"
        Write-Host 'Preview only. No files downloaded or models loaded.'
        return
    }
    'Download' { Receive-Weights; return }
}
if ($Action -ne 'Verify') {
    if ((Get-Process -Name llama-server,llama-bench -ErrorAction SilentlyContinue) -or
        (!$AllowGaming -and (Get-Process -Name cod -ErrorAction SilentlyContinue))) {
        throw 'Finish gaming and stop any llama.cpp server or benchmark first. No process was closed.'
    }
    if ($Action -in 'Chat','Replay','Coding' -and (Get-NetTCPConnection -LocalPort 8081 -State Listen -ErrorAction SilentlyContinue)) {
        throw 'Port 8081 is occupied.'
    }
}
foreach ($entry in $manifest.files) { Assert-WeightFile (Join-Path $dir $entry.target) $entry }
if ($Action -eq 'Verify') { Write-Host 'Both files passed SHA-256 verification.'; return }
if ($Action -eq 'Bench') { Invoke-QwenBenchmark; return }
Write-Host "Open $origin after the server starts. Press Ctrl+C in this window to stop it."
& "$runtime\llama-server.exe" -m $weights @chatArgs
if ($LASTEXITCODE -ne 0) { throw "llama-server exited with code $LASTEXITCODE." }
