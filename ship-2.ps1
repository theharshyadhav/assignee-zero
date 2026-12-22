# Assignee Zero - ship step 2: deploy the Forge app and install it on your Jira site.
# Usage: powershell -ExecutionPolicy Bypass -File .\ship-2.ps1 -RenderUrl https://zero-dispatch-xxxx.onrender.com
param(
  [Parameter(Mandatory = $true)][string]$RenderUrl,
  [string]$Site = 'theharshyadhav.atlassian.net'
)
$ErrorActionPreference = 'Continue'
Set-Location (Join-Path $PSScriptRoot 'forge-app')
$RenderUrl = $RenderUrl.TrimEnd('/')
Write-Host "Checking $RenderUrl/healthz (a sleeping free service can take ~50 s)..." -ForegroundColor Cyan
try { Invoke-RestMethod "$RenderUrl/healthz" -TimeoutSec 90 | Out-Null; Write-Host "Zero Dispatch is up." -ForegroundColor Green }
catch { Write-Host "Zero Dispatch did not answer yet - deploying anyway." -ForegroundColor Yellow }

$env:REMOTE_BASE_URL = $RenderUrl
forge variables set REMOTE_BASE_URL $RenderUrl -e development
forge deploy -e development --non-interactive
forge install --site $Site --product jira -e development --non-interactive --confirm-scopes
if ($LASTEXITCODE -ne 0) { forge install --upgrade --site $Site --product jira -e development --non-interactive --confirm-scopes }
Write-Host "`nDONE. Tell Claude 'deployed'." -ForegroundColor Green
