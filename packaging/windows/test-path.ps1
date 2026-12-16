function Assert-GaugeRestrictedHost {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or
        $PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1 -or
        -not [Environment]::Is64BitProcess) {
        throw 'Run this check with non-admin 64-bit Windows PowerShell 5.1.'
    }
}

function Get-GaugeControlFolder([string]$CheckId) {
    return Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) "Gauge verification $CheckId"
}

function Get-GaugePermissionPath([ValidateSet('install', 'smoke', 'smoke-test', 'smoke-default')][string]$Mode) {
    return [IO.Path]::GetFullPath("$PSScriptRoot\..\..\build\gauge-$Mode.permission")
}

function Read-GaugePermission([string]$Mode) {
    $permission = Get-GaugePermissionPath $Mode
    $request = [IO.File]::ReadAllText("$permission.used") | ConvertFrom-Json
    $remaining = $request.expires - [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    if ($request.id -cnotmatch '\A[0-9a-f]{32}\z' -or $request.mode -cne $Mode -or
        $request.user -cne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -or
        $remaining -le 0 -or $remaining -gt 60000) {
        throw 'Missing or expired permission for this hosted check.'
    }
    return $request
}

function Assert-GaugeSmokeFolder([string]$Folder, [switch]$CheckParent) {
    # Node's mkdtempSync appends six characters. The profile stays empty
    # through the privilege change, including hidden files.
    $pattern = '\AGauge ' + [char]0x03a9 + ' [A-Za-z0-9]{6}\z'
    if ([IO.Path]::GetFileName($Folder) -cnotmatch $pattern) { throw 'Expected the issued smoke directory name.' }
    if ([IO.Path]::GetFullPath($Folder) -ne $Folder) { throw 'Expected the full smoke directory path.' }
    if ($CheckParent) {
        $roots = foreach ($base in $env:TEMP, $env:TMP) {
            if ($base) { [IO.Path]::GetFullPath($base).TrimEnd('\') }
        }
        if ([IO.Path]::GetDirectoryName($Folder) -notin $roots) {
            throw 'The smoke driver must use its own temporary directory.'
        }
    }
    $item = Get-Item -LiteralPath $Folder -Force
    if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        [IO.Directory]::GetFileSystemEntries($Folder).Length) { throw 'Expected an empty smoke profile.' }
}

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
