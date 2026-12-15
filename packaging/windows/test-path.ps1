# Start-Process -Environment adds PowerShell and the machine/user PATH back
# on Windows. Instead, have the probes and the tested process inherit this one.
function Invoke-GaugeSystemPath([scriptblock]$Action) {
    $savedPath = $env:Path
    $system = [Environment]::SystemDirectory
    $where = Join-Path $system 'where.exe'
    try {
        $env:Path = "$system;$([Environment]::GetFolderPath('Windows'))"
        # A broken probe must fail the known hit before we test for absence.
        $checks = [ordered]@{ 'cmd.exe' = 0; 'git.exe' = 1; 'node.exe' = 1; 'pwsh.exe' = 1 }
        foreach ($tool in $checks.Keys) {
            $probe = Start-Process -FilePath $where -ArgumentList "/Q $tool" -WindowStyle Hidden -PassThru -Wait
            if ($probe.ExitCode -ne $checks[$tool]) {
                throw "Unexpected search result for $tool on the Windows system path."
            }
        }
        & $Action
    } finally {
        $env:Path = $savedPath
    }
}
