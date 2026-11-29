# Deployment

## Cloud (Cloudflare Worker + D1 + Durable Objects)
```powershell
cd cloud
npx wrangler d1 migrations apply nexora --remote
npx wrangler deploy
```
The LinkBridge signaling and relay DOs (`LbSignalRoom`, `LbRelaySession`) ship in the same Worker (migration tag `v3`, SQLite-backed, free plan). Check them at `https://<worker>/api/linkbridge/health`.

## Frontend (Vercel)
Run `vercel deploy --prod` from `nexora\`. `vercel.json` builds `frontend\`.

## Gateway / app (Windows)
* Run `release\windows\NEXORA.exe`. It's built with PyInstaller (the command is in `PROGRESS.md`; add `--icon gateway/nexora.ico --collect-submodules watchdog --hidden-import psutil --hidden-import cryptography --add-data "<gateway>/app/linkbridge/migrations;app/linkbridge/migrations"`).
* From source: `cd gateway; .venv\Scripts\python -m app.main`.
* Start on sign-in (optional): `powershell -ExecutionPolicy Bypass -File scripts\install-startup.ps1 -Exe C:\NEXORA\NEXORA.exe`.

### Windows Firewall for LinkBridge (admin PowerShell)
```powershell
New-NetFirewallRule -DisplayName "NEXORA LinkBridge TCP" -Direction Inbound -Protocol TCP -LocalPort 8768 -Action Allow -Profile Private
New-NetFirewallRule -DisplayName "NEXORA LinkBridge UDP" -Direction Inbound -Protocol UDP -LocalPort 8769 -Action Allow -Profile Private
```
The internet path (STUN, hole punching, QUIC) uses an outbound ephemeral UDP socket and needs no inbound rule.

## Self-hosted relay (optional, for big files)
```powershell
$env:LB_RELAY_SECRET = "<long random secret>"
docker compose up -d relay
cd cloud
npx wrangler secret put LB_RELAY_SECRET
```
`wrangler secret put` asks for the same secret. Then set the Worker var `LB_RELAY_URL = "<public-host>:8790"` and choose **Self-hosted relay** in LinkBridge → Settings.
