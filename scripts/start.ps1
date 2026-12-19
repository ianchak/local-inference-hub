$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$node = (Get-Command node.exe -ErrorAction Stop).Source
& $node --env-file-if-exists=.env src/main.ts
exit $LASTEXITCODE
