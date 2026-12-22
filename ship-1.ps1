# Assignee Zero - ship step 1: push the code to GitHub and register the Forge app.
# Usage (PowerShell, inside the unzipped Assignee-Zero folder):
#   powershell -ExecutionPolicy Bypass -File .\ship-1.ps1 -RepoUrl https://github.com/<you>/assignee-zero.git
param([Parameter(Mandatory = $true)][string]$RepoUrl)
$ErrorActionPreference = 'Continue'
Set-Location $PSScriptRoot

Write-Host "`n== 1/3 Pushing code to $RepoUrl ==" -ForegroundColor Cyan
if (-not (Test-Path .git)) { git init -b main | Out-Null }
git config user.name "Harsh Yadav"
git config user.email "theharshyadhav@gmail.com"
function Commit($paths, $msg) {
  foreach ($p in $paths) { if (Test-Path $p) { git add -- $p } }
  git diff --cached --quiet; if ($LASTEXITCODE -ne 0) { git commit -q -m $msg }
}
Commit @('.gitignore', 'LICENSE', 'README.md', 'CREDITS.md') 'Project scaffold, licence and credits'
Commit @('dispatcher/src', 'dispatcher/package.json', 'dispatcher/package-lock.json', 'dispatcher/test') 'Zero Dispatch: A2A endpoint, planner, fleet scheduler, simulator'
Commit @('dispatcher') 'Zero Dispatch: live dashboard and 3D floor view'
Commit @('forge-app') 'Forge app: agent connector, Fleet Ops Rovo agent, issue panel, Teamwork Graph'
Commit @('robot', 'firmware') 'Robot bridge and ESP32 rover firmware with dead-man stop'
Commit @('docs', 'tools') 'Setup, hardware and demo docs'
git add -A; Commit @('.') 'Deploy config and ship scripts'
git branch -M main
git remote remove origin 2>$null
git remote add origin $RepoUrl
git push -u origin main --force

Write-Host "`n== 2/3 Installing the Forge CLI and logging in ==" -ForegroundColor Cyan
Write-Host "Create an API token at https://id.atlassian.com/manage/api-tokens and paste it when asked." -ForegroundColor Yellow
npm install -g @forge/cli
forge settings set usage-analytics false
forge login

Write-Host "`n== 3/3 Registering the app ==" -ForegroundColor Cyan
Set-Location forge-app
npm install
forge register "Assignee Zero"
$id = (Select-String -Path manifest.yml -Pattern 'id:\s*(ari:cloud:ecosystem::app/[0-9a-f-]+)').Matches[0].Groups[1].Value
Set-Location ..
git add -A; git commit -q -m "Register Forge app id"; git push

Write-Host "`nDONE. Paste this line back to Claude:" -ForegroundColor Green
Write-Host "FORGE_APP_ID=$id" -ForegroundColor Green
