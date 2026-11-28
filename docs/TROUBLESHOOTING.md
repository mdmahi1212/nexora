# Troubleshooting

## Phone can't open `http://<LAN-IP>:8765`
* **Windows Firewall** blocks inbound connections by default. Run this once in an *admin* PowerShell:
  ```powershell
  New-NetFirewallRule -DisplayName "NEXORA TCP" -Direction Inbound -Protocol TCP -LocalPort 8765,8766 -Action Allow -Profile Private
  New-NetFirewallRule -DisplayName "NEXORA UDP" -Direction Inbound -Protocol UDP -LocalPort 8767 -Action Allow -Profile Private
  ```
  Also make sure the Wi-Fi network is set to **Private**: `Get-NetConnectionProfile`, then
  `Set-NetConnectionProfile -InterfaceAlias "Wi-Fi" -NetworkCategory Private`.
* Guest / "client isolation" Wi-Fi blocks device-to-device traffic. Use a normal home network or a phone hotspot.
* The gateway prints the IP it detected. Check it with `Get-NetIPAddress -AddressFamily IPv4 | Where InterfaceAlias -match "Wi-Fi"`.

## Gateways don't link into a mesh
* Both need the **same** `NEXORA_MESH_KEY`. Diagnostics shows each gateway's key fingerprint, and they must match. A wrong key logs `auth_failed`.
* UDP broadcast doesn't cross routers or subnets, so set `NEXORA_MESH_PEERS=<other-ip>:8766`.
* The firewall must allow TCP 8766 and UDP 8767 (see the rules above).
* Two gateways on **one** PC: use `NEXORA_MESH_PEERS=127.0.0.1:8766` on the second one, since same-host broadcast is one-way on Windows.

## "pairing_required" / pairing code rejected
Devices other than the gateway PC must pair first. Codes are **single-use** and expire after **5 minutes**. Make a new one at
`http://localhost:8765/pair` on the gateway PC. To skip pairing in a lab, set `NEXORA_REQUIRE_PAIRING=false` in `gateway\.env`.

## Port already in use
```powershell
Get-NetTCPConnection -LocalPort 8765,8766 -State Listen | Select LocalPort,OwningProcess
Get-NetUDPEndpoint -LocalPort 8767 | Select LocalPort,OwningProcess
Stop-Process -Id <PID>
```
Or change `NEXORA_HTTP_PORT / NEXORA_TCP_PORT / NEXORA_UDP_PORT` in `gateway\.env`.

## "Local mode unavailable from this origin"
The Vercel site is HTTPS. Browsers block it from calling `http://192.168.x.x` (mixed content and private-network access).
Open the app from the gateway itself: `http://<LAN-IP>:8765`. Cloud mode works from both.

## Two gateways on one PC only see each other one way
Both bind UDP 8767 with `SO_REUSEADDR`. Windows delivers each broadcast to only one of those sockets. Use two machines,
or give the second gateway a different `NEXORA_UDP_PORT` (it then won't hear the default port).

## Messages stuck with the "waiting to sync" icon
* The profile has to be **cloud-linked**: sign in with a cloud account (local-only profiles never sync).
* `gateway\.env` needs `NEXORA_CLOUD_API_URL`. Check it with Diagnostics → **Test sync**.
* "re-login needed" means the cloud session expired. Sign out and back in. The queue is kept.

## Service worker / install as app doesn't work on the LAN URL
Service workers need HTTPS or `localhost`. On `http://192.168.x.x` the app runs normally without the offline shell.

## Cloud file upload says "Cloud file storage is disabled"
R2 needs a card on file even on the free plan. Enable R2 in the Cloudflare dashboard, then run
`npx wrangler r2 bucket create nexora-files`, uncomment `[[r2_buckets]]` in `cloud\wrangler.toml`, set
`FILES_CLOUD_ENABLED = "true"`, and run `npx wrangler deploy`. LAN file transfer doesn't need R2.

## Wrangler
* `npm install` warns about blocked install scripts: run `npm approve-scripts workerd esbuild` in `cloud\`.
* `Not authenticated`: run `npx wrangler login`, then `npx wrangler whoami`.
* `no such table` locally after changing `database_id` in `wrangler.toml`: local D1 state is stored per database id, so run
  `npx wrangler d1 migrations apply nexora --local` again.
* `429 rate_limited`: 50 sign-ups/hour per IP; 10 failed logins per account (100 per IP) per 15 min. Wait 15 min, or clear: `npx wrangler d1 execute nexora --remote --command "DELETE FROM rate_limits"`.
* Local D1 is in a weird state: delete `cloud\.wrangler\state`, then run `npx wrangler d1 migrations apply nexora --local` again.
* A CORS error from a new frontend URL: add the origin to `ALLOWED_ORIGINS` in `cloud\wrangler.toml` and redeploy.

## Vercel
* The build fails on `../shared`: deploy from the `nexora\` folder (`vercel.json` there builds `frontend\`), not from `frontend\`.
* Cloud is unreachable after deploy: the API URL is baked in at build time. Redeploy with
  `vercel deploy --prod --build-env VITE_API_BASE_URL=https://<worker>.workers.dev`.
