# Build the frontend that the gateway serves on the LAN, pointed at the DEPLOYED cloud API.
# Usage (from nexora\):  .\scripts\build-lan.ps1 [-Api https://nexora-cloud.nexora-cloud.workers.dev]
param([string]$Api = "https://nexora-cloud.nexora-cloud.workers.dev")
$ErrorActionPreference = "Stop"
Push-Location "$PSScriptRoot\..\frontend"
try {
  $env:VITE_API_BASE_URL = $Api
  $env:VITE_GATEWAY_URL = "http://localhost:8765"   # LAN gateway for local discovery (People Near Me, walkie-talkie)
  npm.cmd run build
  Write-Host "Built frontend\dist against $Api with LAN gateway ws://localhost:8765. Restart the gateway to serve it." -ForegroundColor Green
} finally {
  Remove-Item Env:VITE_API_BASE_URL, Env:VITE_GATEWAY_URL -ErrorAction SilentlyContinue
  Pop-Location
}
