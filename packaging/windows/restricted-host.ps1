#Requires -Version 7.0
# Host-side code only. The installed programs inherit the Windows PowerShell
# child's restricted token and system PATH, never this controller's PATH.
function Start-GaugeRestrictedHost(
    [ValidateSet('test-first-open.ps1', 'restricted-step.ps1')][string]$Script,
    [ValidatePattern('\A[0-9a-f]{32}\z')][string]$CheckId
) {
    $system = [Environment]::SystemDirectory
    $hostExe = Join-Path $system 'WindowsPowerShell\v1.0\powershell.exe'
    $helper = Join-Path $PSScriptRoot $Script
    $start = [Diagnostics.ProcessStartInfo]::new((Join-Path $system 'runas.exe'))
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.ArgumentList.Add('/trustlevel:0x20000')
    $start.ArgumentList.Add(('"{0}" -NoProfile -NonInteractive -WindowStyle Hidden -File "{1}" -CheckId {2}' -f $hostExe, $helper, $CheckId))
    $driver = [Diagnostics.Process]::Start($start)
    try {
        if (-not $driver.WaitForExit(15000)) { throw 'Timed out starting restricted Windows PowerShell.' }
        if ($driver.ExitCode -ne 0) { throw "Restricted Windows PowerShell launcher exited with code $($driver.ExitCode)." }
    } finally {
        $driver.Dispose()
    }
}

# smoke.mjs removes all runner variables. Pass a single-use permission through
# the disposable checkout instead. Neither the ticket nor the result goes in
# the fresh application profile or the directory uploaded by the workflow.
function Invoke-GaugeRestrictedStep(
    [ValidateSet('install', 'smoke', 'smoke-test', 'smoke-default')][string]$Mode
) {
    $permission = Get-GaugePermissionPath $Mode
    [IO.File]::Move($permission, "$permission.used")
    $id = (Read-GaugePermission $Mode).id
    $request = @{ mode = $Mode; folder = if ($Mode -ne 'install') { $env:GAUGE_HOME } }
    $control = Get-GaugeControlFolder $id
    New-Item -ItemType Directory -Path $control | Out-Null
    [IO.File]::WriteAllText((Join-Path $control 'request.json'), ($request | ConvertTo-Json -Compress))
    $result = Join-Path $control 'result.txt'
    $timer = [Diagnostics.Stopwatch]::StartNew()
    Start-GaugeRestrictedHost 'restricted-step.ps1' $id
    # runas exits when it starts the child. Only accept a report for this call.
    # The outer driver still measures the entire launch from before pwsh starts.
    $limit = switch ($Mode) { 'install' { 120000 } 'smoke' { 60000 } default { 720000 } }
    while (-not [IO.File]::Exists($result)) {
        if ($timer.ElapsedMilliseconds -ge $limit) { throw "Restricted $Mode timed out." }
        Start-Sleep -Milliseconds 50
    }
    $report = [IO.File]::ReadAllText($result)
    if ($report -cmatch '\AFailed during [a-z]+ at line [0-9]+ \([a-zA-Z0-9]+, -?[0-9]+\)\.\z') {
        throw "Restricted $Mode failed. $report"
    }
    if ($report -cnotmatch "\A$id $Mode (-?[0-9]{1,10})\z") { throw "Invalid restricted $Mode result." }
    return [int]$Matches[1]
}
