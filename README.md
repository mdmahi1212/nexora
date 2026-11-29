![Nexora — Connect · Share · Belong](frontend/public/brand/banner.jpg)

# Nexora — hybrid LAN + cloud messenger

One chat UI that sends messages over the **local network** (a Python gateway with a real TCP
broker and real UDP discovery) when people are on the same Wi-Fi, and over **Cloudflare**
(Workers + Durable Objects + D1) when they aren't. Messages sent with no route are queued in
the browser and on the gateway, then synced to the cloud **exactly once** (deduplicated by id).

**Offline mesh (the core):** with no internet at all, gateways find each other over **UDP**, link up over **HMAC-authenticated TCP**, and relay messages, receipts and presence **store-and-forward, multi-hop** (A→B→C). Messages for offline devices or gateways wait in SQLite and are delivered on reconnect, exactly once and in order. See [docs/OFFLINE_MESH.md](docs/OFFLINE_MESH.md); live check: `scripts/mesh-demo.py`.

**Network Lab:** a live device map (RTT per link, multi-hop, moving message hops), an X-ray packet inspector for the real TCP frames and UDP datagrams, and a speed duel (direct TCP vs UDP vs cloud). See [docs/NETWORK_LAB.md](docs/NETWORK_LAB.md).

**Social platform (expansion):** profiles, follow/friends/block, posts with photos and 6 audiences, a For you / Following / Latest feed (explainable ranking), reactions, comments, shares, saved items + collections, hashtags, mentions, search, Discover, live grouped notifications, communities (roles, moderation, invites, channels), 24 h stories, events (time zones, RSVP + waitlist, .ics), marketplace, polls. Short videos need Cloudflare R2.

University computer-networking project. Not production-ready. Messages are **not** end-to-end encrypted.

| Part | Tech | Where |
|---|---|---|
| `frontend/` | Vite + React + TS, Tailwind, Zustand, Dexie | Vercel (cloud mode) **and** served by the gateway (LAN mode) |
| `cloud/` | Cloudflare Worker (Hono), Durable Object `ConversationRoom`, D1, R2 (optional) | `wrangler deploy` |
| `gateway/` | Python 3.12+, FastAPI, asyncio TCP broker :8766, UDP discovery :8767, SQLite | a PC on the LAN |

Live: frontend https://nexora-net.vercel.app · API https://nexora-cloud.nexora-cloud.workers.dev

## Apps & sections
* **NEXORA app** (`release/windows/NEXORA.exe`, `release/android/NEXORA.apk`): zero setup. **Auto / Online / Offline** switch: online uses the
  cloud, offline goes device to device over UDP discovery + TCP (nearby people on the same Wi-Fi or hotspot). Guide: `release/INSTALL.md`.
* **LinkBridge** (desktop only, menu → LinkBridge): pair your computers (Ed25519 identities, 6-digit SAS), TLS 1.3 links on the LAN,
  P2P chat, file/folder transfer with resume, folder sync, and internet paths (signaling → STUN → UDP hole punch → QUIC, else an
  end-to-end encrypted relay). Docs: `docs/linkbridge/`. Status and test results: `PROGRESS.md` → *LinkBridge final report*.
* **Offline mesh** between gateways: `docs/OFFLINE_MESH.md`. **Social platform**: `docs/SOCIAL_API.md`. **Deploy**: `DEPLOYMENT.md`.

## Quick start (Windows PowerShell)

```powershell
# 1) cloud API (local dev)
cd nexora\cloud
npm install
npx wrangler d1 migrations apply nexora --local
"JWT_SECRET=$([guid]::NewGuid())$([guid]::NewGuid())" | Out-File -Encoding ascii .dev.vars
npx wrangler dev --port 8787

# 2) frontend build (new terminal)
cd nexora\frontend
npm install
"VITE_API_BASE_URL=http://127.0.0.1:8787`nVITE_GATEWAY_URL=http://localhost:8765" | Out-File -Encoding ascii .env.local
npm run build

# 3) gateway (new terminal)
cd nexora\gateway
python -m venv .venv
.venv\Scripts\pip install fastapi "uvicorn[standard]" aiosqlite pydantic pydantic-settings httpx qrcode pytest pytest-asyncio websockets
Copy-Item .env.example .env      # set NEXORA_CLOUD_API_URL=http://127.0.0.1:8787, LOG_LEVEL=DEBUG to see frames
.venv\Scripts\python -m app.main   # prints http://<LAN-IP>:8765 and a pairing QR

# 4) allow phones on the LAN (admin PowerShell, once)
New-NetFirewallRule -DisplayName "NEXORA TCP" -Direction Inbound -Protocol TCP -LocalPort 8765,8766 -Action Allow -Profile Private
New-NetFirewallRule -DisplayName "NEXORA UDP" -Direction Inbound -Protocol UDP -LocalPort 8767 -Action Allow -Profile Private
```

Open `http://localhost:8765` on the gateway PC. Phones open `http://<LAN-IP>:8765` and pair with the QR
(or the 8-character code at `http://localhost:8765/pair`).

To use the **deployed** cloud from the LAN build: `scripts\build-lan.ps1`, and set
`NEXORA_CLOUD_API_URL=https://nexora-cloud.nexora-cloud.workers.dev` in `gateway\.env`.

## Tests

```powershell
cd nexora\gateway;  .venv\Scripts\python -m pytest -q          # real sockets, 52 tests (incl. 6 mesh)
cd nexora\frontend; npx vitest run                              # NetworkManager, dedup, SHA-256
cd nexora; gateway\.venv\Scripts\python scripts\cloud-smoke.py http://127.0.0.1:8787
cd nexora; gateway\.venv\Scripts\python scripts\sync-test.py http://127.0.0.1:8787 http://127.0.0.1:8765
cd nexora; gateway\.venv\Scripts\python scripts\social-test.py http://127.0.0.1:8787     # 181 social checks
```

Docs: [SOCIAL_API](docs/SOCIAL_API.md) · [DATABASE](docs/DATABASE.md) · [ARCHITECTURE](docs/ARCHITECTURE.md) · [DEMO script](docs/DEMO.md) · [TROUBLESHOOTING](docs/TROUBLESHOOTING.md) · status: [PROGRESS](PROGRESS.md)
