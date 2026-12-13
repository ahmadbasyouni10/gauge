param([Parameter(Mandatory)][string]$InputFile,[Parameter(Mandatory)][string]$OutputFile)
$ErrorActionPreference = 'Stop'
$node = Get-Command node.exe -ErrorAction SilentlyContinue
$bundled = [IO.Path]::GetFullPath("$PSHOME\..\node\bin\node.exe")
if ($node -or (Test-Path -LiteralPath $bundled)) {
    $runtime = if ($node) { $node.Source } else { $bundled }
    & $runtime "$PSScriptRoot\server\report.mjs" $InputFile $OutputFile
    if ($LASTEXITCODE -eq 0) { return }
}
$json = Get-Content -LiteralPath $InputFile -Raw -Encoding UTF8
if (!($json | ConvertFrom-Json).rows) {throw 'Missing rows'}
$page = Get-Content "$PSScriptRoot\view.html" -Raw -Encoding UTF8
$page.Replace('<!--DATA-->', $json.Replace('<','\u003c')) | Set-Content -LiteralPath $OutputFile -Encoding UTF8
