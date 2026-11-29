![Nexora — Connect · Share · Belong](frontend/public/brand/banner.jpg)

<div align="center">

# Nexora

### A hybrid LAN + cloud communication ecosystem

[![Website](https://img.shields.io/badge/Website-nexora-net.vercel.app-635bff?style=for-the-badge&logo=vercel)](https://nexora-net.vercel.app)
[![Cloud API](https://img.shields.io/badge/Cloud_API-Cloudflare-F38020?style=for-the-badge&logo=cloudflare)](https://nexora-cloud.nexora-cloud.workers.dev)
[![Python](https://img.shields.io/badge/Python-3.12-3776AB?style=for-the-badge&logo=python&logoColor=white)](gateway/)
[![TypeScript](https://img.shields.io/badge/TypeScript-React-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](frontend/)

**Chat, social, calls and files across the internet — or directly over your local network with no internet at all.**

[Website](https://nexora-net.vercel.app) · [Download](https://nexora-net.vercel.app/download) · [Documentation](docs/) · [Testing](#testing) · [Known limitations](#known-limitations)

> **University computer-networking project · prototype · not production-ready**

</div>

---

## Overview

Nexora is an offline-first, hybrid communication platform built around three transport environments:

- **Cloud mode** — Hono on Cloudflare Workers, Durable Objects and D1.
- **LAN mode** — real UDP discovery and HMAC-authenticated TCP connections through an embedded Python gateway.
- **Offline mesh** — SQLite journals, deduplicated replication and store-and-forward delivery between gateways.

The same React interface is used for the website, Windows executable, Android application and Termux gateway. Users can switch between **Auto**, **Online** and **Offline** routing, while the app queues and synchronizes messages across available paths.

> Nexora is a real networking prototype, not a simulation. However, many networking claims have currently been tested on loopback or the same host rather than across separate real-world networks.

---

## Highlights

- Hybrid LAN and cloud message routing
- UDP peer discovery and direct TCP messaging
- Offline mesh replication with store-and-forward
- UUID-based deduplication and exactly-once synchronization
- Resumeable chunked file transfer with SHA-256 validation
- Social profiles, feeds, communities, stories, events and marketplace
- WebRTC calls and direct file transfer
- UDP walkie-talkie and LAN games
- LinkBridge for paired computer-to-computer communication
- Network Lab with topology, packet inspection and transport benchmarks
- Windows and Android application shells

---

## Architecture

```mermaid
flowchart TB
    subgraph Device[App on a PC or Phone]
        UI[React + TypeScript UI]
        ROUTER[Hybrid Network Manager]
        OUTBOX[(IndexedDB / Dexie Outbox)]

        subgraph Node[Embedded Python Node]
            HTTP[FastAPI :8765]
            TCP[TCP Broker :8766]
            UDP[UDP Discovery :8767]
            LIVE[Live UDP :8770]
            BRIDGE[LinkBridge :8768 / :8769]
            DB[(SQLite WAL)]
        end

        UI --> ROUTER
        ROUTER --> OUTBOX
        ROUTER --> HTTP
        HTTP --> TCP
        TCP <--> DB
        UDP --> DB
        TCP <--> LIVE
        TCP <--> BRIDGE
    end

    subgraph Nearby[Nexora devices on the same LAN]
        PEER_A[Peer Node A]
        PEER_B[Peer Node B]
    end

    subgraph Cloud[Cloudflare]
        WORKER[Hono Worker]
        D1[(D1 Database)]
        ROOM[ConversationRoom DO]
        INBOX[UserInbox DO]
        SIGNAL[LinkBridge Signal / Relay DO]

        WORKER --> D1
        WORKER --> ROOM
        WORKER --> INBOX
        WORKER --> SIGNAL
    end

    UDP <-. UDP Broadcast .-> PEER_A
    TCP <==> PEER_A
    TCP <==> PEER_B
    ROUTER -- HTTPS / WebSocket --> WORKER
    BRIDGE -. Signaling / Relay .-> SIGNAL
```

### Core components

| Component | Responsibility |
|---|---|
| [`frontend/`](frontend/) | Shared React interface for web, Windows, Android and Termux |
| [`gateway/`](gateway/) | Python asyncio TCP/UDP sockets, mesh, SQLite, files and LinkBridge |
| [`cloud/`](cloud/) | Cloudflare API, D1, Durable Objects, chat and social platform |
| [`relay/`](relay/) | Optional self-hosted relay for encrypted LinkBridge traffic |
| [`android/`](android/) | Chaquopy, Android services and WebView shell |
| [`shared/`](shared/) | Shared protocol and message definitions |
| [`docs/`](docs/) | Architecture and feature documentation |

---

## How it works

### 1. Nearby discovery

Nexora nodes broadcast UDP discovery packets on port `8767`. Matching nodes authenticate through an HMAC challenge-response handshake and establish a TCP link on port `8766`.

Discovery supports:

- `DISCOVER`
- `ANNOUNCE`
- `HEARTBEAT`
- `GOODBYE`

Peers that stop sending packets are removed after 45 seconds of silence.

### 2. Local replication

Every replicated record receives a global identity:

```text
(origin_gateway, origin_seq)
```

The mesh journal stores messages, receipts and other records. Nodes perform live replication and reconnect catch-up, then deduplicate records through primary keys and origin-sequence pairs.

### 3. Store-and-forward

If a recipient is temporarily offline, messages remain in the gateway journal. Once the recipient reconnects, the gateway delivers undelivered records in order. Peer mode limits routing to nodes that host conversation members rather than flooding every peer.

### 4. Hybrid routing

The frontend can select:

| Mode | Behavior |
|---|---|
| **Auto** | Use LAN when healthy and all recipients are reachable; otherwise use cloud or queue |
| **Online** | Prefer cloud transport |
| **Offline** | Prefer the local gateway and LAN mesh |

Health checks use hysteresis and exponential backoff, while the IndexedDB outbox retains unsent messages until a route becomes available.

### 5. Exactly-once synchronization

Client-generated UUIDv4 IDs, database conflict handling and sequence-based deduplication prevent replayed messages from creating duplicate records across LAN and cloud paths.

---

## Communication ports

| Port | Protocol | Purpose |
|---|---:|---|
| `8765` | TCP / HTTP / WebSocket | FastAPI app and local API |
| `8766` | TCP | Framed broker protocol and mesh links |
| `8767` | UDP | Peer discovery |
| `8768` | TCP | LinkBridge TLS connections |
| `8769` | UDP | Signed LinkBridge discovery |
| `8770` | UDP | Live voice and Network Lab traffic |
| Ephemeral | UDP | STUN, hole punching and QUIC |

---

## Feature status

| Area | Status |
|---|---|
| Cloud chat, groups, receipts and realtime updates | ✅ Implemented |
| LAN TCP broker and UDP discovery | ✅ Same-host and single-LAN tested |
| Hybrid routing, outbox and cloud sync | ✅ Implemented |
| Offline mesh and store-and-forward | ✅ Same-host · 🧪 Real-device testing pending |
| Peer mode on Windows | ✅ Implemented |
| Peer mode on Android | 🧪 Build tested; no real-phone verification |
| Chunked TCP file transfer | ✅ Implemented |
| Direct WebRTC file transfer | 🧪 Experimental |
| Social platform | ✅ Implemented |
| Stories and short videos | 🟡 Partial — D1 chunks, no transcoding |
| Voice and video calls | 🧪 Experimental |
| LAN games and walkie-talkie | 🧪 Experimental |
| E2E direct messages | 🟡 Partial — no safety-number verification |
| LinkBridge LAN transfers and folder sync | ✅ Same-host |
| LinkBridge internet traversal | 🟡 Experimental across NAT |
| Network Lab | ✅ Same-host |
| Windows application | ✅ Smoke-tested · unsigned |
| Android application | 🧪 Debug-signed build |
| Bluetooth, Music Lab, Watch Together | 📋 Planned |

Legend:

- ✅ Implemented
- 🟡 Partial or incomplete
- 🧪 Experimental
- 📋 Planned

---

## Social platform

Nexora includes a cloud social platform alongside its messenger.

- Profiles and privacy controls
- Follow requests, friends and blocking
- Posts, reactions, comments and shares
- Explainable *For You*, *Following* and *Latest* feeds
- Hashtags, mentions and FTS5 search
- Communities with roles and moderation
- 24-hour stories
- Short videos
- Events with IANA time zones and waitlists
- Marketplace listings
- Polls, saved posts and collections
- Live notifications through Durable Objects

The feed uses a deterministic weighted ranking model:

```text
score = 0.45 × recency
      + 0.25 × relationship
      + 0.15 × engagement
      + 0.10 × community
      + 0.05 × interests
```

---

## LinkBridge

LinkBridge is a separate computer-to-computer system for trusted devices.

- Ed25519 device identities
- 6-digit SAS pairing
- Signed UDP discovery
- LAN TLS 1.3 connections with certificate pinning
- STUN and NAT classification
- UDP hole punching
- Direct TCP fallback
- QUIC where supported
- End-to-end encrypted Cloudflare or self-hosted relay fallback
- P2P chat and file transfer
- Folder synchronization with conflict copies and version history
- Resume after restart

LinkBridge is designed for desktop use and is still experimental on Android.

Full details are available in [`docs/linkbridge/`](docs/linkbridge/).

---

## Network Lab

Nexora includes an educational networking dashboard:

- Live mesh topology
- RTT and multi-hop display
- X-ray packet inspector
- TCP frame and UDP datagram visibility
- Direct TCP, direct UDP and cloud speed comparison
- Loss and packet-reordering counters

> The recorded loopback benchmark is not evidence of real Wi-Fi performance.

See [`docs/NETWORK_LAB.md`](docs/NETWORK_LAB.md).

---

## Technology stack

| Layer | Technologies |
|---|---|
| Frontend | Vite, React, TypeScript, Tailwind CSS, Zustand, Dexie, React Router |
| Gateway | Python 3.12, asyncio, FastAPI, Uvicorn, Pydantic, SQLite/aio​sqlite |
| Networking | Raw TCP framing, UDP datagrams, HMAC authentication, WebRTC |
| Cloud | Cloudflare Workers, Hono, Zod, D1, Durable Objects |
| LinkBridge | Ed25519, X25519, TLS 1.3, ChaCha20-Poly1305, aioquic |
| Android | Gradle, Chaquopy, Java shell, WebView, foreground service |
| Windows | PyInstaller, application-style Chrome/Edge window |
| Hosting | Vercel, Cloudflare, optional Docker relay |
| Tests | pytest, pytest-asyncio, Vitest, scripted HTTP suites |

---

## Quick start

### Prerequisites

- Node.js and npm
- Python 3.12+
- Cloudflare account for remote deployment

### Cloud API

```powershell
cd cloud
npm install
npx wrangler d1 migrations apply nexora --local
"JWT_SECRET=$([guid]::NewGuid())$([guid]::NewGuid())" | Out-File -Encoding ascii .dev.vars
npx wrangler dev --port 8787
```

### Frontend

```powershell
cd frontend
npm install
"VITE_API_BASE_URL=http://127.0.0.1:8787`nVITE_GATEWAY_URL=http://localhost:8765" | Out-File -Encoding ascii .env.local
npm run build
```

### Python gateway

```powershell
cd gateway
python -m venv .venv
.venv\Scripts\pip install fastapi "uvicorn[standard]" aiosqlite pydantic pydantic-settings httpx qrcode pytest pytest-asyncio websockets
Copy-Item .env.example .env
.venv\Scripts\python -m app.main
```

Open `http://localhost:8765`. Phones on the LAN can open `http://<LAN-IP>:8765` and pair with the displayed QR code or 8-character code.

### Windows Firewall

Run once in an administrator PowerShell:

```powershell
New-NetFirewallRule -DisplayName "NEXORA TCP" -Direction Inbound -Protocol TCP -LocalPort 8765,8766,8768 -Action Allow -Profile Private
New-NetFirewallRule -DisplayName "NEXORA UDP" -Direction Inbound -Protocol UDP -LocalPort 8767,8769,8770 -Action Allow -Profile Private
```

For full setup instructions, see [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md).

---

## Installation

| Platform | Package | Requirements |
|---|---|---|
| Web | [nexora-net.vercel.app](https://nexora-net.vercel.app) | Modern browser |
| Windows | `NEXORA.exe` | Windows 10/11 |
| Android | `NEXORA.apk` | Android 7.0+ arm64 or x86_64 |
| Termux | `nexora-gateway.zip` | Termux from F-Droid |
| iPhone | Not available | Requires an Apple developer build pipeline |

Download builds from the [Nexora download page](https://nexora-net.vercel.app/download).

### Security warnings

Windows builds are currently unsigned, and Android APK builds are debug-signed. Browser and operating-system warnings may appear because Nexora is distributed outside trusted app stores.

Only install Nexora from the official website and inspect its source. Release signing, trusted distribution channels and reproducible builds remain planned work.

See [`release/INSTALL.md`](release/INSTALL.md) for end-user instructions.

---

## Testing

Networking tests use real sockets rather than mocks.

```powershell
cd gateway
.venv\Scripts\python -m pytest -q

cd ..\frontend
npx vitest run

cd ..\cloud
npx vitest run

cd ..
.\gateway\.venv\Scripts\python scripts\cloud-smoke.py http://127.0.0.1:8787
.\gateway\.venv\Scripts\python scripts\sync-test.py http://127.0.0.1:8787 http://127.0.0.1:8765
.\gateway\.venv\Scripts\python scripts\social-test.py http://127.0.0.1:8787
.\gateway\.venv\Scripts\python scripts\mesh-demo.py
```

The latest recorded gateway suite reports 111 passing tests, including LinkBridge coverage, 50 MB and 200 MB transfer tests. Frontend and cloud suites report 28 and 38 passing tests respectively.

These results are recorded project evidence and should not be confused with a clean independent CI run from this README change.

---

## Security model

- PBKDF2-SHA256 password hashing
- Short-lived HS256 JWTs and rotating hashed refresh tokens
- Membership checks before chat, social and WebSocket operations
- Zod and Pydantic input validation
- HMAC mesh challenge-response with fresh nonces
- ECDH P-256 / AES-256-GCM direct-message encryption
- Ed25519 identities and TLS 1.3 pinning in LinkBridge
- Loopback-only local APIs and Network Lab capture
- Secret redaction in Network Lab output

### Remaining security gaps

LAN messages, mesh replication and group chats are not end-to-end encrypted. Nodes can store plaintext. E2E direct messages do not yet provide safety-number verification, and Nexora has not undergone an external security audit.

---

## Known limitations

- No real-phone test record is included in the repository.
- Most mesh tests run on loopback or one physical computer.
- LinkBridge has not been verified across two separate NATed networks.
- UDP broadcast does not cross subnets and may be blocked by AP isolation.
- Symmetric NAT or blocked UDP may require the relay.
- Android QUIC support is unavailable.
- Android background behavior depends on vendor battery policies.
- Windows builds are unsigned.
- D1 storage is limited by the account's 500 MB free-tier allowance.
- R2 is not enabled, so media currently uses D1 chunk storage.
- Short videos are not transcoded.
- Group end-to-end encryption, safety numbers and signed peer identities remain unfinished.

---

## Future roadmap

- Bluetooth discovery and transport
- Nearby Share
- Music Lab synchronized playback
- Watch Together
- Voice rooms and larger group calls
- Offline posts and comments
- Delay-tolerant forwarding with end-to-end encryption
- Server-side short-video transcoding
- Richer stories and close-friends features
- Cross-device continuity
- Group E2E sender-key encryption
- Verified identities and safety numbers
- Signed Windows and Android releases
- Google Play, F-Droid or Microsoft Store distribution
- iOS application

See [`docs/ROADMAP_V2.md`](docs/ROADMAP_V2.md).

---

## Repository map

```text
nexora/
├── frontend/       React application shared by web and native shells
├── gateway/        Python node, TCP broker, UDP discovery and mesh
├── cloud/          Cloudflare Worker, D1 and Durable Objects
├── relay/          Optional Docker relay for LinkBridge
├── android/        Chaquopy and Android foreground-service shell
├── release/        Installation and packaging instructions
├── shared/         Shared protocol definitions
├── scripts/        Smoke, sync, social and mesh test helpers
└── docs/           Architecture and feature documentation
```

---

## Documentation

| Document | Description |
|---|---|
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | System architecture |
| [`docs/OFFLINE_MESH.md`](docs/OFFLINE_MESH.md) | Offline mesh design |
| [`docs/NETWORK_LAB.md`](docs/NETWORK_LAB.md) | Network map, X-ray and speed duel |
| [`docs/SOCIAL_API.md`](docs/SOCIAL_API.md) | Social API reference |
| [`docs/DATABASE.md`](docs/DATABASE.md) | Database schema overview |
| [`docs/linkbridge/`](docs/linkbridge/) | LinkBridge networking, protocol and security |
| [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) | Deployment instructions |
| [`docs/DEMO.md`](docs/DEMO.md) | Demonstration script |
| [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) | Common setup problems |
| [`PROGRESS.md`](PROGRESS.md) | Detailed status and test evidence |

---

## Links

- **Website:** https://nexora-net.vercel.app
- **Download:** https://nexora-net.vercel.app/download
- **Cloud API:** https://nexora-cloud.nexora-cloud.workers.dev
- **Repository:** https://github.com/mdmahi1212/nexora

---

<div align="center">

**Nexora — Connect · Share · Belong**

*One app for nearby and faraway communication.*

</div>
