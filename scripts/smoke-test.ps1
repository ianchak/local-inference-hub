param(
  [string]$BaseUrl = 'http://127.0.0.1:8787',
  [ValidateSet('codex','claude')][string]$Provider = 'codex',
  [string]$Project = 'sandbox'
)
$ErrorActionPreference = 'Stop'
if (!$env:GATEWAY_TOKEN) { throw 'Set GATEWAY_TOKEN in this PowerShell process.' }
$headers = @{ Authorization = "Bearer $env:GATEWAY_TOKEN" }
Invoke-RestMethod "$BaseUrl/health" -Headers $headers
$job = Invoke-RestMethod "$BaseUrl/v1/jobs" -Method Post -Headers $headers -ContentType 'application/json' -Body (@{provider=$Provider;project=$Project;task='Reply with the text gateway smoke test successful.';mode='read-only';timeout=120} | ConvertTo-Json)
Write-Host "Submitted job $($job.id)"
$deadline = (Get-Date).AddSeconds(130)
do {
  Start-Sleep -Seconds 2
  $job = Invoke-RestMethod "$BaseUrl/v1/jobs/$($job.id)" -Headers $headers
  Write-Host $job.status
} while ($job.status -in @('queued','running') -and (Get-Date) -lt $deadline)
if ($job.status -ne 'succeeded') { throw "Smoke test unsuccessful: $($job.status) $($job.error)" }
$job.result
