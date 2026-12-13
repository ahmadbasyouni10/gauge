[CmdletBinding()]
param(
    [string]$Model = "$PSScriptRoot\..\LocalAI\Qwen3.5-9B-Q4_K_M.gguf",
    [string]$Bench = "$PSScriptRoot\..\LocalAI\llama-bench.exe",
    [ValidateSet('Desktop','Quiet','Busy')][string]$Scenario,
    [ValidateSet('Quick','Full')][string]$Suite,
    [ValidateRange(0,999)][int]$Layers = 99,
    [switch]$NoOpen,
    [switch]$ShowProgress
)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$Model = (Get-Item -LiteralPath $Model).FullName
$Bench = (Get-Item -LiteralPath $Bench).FullName
if (Get-Process -Name llama-server,llama-bench -ErrorAction SilentlyContinue) {
    throw 'Close llama-server or the previous benchmark before measuring.'
}
Write-Host 'Context sweep  /  llama.cpp' -ForegroundColor Cyan
Write-Host (Split-Path $Model -Leaf)
if (!$Scenario) {
    Write-Host 'Keep your usual apps open for Desktop, close optional apps yourself for Quiet, or use Busy for a heavy workload.'
    $choice = Read-Host '1 Desktop [default]   2 Quiet   3 Busy'
    $Scenario = switch ($choice) { '2' {'Quiet'} '3' {'Busy'} default {'Desktop'} }
}
if (!$Suite) {
    $Suite = if ((Read-Host '1 Quick check [default]   2 Full context sweep') -eq '2') {'Full'} else {'Quick'}
}
$depths = if ($Suite -eq 'Quick') {'0'} else {'0,4096,8192,16384'}
$os = Get-CimInstance Win32_OperatingSystem
$gpu = @()
if (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue) {
    $gpu = @(nvidia-smi.exe --query-gpu=name,memory.used,memory.total,driver_version --format=csv,noheader,nounits)
    Write-Host 'GPU, used MiB, total MiB, driver' $gpu
}
Write-Host 'Available RAM (GiB)' ([math]::Round($os.FreePhysicalMemory/1MB,2))
$id = (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '-' + $Scenario
$folder = New-Item -ItemType Directory -Path "runs\$id"
$flags = @('-ngl',"$Layers",'-fa','on','-p','512','-n','128','-d',$depths,'-r','3','-o','json')
if ($ShowProgress) { $flags += '--progress' }
$meta = [ordered]@{
    schema=1; profile=$Scenario; suite=$Suite; os=$os.Caption; freeKiB=$os.FreePhysicalMemory
    totalKiB=$os.TotalVisibleMemorySize; gpu=$gpu; args=$flags
    sha256=(Get-FileHash -LiteralPath $Model).Hash
}
Write-Host "Running $Suite. Press Ctrl+C to cancel. Results go to $folder"
$lines = & $Bench -m $Model @flags
if ($LASTEXITCODE -ne 0) {throw "llama-bench failed ($LASTEXITCODE). No successful run recorded."}
$rows = @((($lines -join [Environment]::NewLine) | ConvertFrom-Json))
$expected = 2 * $depths.Split(',').Count
if ($rows.Count -ne $expected) {throw "Expected $expected measurements, got $($rows.Count)"}
foreach ($row in $rows) {
    if ($row.avg_ts -le 0 -or $row.samples_ts.Count -ne 3) {throw 'Invalid or incomplete measurement'}
    $row.model_filename = Split-Path $Model -Leaf
}
$path = Join-Path $folder.FullName 'result.json'
@{meta=$meta; rows=$rows} | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $path -Encoding UTF8
$rows | Format-Table n_depth,n_prompt,n_gen,avg_ts,stddev_ts
Write-Host "Saved $path"
& "$PSScriptRoot\Report.ps1" -InputFile $path -OutputFile "$folder\Report.html"
if (!$NoOpen) {Start-Process "$folder\Report.html"}
