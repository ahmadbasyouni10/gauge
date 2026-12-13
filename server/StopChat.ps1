$ErrorActionPreference = 'Stop'
$listener = Get-NetTCPConnection -LocalPort 8080 -LocalAddress 127.0.0.1 -State Listen -ErrorAction SilentlyContinue
if (!$listener) { Write-Host 'Qwen is already stopped.'; return }
$server = Get-Process -Id $listener.OwningProcess
if ($server.Path -ne "$(Split-Path (Split-Path $PSScriptRoot))\LocalAI\llama-server.exe" -or
    $server.CommandLine -notmatch ' -a local-qwen( |$)' -or
    $server.CommandLine -notmatch ' -m Qwen3\.5-9B-Q4_K_M\.gguf( |$)') {
    throw 'Another service owns port 8080. No changes made.'
}
Stop-Process -InputObject $server
$server.WaitForExit(10000) | Out-Null
Write-Host 'Stopped local Qwen.'
