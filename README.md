![Nexora — Connect · Share · Belong](frontend/public/brand/banner.jpg)

<div align="center">

# Nexora

### One app for nearby and faraway: chat, social, calls and files, over the internet *or* straight across your Wi-Fi with no internet at all.

| | |
|---|---|
| 🌐 **Official website** | **https://nexora-net.vercel.app** |
| 💻 **GitHub repository** | **https://github.com/mdmahi1212/nexora** |
| ⬇️ **Download the apps** | **https://nexora-net.vercel.app/download** (Windows `.exe`, Android `.apk`, Termux kit) |
| 🏷️ **Releases** | https://github.com/mdmahi1212/nexora/releases *(see the [note on releases](#where-the-installers-live))* |
| ☁️ **Cloud API** | https://nexora-cloud.nexora-cloud.workers.dev |

*University computer-networking project · prototype · **not production-ready***

</div>

---

## Table of contents

1. [Vision](#1-vision)
2. [Objectives](#2-objectives)
3. [Project status at a glance](#3-project-status-at-a-glance)
4. [System architecture](#4-system-architecture)
5. [Technology stack](#5-technology-stack)
6. [**The local communication system (deep dive)**](#6-the-local-communication-system-deep-dive)
7. [Cloud communication and synchronization](#7-cloud-communication-and-synchronization)
8. [LinkBridge: computer-to-computer P2P](#8-linkbridge-computer-to-computer-p2p)
9. [Live channel: calls, games, walkie-talkie](#9-live-channel-calls-games-walkie-talkie)
10. [Network Lab](#10-network-lab)
11. [Social platform](#11-social-platform)
12. [Feature catalogue and how users interact with it](#12-feature-catalogue-and-how-users-interact-with-it)
13. [Security model](#13-security-model)
14. [Installation](#14-installation)
15. [Developer setup](#15-developer-setup)
16. [Testing](#16-testing)
17. [Development timeline (Nov 19 – Nov 30, 2026)](#17-development-timeline-nov-19--nov-30-2026)
18. [Known limitations](#18-known-limitations)
19. [Future roadmap](#19-future-roadmap)
20. [Repository map](#20-repository-map)
21. [Further documentation](#21-further-documentation)

---

## 1. Vision

Most messaging apps quietly assume two things: that everyone has internet, and that the best path between two phones runs through a data centre. Both assumptions break more often than people think, during blackouts, floods, flights, on ships, in exam halls, in remote villages, or when mobile data runs out. Even when the internet is available, sending a photo to the person sitting next to you means uploading it abroad and downloading it again.

**Nexora is built around a different idea: the network should adapt to where people are.**

* When people are **far apart**, Nexora works like a modern messenger and social network through the cloud.
* When people are **nearby** (same Wi-Fi, or one phone's hotspot), Nexora devices **find each other over UDP and talk directly over TCP**, with no internet, no server and no setup.
* When neither path is available, messages **wait on the device** and are delivered automatically, exactly once, when a path returns.

The long-term ambition is to grow Nexora into **a complete social media and communication ecosystem that combines internet-based communication, local peer-to-peer networking, offline capabilities and new cross-device experiences**: messaging, a social feed, communities, voice rooms, synchronized music and video, and seamless movement between phones, tablets and computers. See the [Future roadmap](#19-future-roadmap).

---

## 2. Objectives

| # | Objective | How it shows up in the code |
|---|---|---|
| O1 | Demonstrate **real** transport-layer networking (not simulated) | Raw `asyncio` TCP broker with a custom framed protocol, `SOCK_DGRAM` UDP discovery with `SO_BROADCAST`, UDP voice with sequence numbers and loss counters |
| O2 | Keep communication working **without internet** | Peer mode node in every app, offline mesh, store-and-forward journal in SQLite |
| O3 | **Hybrid routing** between LAN and cloud per message | `frontend/src/network/NetworkManager.ts` with health checks, hysteresis and an outbox |
| O4 | **Exactly-once** delivery and sync across both paths | Client-generated UUIDv4 primary keys, `INSERT … ON CONFLICT DO NOTHING`, journal dedup by `(origin, seq)` |
| O5 | A full **social platform** on top of messaging | Cloudflare Worker + D1 + Durable Objects: posts, feed ranking, communities, stories, events, marketplace, polls |
| O6 | **Secure P2P** between a user's computers | LinkBridge: Ed25519 identities, TLS 1.3 with pinning, STUN/hole punching/QUIC, E2E relay |
| O7 | **Make the network visible** for teaching | Network Lab: live topology map, X-ray packet inspector, TCP vs UDP vs cloud speed duel |
| O8 | **Same UI everywhere** | One Vite build served by the website, the Windows app, the Android APK and the Termux kit |

---

## 3. Project status at a glance

Legend used throughout this document:

| Badge | Meaning |
|---|---|
| ✅ **Implemented** | Built and covered by automated tests or a documented manual run |
| 🟡 **Partial** | Works, but with an important gap (described next to it) |
| 🧪 **Experimental** | Built and tested only on one machine / in emulation; not yet proven on real separate devices or networks |
| 📋 **Planned** | Designed or listed on the roadmap; no working code yet |

> **Honesty note.** Almost all networking tests so far ran on **one PC** (two or three nodes on loopback / one host) plus the deployed Cloudflare backend. The Android APK builds and its exact Python bundle passes the test suite on a PC, but the project records **no run on a real phone yet**, and LinkBridge has **not yet been run between two separate networks**. These items are marked 🧪 below and need verification.

| Area | Status |
|---|---|
| Cloud messaging (1:1, groups, receipts, typing, realtime) | ✅ |
| LAN gateway: TCP broker + UDP discovery | ✅ (same-host + single LAN) |
| Hybrid routing (Auto / Online / Offline) + outbox + cloud sync, no duplicates | ✅ |
| Offline gateway mesh (multi-hop, store-and-forward) | ✅ same-host · 🧪 across real machines |
| Zero-setup peer mode in the apps | ✅ PC · 🧪 phone |
| Local file transfer over TCP (chunked, SHA-256, resume) | ✅ |
| Direct WebRTC file sending (any size, nothing stored) | 🧪 |
| Social platform (feed, profiles, communities, stories, events, market, polls) | ✅ |
| Short videos / video stories | 🟡 ≤ 25 MB via D1 chunk storage; no transcoding; R2 not enabled |
| Voice/video calls (WebRTC) | 🧪 |
| LAN games (Tic-Tac-Toe, Connect Four), waves | 🧪 |
| UDP walkie-talkie | 🧪 |
| End-to-end encrypted 1:1 DMs | 🟡 no safety-number verification, no group E2E |
| People Near Me (LAN radar + cloud "around me") | 🧪 LAN · ✅ cloud API |
| Friends map | 🧪 |
| LinkBridge P2P (pairing, TLS, chat, files, folder sync) | ✅ same-host |
| LinkBridge internet paths (STUN, hole punch, QUIC, relay) | 🟡 same-host via real Cloudflare; real NAT traversal untested |
| Network Lab (map, X-ray, speed duel) | ✅ same-host |
| Windows app (`NEXORA.exe`) | ✅ smoke-tested · unsigned |
| Android app (`NEXORA.apk`) | 🧪 builds; not run on a real phone; debug-signed |
| Bluetooth, Music Lab, Watch Together, voice rooms… | 📋 |

---

## 4. System architecture

Nexora has three big parts plus the apps that package them:

| Part | Folder | Role |
|---|---|---|
| **Frontend** | `frontend/` | The single React app that every platform shows |
| **Node / gateway** | `gateway/` | A Python process that owns the *real sockets*: TCP broker, UDP discovery, mesh, live UDP, LinkBridge, SQLite |
| **Cloud** | `cloud/` | Cloudflare Worker (Hono) + D1 (SQLite) + Durable Objects for accounts, cloud chat, the social platform, LinkBridge signaling and relay |
| Self-hosted relay | `relay/` | Optional Docker relay for LinkBridge (sees ciphertext only) |
| Android shell | `android/` | Chaquopy (embedded Python 3.12) + WebView + foreground service |
| Windows shell | `gateway/launcher.py` | PyInstaller one-file exe that opens an app window |

### 4.1 High-level architecture

```mermaid
flowchart TB
    subgraph Device["📱💻 A user's device (Windows app or Android app)"]
        UI["React app<br/>(same build everywhere)"]
        NM["NetworkManager<br/>route per message"]
        OB[("Dexie / IndexedDB<br/>outbox + cache")]
        subgraph Node["Embedded Nexora node (Python, asyncio)"]
            HTTP["FastAPI :8765<br/>loopback in peer mode"]
            WSA["/ws/local adapter<br/>(1 real TCP client per session)"]
            BR["TCP broker :8766"]
            UDPD["UDP discovery :8767"]
            MESH["Mesh manager<br/>journal + links"]
            LIVE["Live hub<br/>UDP voice :8770"]
            LB["LinkBridge<br/>TLS :8768 · UDP :8769"]
            DB[("SQLite (WAL)")]
        end
        UI --> NM
        NM --> OB
        NM -- "WebSocket" --> WSA
        WSA -- "framed TCP" --> BR
        BR --> DB
        BR <--> MESH
        MESH --> DB
        UDPD -- "peer seen" --> MESH
        LIVE <--> MESH
    end

    subgraph Nearby["Other Nexora devices on the same Wi-Fi / hotspot"]
        N2["Node B"]
        N3["Node C"]
    end

    subgraph Cloud["☁️ Cloudflare"]
        W["Worker (Hono) /api/*"]
        D1[("D1: users, messages,<br/>social, media chunks")]
        DO1["ConversationRoom DO<br/>(chat fan-out)"]
        DO2["UserInbox DO<br/>(notifications)"]
        DO3["LbSignalRoom / LbRelaySession DOs"]
        W --> D1
        W --> DO1
        W --> DO2
        W --> DO3
    end

    UDPD <-. "UDP broadcast<br/>DISCOVER / ANNOUNCE / HEARTBEAT" .-> N2
    MESH <== "authenticated TCP link" ==> N2
    MESH <== "authenticated TCP link" ==> N3
    NM -- "HTTPS + WebSocket" --> W
    Node -- "sync push / pull (HTTPS)" --> W
    LB <-. "signaling · relay" .-> DO3
```

### 4.2 Why a local node exists at all

Browsers **cannot open raw TCP or UDP sockets**. A pure web app can only speak HTTP/WebSocket/WebRTC. So every Nexora app embeds a small Python **node** that owns the real sockets, and the React UI talks to it over a loopback WebSocket. On the node side, the `/ws/local` adapter (`gateway/app/ws_adapter.py`) opens **one real TCP connection to the broker for each browser session**, so every local chat message and file chunk genuinely crosses a TCP socket as a binary frame.

This also explains the three ways to use Nexora:

| Mode | Who runs a node | Typical use |
|---|---|---|
| **Website** (https://nexora-net.vercel.app) | nobody | Cloud-only: chat, social, cloud "nearby". LAN features show a *Get the app* prompt. |
| **Peer mode** (default in the apps) | every device | Zero setup: nearby devices link automatically, device to device. |
| **Gateway mode** (`NEXORA_MODE=gateway`) | one shared PC / Termux phone | A hub for a room: other people just open `http://<gateway-IP>:8765` in a browser and pair with a QR code. |

### 4.3 Ports

| Port | Protocol | Component | Purpose |
|---|---|---|---|
| 8765 | TCP (HTTP/WS) | FastAPI | Web app + local API. Loopback-only in peer mode; LAN-reachable in gateway mode |
| 8766 | TCP | Broker | Framed protocol for devices **and** node-to-node mesh links |
| 8767 | UDP | Discovery | Broadcast `DISCOVER/ANNOUNCE/HEARTBEAT/GOODBYE` |
| 8768 | TCP | LinkBridge | TLS 1.3 peer links |
| 8769 | UDP | LinkBridge | Signed discovery (broadcast + multicast `239.255.77.77`) |
| 8770 | UDP | Live hub | Walkie-talkie voice frames and Network Lab UDP bursts |
| ephemeral | UDP | LinkBridge | STUN, hole punching, then QUIC on the same socket |

---

## 5. Technology stack

| Layer | Technologies |
|---|---|
| Frontend | Vite, React, TypeScript, Tailwind CSS, Zustand (state), Dexie (IndexedDB), React Router, Leaflet + OpenStreetMap (map), WebRTC, Web Audio, WebCrypto |
| Node / gateway | Python 3.12, `asyncio` streams and datagram endpoints, FastAPI + Uvicorn, Pydantic, aiosqlite (SQLite WAL), httpx, websockets |
| LinkBridge extras | `cryptography` (Ed25519, X25519, ChaCha20-Poly1305, HKDF, self-signed certs), `ssl` (TLS 1.3), `aioquic` (QUIC, desktop only), `psutil`, `watchdog` |
| Cloud | Cloudflare Workers, Hono, Zod, D1 (SQLite + FTS5), Durable Objects (hibernating WebSockets, alarms), Cron Triggers, optional R2 |
| Auth | PBKDF2-SHA256 (100k iterations), HS256 JWT (15 min), rotating hashed refresh tokens |
| Android | Gradle, Chaquopy (embedded CPython 3.12), Java `MainActivity` + `NexoraService` foreground service, WebView, pure-Python shims for `pydantic`/`pydantic_settings`/`fastapi` (on Starlette) |
| Windows | PyInstaller one-file exe, Edge/Chrome `--app` window |
| Hosting | Vercel (website + installers), Cloudflare (API), Docker Compose (optional relay) |
| Tests | pytest + pytest-asyncio (real sockets, no mocks), Vitest, scripted HTTP suites (`scripts/*.py`) |

---

## 6. The local communication system (deep dive)

This is the heart of the project: how Nexora devices find each other, connect, exchange messages and files, and keep working when the internet is gone. Every mechanism below is real socket code in `gateway/app/`.

### 6.1 The layers at a glance

```mermaid
flowchart LR
    subgraph L1["1 · Discovery (UDP :8767)"]
        A1["Broadcast DISCOVER<br/>on start"]
        A2["Unicast ANNOUNCE reply"]
        A3["HEARTBEAT every 10 s"]
        A4["Expire after 45 s silence<br/>or GOODBYE"]
    end
    subgraph L2["2 · Connection (TCP :8766)"]
        B1["Smaller node id dials"]
        B2["HELLO / AUTH<br/>HMAC challenge-response"]
        B3["PING / PONG every 15 s<br/>RTT + topology gossip"]
        B4["Backoff 1 s → 30 s"]
    end
    subgraph L3["3 · Replication"]
        C1["Journal record<br/>(origin, seq)"]
        C2["Live push<br/>SYNC_RESPONSE"]
        C3["Catch-up<br/>SYNC_REQUEST since"]
        C4["Dedup + idempotent apply"]
    end
    subgraph L4["4 · Delivery"]
        D1["CHAT_DELIVER to devices"]
        D2["CHAT_ACK → receipt record"]
        D3["Store-and-forward<br/>7 days"]
    end
    L1 --> L2 --> L3 --> L4
```

### 6.2 Device identification

Every node has a **node id** (`gateway_id`) and a display name. Discovery packets and the TCP `HELLO` carry it, and it is used for three things:

1. **Ignoring your own broadcasts.** A UDP broadcast loops back to the sender; packets whose `gateway_id` equals our own are dropped.
2. **Choosing who dials.** For any pair of nodes, only the one with the *lexicographically smaller* id dials. This guarantees **exactly one TCP link per pair** instead of two racing connections.
3. **Global record identity.** Every replicated record is identified by `(origin_gateway, origin_seq)`, so a record is recognised wherever it travels.

On top of node ids, a node announces the **user ids whose home is that node** in its `HELLO` (`metadata.users`). In peer mode this is how a node knows which neighbour hosts which conversation member.

Devices *talking to a node* (a browser tab in the app, or a phone in gateway mode) are identified differently: they send `AUTH {token}` with a gateway **session token**, and the broker binds the TCP connection to that user. **The sender id is always taken from the authenticated connection, never from the frame.**

LinkBridge uses a stronger identity: an **Ed25519 key pair**, where `device_id = base32(SHA-256(public_key)[:20])`. See [§8](#8-linkbridge-computer-to-computer-p2p).

### 6.3 UDP discovery and broadcasting

Source: `gateway/app/udp/discovery.py`.

**Socket setup.** A `SOCK_DGRAM` socket with `SO_REUSEADDR` and `SO_BROADCAST`, bound to `0.0.0.0:8767` and driven by `loop.create_datagram_endpoint`. Broadcasts go to `255.255.255.255` (configurable with `NEXORA_UDP_BROADCAST_ADDR`), which every host on the local subnet receives.

**Packet format** (JSON, no secrets):

```json
{
  "protocol": "NEXORA_DISCOVERY",
  "version": 1,
  "type": "ANNOUNCE",
  "gateway_id": "…",
  "gateway_name": "Mahi-PC",
  "http_port": 8765,
  "tcp_port": 8766,
  "udp_port": 8767,
  "mesh": "3f9c0a1b2d4e5f60",
  "timestamp": 1764400000000
}
```

`mesh` is a **fingerprint**: the first 16 hex characters of `SHA-256("nexora-mesh:" + mesh_key)`. It lets two nodes see whether they belong to the same mesh **without ever sending the key**.

**Packet types.**

| Type | Sent | Receiver does |
|---|---|---|
| `DISCOVER` | broadcast on start (and by the *Test UDP* diagnostic) | records the sender, replies with a **unicast** `ANNOUNCE` |
| `ANNOUNCE` | broadcast on start; unicast in reply to `DISCOVER` | records/refreshes the sender |
| `HEARTBEAT` | broadcast every **10 s** | refreshes `last_seen` |
| `GOODBYE` | broadcast on clean shutdown | removes the peer immediately |

**Robustness rules.**
* Non-Nexora or wrong-version packets, bad JSON and unknown types are ignored and logged as `invalid`.
* Duplicates are detected by `(gateway_id, type, timestamp)` in a 512-entry LRU and counted.
* A sweep every ≤ 5 s expires peers silent for **45 s**.
* The last 200 events are exposed at `GET /diagnostics/events`, and every datagram is visible in the Network Lab X-ray.

```mermaid
sequenceDiagram
    autonumber
    participant A as Node A (starting)
    participant LAN as Subnet broadcast 255.255.255.255:8767
    participant B as Node B (already running)

    A->>LAN: DISCOVER {gateway_id A, tcp_port, mesh fp}
    A->>LAN: ANNOUNCE {gateway_id A, …}
    LAN-->>B: DISCOVER from A
    Note over B: record A in peers{}<br/>same mesh fp → TCP candidate
    B->>A: ANNOUNCE (unicast reply)
    Note over A: record B · same fp → TCP candidate
    loop every 10 s
        A->>LAN: HEARTBEAT
        B->>LAN: HEARTBEAT
    end
    Note over A,B: no packet for 45 s → peer expired<br/>(or GOODBYE → removed at once)
```

**Discovery state of one peer:**

```mermaid
stateDiagram-v2
    [*] --> Unknown
    Unknown --> Seen: DISCOVER / ANNOUNCE / HEARTBEAT
    Seen --> Seen: any packet (refresh last_seen)
    Seen --> Candidate: mesh fingerprint matches ours
    Candidate --> Linked: TCP link authenticated
    Linked --> Candidate: link dropped (reconnect with backoff)
    Seen --> Gone: 45 s silence or GOODBYE
    Candidate --> Gone: 45 s silence or GOODBYE
    Gone --> [*]
```

**Where broadcast does not reach.** Broadcast stays inside one subnet, and some campus or public Wi-Fi networks block client-to-client traffic ("AP isolation"). For routed networks, `NEXORA_MESH_PEERS=host:port,…` lists nodes to dial directly over TCP. A phone hotspot does not isolate clients, which is why the docs recommend it.

### 6.4 The TCP wire protocol (framing)

Source: `gateway/app/tcp/framing.py`, `gateway/app/models.py`, `shared/message.ts`.

TCP is a **byte stream**, not a message stream: one `send()` can arrive as several `recv()`s and vice versa. Nexora therefore wraps every message in a length-prefixed frame:

```
┌──────────────────────┬──────────────────────┬────────────────────────┬────────────────────┐
│ total_len  uint32 BE │ header_len uint16 BE │ JSON header (UTF-8)    │ binary payload     │
│ = 2 + header + body  │                      │ header_len bytes       │ payload_length B   │
└──────────────────────┴──────────────────────┴────────────────────────┴────────────────────┘
```

* **Header** (validated by Pydantic `FrameHeader`, `extra="forbid"`): `protocol_version, message_id, type, sender_id, recipient_id, conversation_id, timestamp, payload_length, metadata`.
* **Reassembly.** `read_frame` uses `readexactly(4)` then `readexactly(total_len)`, so partial reads are reassembled (tested by feeding one byte at a time).
* **Limits and errors.**
  * `total_len > 1 MB + 256 KB` → `FrameTooLarge`. The broker sends `CHAT_ERROR` and **closes** the connection, because the stream can no longer be trusted.
  * Valid length but bad JSON/header, or `payload_length` mismatch → `FrameDecodeError`. The broker sends `CHAT_ERROR` and **keeps** the connection, because the stream is still aligned.
* **Backpressure.** Every write is followed by `await writer.drain()`.

**Frame types.**

| Group | Types |
|---|---|
| Session | `HELLO`, `AUTH`, `PING`, `PONG` |
| Chat | `CHAT_SEND`, `CHAT_DELIVER`, `CHAT_ACK`, `CHAT_ERROR` |
| Files | `FILE_START`, `FILE_CHUNK`, `FILE_ACK`, `FILE_COMPLETE`, `FILE_CANCEL` |
| Presence | `DEVICE_JOIN`, `DEVICE_LEAVE` |
| Mesh replication | `SYNC_REQUEST`, `SYNC_RESPONSE` |
| Live channel | `LIVE` (calls signalling, games, waves, locations; never stored) |
| Network Lab | `SPEED_START`, `SPEED_DATA`, `SPEED_END`, `SPEED_DONE` |

New frame types are only sent to nodes that advertise the matching **capability** in `HELLO` (`caps: ["topo", "speed"]`), so older apps never receive frames they don't understand.

### 6.5 Connection management (node-to-node links)

Source: `gateway/app/mesh/manager.py`, `gateway/app/tcp/client.py`.

1. Discovery reports a peer with our mesh fingerprint → it becomes a **dial candidate** `(ip, tcp_port)`.
2. Every 3 s, the dial loop connects to candidates **only if our id is smaller** and the candidate isn't already linked or backing off.
3. The handshake authenticates both sides (below). Only then is a `Link` created.
4. **Keepalive:** `PING/PONG` every 15 s measures RTT and carries topology gossip for the Network map.
5. **Failure:** a failed dial or dropped link doubles the backoff, from 1 s up to 30 s. A successful link resets it.
6. **Static peers** from `NEXORA_MESH_PEERS` are dialled the same way, by address.

**Mutual HMAC challenge-response (the key never goes on the wire):**

```mermaid
sequenceDiagram
    autonumber
    participant D as Dialer (smaller id)
    participant S as Server node
    D->>S: TCP connect :8766
    D->>S: HELLO {role: gateway, gateway_id, name, nonce_c, users, live_udp, caps}
    Note over S: mac_s = HMAC(key, "srv" | nonce_c | server_id)
    S->>D: HELLO {role: gateway, gateway_id, name, nonce_s, mac_s, users, caps}
    Note over D: verify mac_s (constant-time compare)<br/>wrong key → abort, back off
    Note over D: mac_c = HMAC(key, "cli" | nonce_s | dialer_id)
    D->>S: AUTH {gateway_id, mac_c}
    Note over S: verify mac_c
    S->>D: AUTH {ok: true}
    D->>S: SYNC_REQUEST {since: last seq received from S}
    S->>D: SYNC_REQUEST {since: last seq received from D}
    S-->>D: SYNC_RESPONSE [missed records…]
    D-->>S: SYNC_RESPONSE [missed records…]
    loop every 15 s
        D->>S: PING {topo edges, node names}
        S->>D: PONG {topo edges, node names}
    end
```

Fresh random nonces on both sides mean a recorded handshake cannot be replayed, and each MAC is bound to the sender's id and role.

> **Peer mode key.** In the apps (`NEXORA_MODE=peer`) there is nothing to configure: if no `NEXORA_MESH_KEY` is set, a **built-in public key** is used so that *every* Nexora app on the network can link. In that mode the HMAC proves "this is a Nexora node speaking our protocol", **not** "this is a trusted node". Privacy in peer mode comes from *member-only delivery* (§6.7), not from the key. Signed per-device hellos are on the roadmap.

### 6.6 Peer-to-peer messaging pipeline

**From the user's keyboard to the other phone (both on the same Wi-Fi, no internet):**

```mermaid
sequenceDiagram
    autonumber
    actor Alice
    participant UIa as Alice's app UI
    participant Na as Alice's node
    participant Nb as Bob's node
    participant UIb as Bob's app UI
    actor Bob

    Alice->>UIa: type + Send
    Note over UIa: id = UUIDv4 (client-generated)<br/>NetworkManager → route LOCAL
    UIa->>Na: WebSocket /ws/local
    Na->>Na: adapter → real TCP CHAT_SEND to broker
    Note over Na: INSERT … ON CONFLICT(id) DO NOTHING<br/>append journal record (origin A, seq n)
    Na-->>UIa: CHAT_ACK → status PERSISTED (✓)
    Na->>Nb: SYNC_RESPONSE [message record] over mesh TCP link
    Note over Nb: unseen (A, n) → apply + journal
    Nb->>UIb: CHAT_DELIVER
    UIb-->>Nb: CHAT_ACK DELIVERED
    Note over Nb: new receipt record
    Nb->>Na: SYNC_RESPONSE [receipt record]
    Na-->>UIa: status DELIVERED (✓✓)
    Bob->>UIb: opens chat
    UIb-->>Nb: CHAT_ACK READ → receipt travels back the same way
```

**Delivery states only move forward** (writing to a socket never counts as "delivered"):

```mermaid
stateDiagram-v2
    direction LR
    [*] --> PENDING: composed (UUIDv4)
    PENDING --> SENDING: route chosen
    SENDING --> PERSISTED: stored by node or cloud
    SENDING --> FAILED: rejected
    PENDING --> PENDING: no route (outbox)
    PERSISTED --> DELIVERED: recipient device ACK
    DELIVERED --> READ: recipient opened
    READ --> [*]
```

### 6.7 Replication, store-and-forward and multi-hop

Every node keeps an append-only **journal** (`mesh_journal` in SQLite) of four record kinds: `user`, `conversation`, `message`, `receipt`. Each has the global identity `(origin_gateway, origin_seq)`.

* **Live push:** a new record is sent at once to links as `SYNC_RESPONSE`.
* **Catch-up (anti-entropy):** after any reconnect, each side asks `SYNC_REQUEST {since}` and receives everything after that sequence, in batches of 200.
* **Dedup:** a record already seen is ignored, and applying records is idempotent (`messages.id` primary key, upserts), so replays are harmless.
* **Store-and-forward to people:** when a device authenticates, its node pushes that person's undelivered messages from the last **7 days**, in order.

The two node modes differ in **who receives records**:

| | Gateway mode (shared hubs) | Peer mode (apps, default) |
|---|---|---|
| Key | `NEXORA_MESH_KEY` you set on every gateway | built-in public key, zero setup |
| Who gets message records | **every** gateway (flooding) | **only nodes hosting a member** of that conversation |
| Forwarding of others' records | yes, multi-hop A→B→C | **no**, nothing relayed through third parties |
| Presence | relayed across the mesh (loop-guarded with `via`) | not relayed |
| HTTP API | reachable on the LAN (with QR pairing) | bound to `127.0.0.1` only |

**Multi-hop flooding in gateway mode** (A and C cannot see each other):

```mermaid
flowchart LR
    A["Gateway A<br/>(Alice)"] == "record (A, 42)" ==> B["Gateway B"]
    B == "unseen → apply,<br/>journal, forward" ==> C["Gateway C<br/>(Carol)"]
    C -. "already seen (A, 42)<br/>→ ignored, no loop" .-> B
    C --> P["Carol's phone<br/>CHAT_DELIVER"]
```

**Store-and-forward after an outage:**

```mermaid
sequenceDiagram
    participant A as Node A
    participant B as Node B
    participant Bob as Bob's device
    Note over A,B: link is down (B rebooting / out of range)
    A->>A: Alice sends 3 messages → journal seq 10, 11, 12
    Note over A,B: B returns · UDP HEARTBEAT seen · A dials
    A->>B: HELLO / AUTH ✓
    B->>A: SYNC_REQUEST {since: 9}
    A->>B: SYNC_RESPONSE [10, 11, 12]
    Note over Bob: Bob's phone is still offline
    Bob->>B: connects + AUTH
    B->>Bob: CHAT_DELIVER ×3 (in order, ≤ 7 days old)
    Bob-->>B: CHAT_ACK DELIVERED → receipts flow back to A
```

### 6.8 Local file sharing over TCP

Source: `gateway/app/files/transfer.py`, `frontend/src/network/fileTransfer.ts`.

```mermaid
sequenceDiagram
    autonumber
    participant S as Sender app
    participant N as Node (broker)
    S->>S: SHA-256 of the whole file (pure TypeScript)
    S->>N: FILE_START {name, size, sha256, total_chunks}
    Note over N: transfer_id derived from the file hash<br/>name validated (no / \ .. hidden or device names)
    N-->>S: FILE_ACK {already have: [chunks…]}  (resume)
    loop each missing 256 KB chunk
        S->>N: FILE_CHUNK {index, sha256(chunk)} + bytes
        Note over N: verify chunk hash · write at offset in data/files/<id>/
        N-->>S: FILE_ACK {index}
    end
    S->>N: FILE_COMPLETE
    Note over N: hash whole file from disk (streamed, never in RAM)<br/>match → create FILE chat message
    N-->>S: FILE_ACK complete
```

* **Resume:** the transfer id comes from the file's hash, so re-sending the same file reports which chunks already arrived and only the rest are sent. Tested with a **50 MB** file over real TCP.
* **Security:** dangerous names are **rejected, not "cleaned"**, which avoids path-traversal surprises.
* **Why pure-JS SHA-256?** `crypto.subtle` is unavailable on plain `http://` LAN origins, so the browser hashes in TypeScript (verified against `node:crypto` in tests; ≈1–2 s per 50 MB on a laptop).

Two more ways to move files exist:
* **Direct WebRTC file sending** (`frontend/src/features/live/directFiles.tsx`): device to device over a data channel, any size, SHA-256 verified, nothing stored on any server. 🧪
* **LinkBridge transfers** between paired computers, with approval, folders and pause/resume. See [§8](#8-linkbridge-computer-to-computer-p2p).

### 6.9 Hybrid routing: choosing LAN, cloud or queue per message

Source: `frontend/src/network/NetworkManager.ts`.

```mermaid
flowchart TD
    M["New message<br/>(id = UUIDv4)"] --> MODE{"User mode?"}
    MODE -- "Online" --> CL
    MODE -- "Offline" --> LO
    MODE -- "Auto" --> Q1{"Node healthy, socket up<br/>and every recipient<br/>reachable locally?"}
    Q1 -- yes --> LOCAL["🟢 LOCAL · TCP"]
    Q1 -- no --> CL{"Cloud healthy?"}
    CL -- yes --> CLOUD["🔵 CLOUD"]
    CL -- no --> LO{"Node healthy?"}
    LO -- yes --> LOCAL2["🟢 LOCAL<br/>stored on node,<br/>synced to cloud later"]
    LO -- no --> QUEUE["🟠 QUEUE<br/>Dexie outbox"]
    QUEUE -. "flushed when any<br/>route returns" .-> M
    LOCAL -. "send failed →<br/>retry other route<br/>with SAME id" .-> CLOUD
```

* Health checks run every **15 s**, backing off from 1 s to 30 s after failures.
* **Hysteresis:** a route only flips after **2 consecutive** opposite results, so a flaky Wi-Fi doesn't make messages ping-pong.
* The last 50 routing decisions, with reasons, appear on the Diagnostics page; each message bubble shows a route badge.
* The **Auto / Online / Offline** switch is in the sidebar (PC) or ☰ menu (phone) and is saved per device.

### 6.10 The complete local pipeline in one picture

```mermaid
flowchart LR
    subgraph Phone A
        UA["UI"] --> WA["WS adapter"] --> BA["Broker"] --> JA[("SQLite<br/>messages + journal")]
        BA --> MA["Mesh"]
        DA["UDP discovery"] --> MA
    end
    subgraph Phone B
        MB["Mesh"] --> BB["Broker"] --> UB["UI"]
        BB --> JB[("SQLite")]
        DB2["UDP discovery"] --> MB
    end
    DA <-. "UDP :8767<br/>who is here?" .-> DB2
    MA <== "TCP :8766<br/>HMAC-auth link<br/>SYNC / PING / LIVE" ==> MB
    UA <-. "WebRTC media / data<br/>(calls, direct files)" .-> UB
    LA["Live hub"] <-. "UDP :8770<br/>voice frames" .-> LB["Live hub"]
```

---

## 7. Cloud communication and synchronization

### 7.1 Cloud chat

* REST routes under `/api/*` (Hono on Cloudflare Workers), Zod-validated, membership checked on every conversation route.
* Each conversation has a **`ConversationRoom` Durable Object**: WebSocket fan-out, typing, read receipts, and `?since=` replay of missed messages. The WebSocket upgrade requires a 60-second ticket and a membership check.
* Each user has a **`UserInbox` Durable Object** (SQLite-backed, hibernating WebSockets) for `notification.new` and `feed.new_posts`. Events carry only ids/counts; the client refetches through the authorised API.

### 7.2 Sync and exactly-once

```mermaid
sequenceDiagram
    participant App as App (signed in)
    participant Node as Local node
    participant W as Cloud Worker
    participant D1 as D1
    Note over Node: LAN messages in cloud-linked chats<br/>stored with sync_status = PENDING_SYNC
    App->>Node: hand over access token (cloud reachable again)
    Node->>W: verify token = same user
    Node->>W: POST /api/sync/push (batches ≤ 100)
    W->>D1: INSERT … ON CONFLICT(id) DO NOTHING
    W-->>Node: accepted ids
    Node->>Node: mark SYNCED
    Node->>W: GET /api/sync/pull?since=<cursor>
    W-->>Node: newer cloud messages (same ids)
    Note over Node,D1: same message via LAN and cloud → 1 row each side
```

* An expired token keeps the queue and reports `relogin_needed`; unsynced rows are never deleted.
* Verified by `scripts/sync-test.py` (16/16 locally and against production): "cloud has each id exactly once".

### 7.3 Media storage without R2

R2 (object storage) is not enabled on the Cloudflare account, so media lives in **D1**:
* Images: resized in the browser (1080 px + 320 px thumbnail, WebP/JPEG), magic-byte checked, stored in `media_blobs`, served through **1-hour HMAC-signed URLs** minted only after a visibility check.
* Chat files, voice notes and short videos (≤ 25 MB): split into **1 MB rows** in `blob_chunks` (migration 0010), streamed back with HTTP `Range`.
* D1's free tier is 500 MB per database, which limits total media. Switching to R2 is a binding plus `FILES_CLOUD_ENABLED="true"`.

---

## 8. LinkBridge: computer-to-computer P2P

LinkBridge is a separate, switch-off-able section (menu → **LinkBridge**) for securely linking **your own computers**, over the LAN or across the internet. It has its own ports (8768/8769), database (`data/linkbridge/linkbridge.db`), API (`/api/linkbridge/*`, loopback-only + per-start token) and protocol `lb/1`. Its data never touches D1 or R2.

### 8.1 Identity, pairing and trust

* **Ed25519 device key** + self-signed certificate; `device_id` is derived from the key, so an id can't be claimed without the key.
* **Signed UDP discovery** on 8769 (broadcast + multicast `239.255.77.77`): every packet is Ed25519-signed and checked for key match, ±30 s clock skew and increasing `seq`.
* **Pairing:** both screens show the same **6-digit SAS** code (`SHA-256("NEXORA-SAS|" + sorted fingerprints)`), the user approves on the receiver; or a one-time QR/code token (10 min). Trust, revoke and block are supported.

### 8.2 Link establishment ladder

```mermaid
flowchart TD
    S["Connect to a paired device"] --> LAN{"Seen on LAN<br/>(signed UDP :8769)?"}
    LAN -- yes --> TLS["✅ LAN · TLS 1.3 on TCP :8768<br/>cert pinning + Ed25519 mutual auth"]
    LAN -- no --> SIG["Signaling via LbSignalRoom DO<br/>(device-key challenge + mutual signed trust)"]
    SIG --> STUN["STUN (RFC 5389) on a fresh UDP socket<br/>NAT classification with 2 servers"]
    STUN --> CANDS["Exchange host + srflx candidates"]
    CANDS --> PUNCH["Signed UDP hole punching<br/>probe every 200 ms, up to 8 s"]
    CANDS --> DTCP["Direct TCP attempt (in parallel)"]
    PUNCH -- "first valid ACK" --> QUIC["✅ QUIC (aioquic, ALPN nexora/1)<br/>on the punched socket"]
    DTCP -- ok --> ITCP["✅ Internet TCP + TLS"]
    PUNCH -- fails --> RELAY
    DTCP -- fails --> RELAY["✅ Relay: Cloudflare DO or self-hosted<br/>X25519 + Ed25519 → HKDF → ChaCha20-Poly1305 E2E"]
    QUIC -. "device reappears on LAN<br/>(2 sightings)" .-> TLS
```

Preference: **LAN TLS > QUIC > internet TCP > relay**. The relay only ever sees ciphertext; counters reject replays.

### 8.3 What you can do over a link

| Feature | Detail | Status |
|---|---|---|
| Messaging | 1:1 and groups, per-recipient queued/sent/delivered/failed, persistent outbound queue, FTS5 search | ✅ same-host |
| File & folder transfer | offer → approve, folders via manifest, 3 concurrent per peer, per-chunk + whole-file SHA-256, pause/resume/cancel/retry, **resume after restart** (200 MB test), rate limit, speed + ETA | ✅ same-host |
| Folder sync | watchdog + 5-min rescan, version vectors per file, two-way or send-only, **keep-both conflicts** (`name (conflict from <device> <date>).ext`), 5-version history | ✅ same-host |
| Network page | interfaces, default gateway, NAT type, TCP connect time, UDP RTT, 50-probe loss, 10 s throughput, path diagram, relay usage | ✅ |
| Android | enabled (Chaquopy `cryptography` + `psutil`); folder sync polls; **no QUIC** (aioquic unavailable) | 🧪 |

Full detail: [`docs/linkbridge/`](docs/linkbridge/) (NETWORKING, PROTOCOL, SECURITY, USER_GUIDE).

---

## 9. Live channel: calls, games, walkie-talkie

The **live channel** carries instant, **never-stored** events: call signalling, game moves, waves and shared locations.

```mermaid
flowchart LR
    subgraph LANpath["On the same network"]
        U1["App A"] -- "WS" --> L1["Node A live hub"]
        L1 == "mesh TCP · FrameType.LIVE" ==> L2["Node B live hub"]
        L2 -- "WS" --> U2["App B"]
        L1 <-. "UDP :8770<br/>NXV1 voice frames" .-> L2
    end
    subgraph Cloudpath["Over the internet"]
        U3["App A"] -- "POST /api/live/send" --> W["Worker"]
        W --> IB["UserInbox DO"] -- "WS" --> U4["App B"]
    end
```

| Feature | How it works | Status |
|---|---|---|
| **Voice / video calls** | WebRTC. On the LAN, signalling stays inside the network and media flows device to device with no internet (no ICE servers when offline). Online, STUN (`stun.cloudflare.com`, `stun.l.google.com`); the UI shows direct vs relayed. Incoming-call UI; on Android a full-screen notification over the lock screen. | 🧪 |
| **Walkie-talkie** | Push-to-talk over **UDP**: 8 kHz mono G.711 µ-law, 64 ms frames, each with a sequence number; ~80 ms jitter buffer; receiver counts lost/reordered frames. Datagrams are accepted only from hosts with an authenticated mesh link. | 🧪 |
| **Games** | Tic-Tac-Toe and Connect Four, moves over LAN TCP (`LIVE`) or the cloud relay | 🧪 |
| **Waves** 👋 | one-tap hello to someone nearby | 🧪 |

---

## 10. Network Lab

Menu → **Network Lab** makes the real networking visible. Full features need the app; the website shows only the cloud lane. Details: [`docs/NETWORK_LAB.md`](docs/NETWORK_LAB.md).

| Tab | What it shows | How |
|---|---|---|
| **Network map** | This device in the centre, linked devices around it with **measured RTT** (green < 5 ms, amber < 40 ms, red above), 2-hop nodes, animated message hops | Mesh `PING/PONG` carries known edges (`metadata.topo`, 60 s TTL) so A learns B–C from B. Hops log only `{from, to, kind}`, never content |
| **X-ray** | Every TCP frame and UDP datagram: direction, addresses, type, wire size, decoded header, hex of the frame head | Secrets (`token, session, mac, nonce, password, sdp, candidate, content, key`) replaced by `‹hidden›`; payloads never recorded; loopback-only |
| **Speed duel** | Direct TCP vs direct UDP vs cloud, sequentially or all at once | TCP: 256 KB `SPEED_DATA` frames (≤ 64 MB). UDP: 1200-byte `NXS1` datagrams (≤ 20 000), loss and reordering counted. Cloud: upload + download via Worker `/api/speed/*` (≤ 10 MB) |

A same-host run recorded a 0.7 ms link on the map, 16 MB over TCP with 0 % loss, 8000/8000 UDP packets and 2 MB cloud up/down. This is a loopback figure, **not** a Wi-Fi measurement.

---

## 11. Social platform

All social features are cloud-based (Worker + D1 + Durable Objects). About 95 routes are documented in [`docs/SOCIAL_API.md`](docs/SOCIAL_API.md).

| Feature | Highlights | Status |
|---|---|---|
| Profiles & privacy | avatar, cover, bio, interests, tabs; private profiles show the header only | ✅ |
| Social graph | follow + requests, friends, **block** (removes follows/friendships both ways, closes DMs, suppresses notifications) | ✅ |
| Posts | text, ≤ 10 images, links, **6 audiences**, edit/delete, reactions (6 kinds), 1-level comments, share, save, hide, report | ✅ |
| Feed | *For you / Following / Latest*, explainable ranking, stable cursors | ✅ |
| Discovery | hashtags, mentions, FTS5 search (people by name only, never bio), Discover with real 48 h counts | ✅ |
| Notifications | live via UserInbox DO, grouped, mute, preferences | ✅ |
| Communities | public/private, open/request/invite, owner > admin > moderator > member, invites (max uses + expiry), suspensions, bans, mod queue, typed channels, files, announcements | ✅ (chat in "mods post" channels not yet role-enforced) |
| Stories | 24 h, owner-only viewer list, DM replies, cron cleanup; video stories | ✅ / 🟡 video |
| Short videos | feed, view counts, upload ≤ 25 MB via D1 chunks | 🟡 no transcoding |
| Events | UTC + IANA time zones (DST-safe), RSVP, capacity → waitlist → auto-promotion, `.ics` export | ✅ |
| Marketplace | FTS + filters, "Message seller" DM card, safety banner, **no payments** | ✅ |
| Polls | single/multi, anonymous (voter ids never returned), closing | ✅ |
| Saved + collections | private collections | ✅ (simple picker UI) |

**Feed ranking (no ML, fully explainable):**

```
score = 0.45·recency + 0.25·relationship + 0.15·engagement + 0.10·community + 0.05·interest
recency = exp(−age_hours / 24)
```

Candidates are visible posts from the last 7 days (up to 300), scored in the Worker; the dominant factor is shown as *Why am I seeing this?*.

**One visibility predicate.** `cloud/src/social/visibility.ts` builds the SQL that decides who may see posts, stories, videos, events, listings and communities, and every query embeds it (never filtered after the query). During development, an inner SQL alias shadowed a caller's alias and **leaked private communities into search**; it was fixed (all inner aliases are now `vis_*`) and a unit test guards it.

---

## 12. Feature catalogue and how users interact with it

| Screen (route) | What the user does | Works on |
|---|---|---|
| **Sign in** | Sign up / log in online, or just type a name when offline (app) | all |
| **Home feed** (`/`) | Scroll *For you / Following / Latest*, react, comment, share, save; compose posts with audience selector | all (cloud) |
| **Messages** (`/messages`, `/c/:id`) | Chats and groups; route badge (LOCAL · TCP / CLOUD / queued); emoji picker, sticker pack, voice notes, attachments, 🔒 E2E DMs; header buttons for call, video and direct file send | all; LAN routes need the app |
| **People Near Me** (`/nearby`) | **LAN radar**: people on the same Wi-Fi pop in, closer = faster RTT; tap → Chat, Call, Video, Games, Wave. **Cloud "around me"**: opt-in, ~1 km rounding, hidden after 30 min, distance bands | radar: app · cloud: all |
| **Friends map** (`/map`) | Friends who share their area (cloud); nearby people sharing live GPS (LAN) on OpenStreetMap | all / app |
| **Discover, Search, Hashtags** | Trending tags, people and posts | all |
| **Notifications** | Grouped, live | all |
| **Communities** | Join, post, moderate, invite, channels | all |
| **Events, Marketplace, Videos, Saved** | Browse, create, RSVP, message sellers | all |
| **Live center** | Incoming calls, game invites, walkie-talkie (hold to talk) | app |
| **LinkBridge** (`/linkbridge/*`) | Overview, Devices (pair with SAS/QR, connect by IP), Messages, File Transfer (drag-drop), Folder Sync, Network, Activity, Settings | Windows app (Android 🧪) |
| **Network Lab** (`/netlab`) | Map, X-ray, Speed duel | app (cloud lane on web) |
| **Diagnostics** (`/diagnostics`) | One-click tests: cloud, DO ping, TCP, 1 MB file round-trip with SHA check, UDP probe, sync, mesh | all |
| **Settings** | Appearance (Light / Dark / System), connection mode, permissions card (mic, camera, location, notifications), social privacy | all |
| **Download** (`/download`) | Get the Windows / Android / Termux builds | web |

---

## 13. Security model

| Area | Measure |
|---|---|
| Passwords | PBKDF2-SHA256, 100 000 iterations (Workers' maximum) |
| Sessions | 15-min HS256 JWT + opaque refresh tokens, rotated on use, stored hashed; 60 s rotation grace to fix a sign-out race; refresh token in IndexedDB, never `localStorage` |
| Authorisation | Membership checked on every conversation route and before WS upgrade; sender id always from the session (REST, WS, TCP, sync) |
| Input validation | Zod (Worker), Pydantic with `extra="forbid"` (node frames) |
| Abuse | CORS allowlist; auth rate limits (D1 fixed window, 429 observed); per-user social limits |
| Gateway pairing | `token_urlsafe(32)` + 8-char code, single-use, 5 min, stored hashed, never logged; session tokens redacted from Uvicorn logs (a real leak was found and fixed) |
| Mesh | HMAC challenge-response with nonces; key never on the wire (see the peer-mode caveat in §6.5) |
| E2E DMs | ECDH P-256 → AES-256-GCM, non-extractable private key in IndexedDB, fresh 96-bit IV per message |
| LinkBridge | Ed25519 identities, TLS 1.3 with pinning, replay caches, signed discovery/probes, E2E relay, loopback-only API with Host/Origin allowlists and a per-start token |
| Network Lab | X-ray redacts secrets, never stores payloads, loopback-only |

**What is *not* protected yet:** LAN/mesh messages and group chats are **not** end-to-end encrypted (nodes store plaintext); E2E DMs have no safety-number verification; nothing has had an external security audit.

---

## 14. Installation

### 14.1 Platforms

| Platform | File | Requirements | What you get |
|---|---|---|---|
| **Web** | https://nexora-net.vercel.app | any modern browser | Cloud features; LAN features show *Get the app* |
| **Windows** | `NEXORA.exe` (≈ 27 MB) | Windows 10/11 | Full app with embedded node + LinkBridge |
| **Android** | `NEXORA.apk` (≈ 42 MB) | Android 7.0+ (API 24), 64-bit (arm64 / x86_64) | Full app with embedded node; LinkBridge 🧪 |
| **Android (Termux gateway)** | `nexora-gateway.zip` (≈ 0.4 MB) | Termux from F-Droid | A phone acting as a shared hub on its own hotspot |
| iPhone | n/a | needs a Mac + Apple developer account | not available |

### 14.2 Windows

1. Download `NEXORA.exe` from the [download page](https://nexora-net.vercel.app/download) and put it in its own folder (e.g. `C:\NEXORA\`).
2. Double-click it. The app window opens; it creates `.env` and `data\` next to the exe on first run.
3. When Windows Firewall asks, allow **Private networks**. Without this, nearby devices can't reach you.
4. Sign in when online, or just type a name when offline. Other Nexora devices on the same Wi-Fi appear automatically.

### 14.3 Android

1. Download `NEXORA.apk` on the phone.
2. Open it. Android asks you to allow **Install unknown apps** for the app you downloaded it with (e.g. Chrome).
3. Grant microphone, camera, location and notification permissions when asked; they are needed for calls, walkie-talkie, the map and alerts.
4. A foreground service keeps the node running so nearby messages and calls arrive when the app is in the background.

> ⚠️ **Status:** the APK compiles and its Python bundle passes the test suite on a PC, but it has **not yet been verified on a real phone**.

### 14.4 Why devices show security warnings, and what we will do about it

You may see warnings such as *"Windows protected your PC"*, *"For your security, your phone is not allowed to install unknown apps from this source"*, or *"Blocked by Play Protect"*. **These warnings are legitimate safety features and should not be dismissed casually.** Here is why they appear for Nexora today:

| Cause | Where | Why it triggers |
|---|---|---|
| **Unsigned executable** | Windows | `NEXORA.exe` is not signed with a code-signing certificate, so Microsoft Defender SmartScreen cannot verify the publisher and has no reputation for the file. |
| **Debug-signed APK** | Android | `android/build-apk.sh` copies the Gradle **debug** build (`app-debug.apk`), and `build.gradle` signs even the release variant with the **debug keystore**. Debug keys are not tied to a verified developer, and each machine's debug key differs, so updates built on another computer can fail to install over an existing copy ("App not installed" / signature conflict). |
| **Unknown sources** | Android | Since Android 8, side-loading requires granting *Install unknown apps* per source app. This is required for any APK not installed from an app store. |
| **Play Protect** | Android | Play Protect scans side-loaded apps. An app from an unknown developer that requests sensitive permissions (microphone, camera, precise location, full-screen intents, a foreground service) may be flagged or blocked for review. |
| **Distribution outside stores** | both | Files downloaded from a website have no store review, no publisher verification and no automatic updates. |

**What users should do today.** Only install Nexora if you downloaded it from the official site above and trust this project. Do not disable Play Protect or other security features globally. If your device or organisation's policy blocks the install, respect that and use the [website](https://nexora-net.vercel.app) instead.

**How we plan to fix this properly:**

1. **Release-sign the APK** with a dedicated, offline-backed release keystore (never committed), produce signed **AAB/APK** builds, and enable minification and shrinking for release builds.
2. **Publish through trusted channels:** Google Play (with Play App Signing), and possibly F-Droid with reproducible builds, so users get store verification and automatic updates.
3. **Sign the Windows build** with an OV/EV code-signing certificate (or Microsoft's trusted signing service), and offer an MSIX/installer package, possibly via the Microsoft Store or `winget`.
4. **Publish checksums and versioned releases** on GitHub Releases: SHA-256 for every artefact, changelogs and semantic version numbers, built by CI rather than on a developer laptop.
5. **Trim permissions** so each is requested only when its feature is first used, and document why each is needed.

### 14.5 Where the installers live

Installers are **not committed** to git (`.gitignore` excludes `release/windows/*.exe`, `release/android/*.apk` and `frontend/public/downloads/`). They are copied into the website build and served from `https://nexora-net.vercel.app/downloads/…`, linked from the [download page](https://nexora-net.vercel.app/download). The repository has no tags in its history, so the GitHub Releases page may be empty for now. Moving installers to versioned GitHub Releases is part of the plan above. *(Needs verification: whether any GitHub Release has been created manually.)*

### 14.6 Gateway mode (one shared hub)

For a classroom or event where only one machine runs Nexora:
* **Windows:** set `NEXORA_MODE=gateway` and `NEXORA_REQUIRE_PAIRING=true` in the `.env` next to the exe and restart. The console shows `http://192.168.x.x:8765`, a pairing QR and an 8-character code. Phones on the same Wi-Fi scan the QR.
* **Android via Termux:** install Termux from F-Droid, copy the `release/android/` kit, run `bash install.sh` once (needs internet), then `~/nexora/run.sh`, turn on the hotspot and let others join. 🧪 not yet run on a real device.
* To link several gateways into an offline mesh, set the same `NEXORA_MESH_KEY` on each.

---

## 15. Developer setup

Prerequisites: Node.js + npm, Python 3.12+, a Cloudflare account for deployment (local dev uses `wrangler dev`). Commands below are PowerShell from the repo root.

```powershell
# 1) Cloud API (local)
cd cloud
npm install
npx wrangler d1 migrations apply nexora --local
"JWT_SECRET=$([guid]::NewGuid())$([guid]::NewGuid())" | Out-File -Encoding ascii .dev.vars
npx wrangler dev --port 8787

# 2) Frontend (new terminal)
cd frontend
npm install
"VITE_API_BASE_URL=http://127.0.0.1:8787`nVITE_GATEWAY_URL=http://localhost:8765" | Out-File -Encoding ascii .env.local
npm run build

# 3) Node / gateway (new terminal)
cd gateway
python -m venv .venv
.venv\Scripts\pip install fastapi "uvicorn[standard]" aiosqlite pydantic pydantic-settings httpx qrcode pytest pytest-asyncio websockets
Copy-Item .env.example .env     # NEXORA_CLOUD_API_URL=http://127.0.0.1:8787 ; LOG_LEVEL=DEBUG shows every frame
.venv\Scripts\python -m app.main

# 4) Allow LAN devices (admin PowerShell, once)
New-NetFirewallRule -DisplayName "NEXORA TCP" -Direction Inbound -Protocol TCP -LocalPort 8765,8766,8768 -Action Allow -Profile Private
New-NetFirewallRule -DisplayName "NEXORA UDP" -Direction Inbound -Protocol UDP -LocalPort 8767,8769,8770 -Action Allow -Profile Private
```

LinkBridge additionally needs `cryptography psutil watchdog aioquic` in the gateway venv.

**Key environment variables** (`gateway/.env`, prefix `NEXORA_`):

| Variable | Default | Meaning |
|---|---|---|
| `MODE` | `gateway` (the apps' `.env` uses `peer`) | `peer` = app on every device; `gateway` = shared hub |
| `HTTP_PORT` / `TCP_PORT` / `UDP_PORT` | 8765 / 8766 / 8767 | node ports |
| `LIVE_UDP_PORT` | 8770 | walkie-talkie and UDP speed test |
| `UDP_BROADCAST_ADDR` | `255.255.255.255` | discovery broadcast target |
| `MESH_KEY` | empty (built-in key in peer mode) | shared mesh secret for gateway mode |
| `MESH_PEERS` | empty | `host:port,…` to dial across subnets |
| `REQUIRE_PAIRING` | `true` | QR pairing for LAN browsers (ignored in peer mode) |
| `LINKBRIDGE_ENABLED` | `true` | `false` closes LinkBridge ports and 404s its API |
| `CLOUD_API_URL` | empty | Worker URL used for sync |

**Builds.**
* Website: `vercel deploy --prod --build-env VITE_API_BASE_URL=https://nexora-cloud.nexora-cloud.workers.dev`
* Cloud: `cd cloud; npx wrangler d1 migrations apply nexora --remote; npx wrangler deploy`
* Android APK: `bash android/build-apk.sh` (Gradle 8.7, JDK 17, Android SDK)
* Windows exe: build the frontend into `gateway/build/frontend_dist`, then PyInstaller (see [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md))
* Self-hosted relay: `docker compose up -d relay`

---

## 16. Testing

All networking tests use **real sockets** (no mocks).

```powershell
cd gateway;  .venv\Scripts\python -m pytest -q        # node: framing, broker, UDP, files, mesh, netlab, LinkBridge
cd frontend; npx vitest run                           # NetworkManager, dedup, SHA-256, time zones
cd cloud;    npx vitest run                           # social unit tests
python scripts/cloud-smoke.py  http://127.0.0.1:8787
python scripts/sync-test.py    http://127.0.0.1:8787 http://127.0.0.1:8765
python scripts/social-test.py  http://127.0.0.1:8787
python scripts/mesh-demo.py                           # two live nodes, store-and-forward check
```

**Most recent recorded results** (from `PROGRESS.md`, not re-run for this README):

| Suite | Result | Notes |
|---|---|---|
| Gateway pytest | **111 passed** | after Network Lab (2026-11-29); includes 48 LinkBridge tests, 50 MB and 200 MB transfers; same suite passes on the Android shims |
| Frontend Vitest | **28 passed** + production build | |
| Cloud unit | **38 passed** | |
| Relay | **3 passed** | |
| `cloud-smoke.py` | **33/33** local and production | |
| `sync-test.py` | **16/16** local and production | |
| `social-test.py` | **181/181** local; M1–M3 138 + M4–5 43 production | |
| `mesh-demo.py` | **9/9** | 9 ms A→B on one PC; offline device got 3 queued messages in order |

Notable bugs found by testing and fixed: a session-token leak in Uvicorn WebSocket logs; a private-community leak through SQL alias shadowing; CORS missing `PUT` (likes, RSVPs and votes silently blocked in browsers); a token-refresh race that signed people out; sign-up rate limit exhausted by our own test runs; LinkBridge on Android failing with `EACCES` on `/proc/net/dev`.

---

## 17. Development timeline (Nov 19 – Nov 30, 2026)

> **Sources and gaps.** The git history contains **16 commits, all on Nov 28–29, 2026**: the first commit (`09d38da`) imported an already substantial codebase. Work before Nov 28 is reconstructed from dated entries in `PROGRESS.md` (test runs on Nov 25 and Nov 26). **No repository record exists for Nov 19–24**; anything the team did in those days (planning, design, early prototypes) needs to be added from the team's own notes.

### Phase 0 · Nov 19–24: planning and early work *(not recorded in the repository; needs verification)*

### Phase 1 · up to Nov 25: the hybrid messenger core *(from `PROGRESS.md`)*
* Built the React app, the Cloudflare Worker (auth, conversations, messages, sync, attachments), `ConversationRoom` DO and D1 schema.
* Built the Python gateway: framed TCP broker, UDP discovery, local file transfer with SHA-256 and resume, SQLite persistence, the WebSocket→TCP adapter, pairing and diagnostics.
* Built `NetworkManager` routing with hysteresis and the Dexie outbox; exactly-once sync.
* **Tested (Nov 25):** gateway 46, frontend 21, cloud-smoke 33/33 local and production, sync-test 16/16.
* **Learned:** browsers can't reach a LAN gateway from an HTTPS page (mixed content / private network access), so LAN mode must be served from the gateway's own origin; two gateways on one Windows host see each other's broadcasts only one way.

### Phase 2 · Nov 26: social platform M1–M3 *(from `PROGRESS.md`)*
* Profiles, follow/friends/block, posts with 6 audiences, explainable feed ranking, reactions, comments, hashtags, FTS5 search, Discover, live notifications (UserInbox DO), reports, and communities with roles, moderation and invites.
* Decided to store media in D1 instead of R2 (no card on the account).
* **Found and fixed** the private-community search leak (SQL alias shadowing).
* **Tested:** social-test 138/138 local and production.

### Phase 3 · Nov 28: first commits, mesh, apps and LinkBridge
| Commit | What changed |
|---|---|
| `09d38da` | Initial import: hybrid LAN + cloud messenger, **offline mesh**, **peer mode** (member-only delivery, auto-linking, loopback UI), social platform M1–M6 (stories, videos, events, marketplace, polls), Windows launcher, Android app via Chaquopy with pure-Python shims; 53 gateway tests |
| `23ff1db` | **Auto / Online / Offline** connection-mode switch |
| `7989282` | **LinkBridge Session E:** Ed25519 identity, TLS 1.3 + pinning, signed UDP discovery, SAS pairing, P2P messaging, transfer manager, folder sync; 37 new tests |
| `34f745e` | **LinkBridge Session F:** signaling DO, STUN/NAT, signed hole punching, QUIC, direct TCP, Worker relay DO + self-hosted relay with E2E, Network and Settings pages, docs |
| `edba07a` | Rebuilt the APK; README update |
| `93867dc` | UI redesign: gradient design system, glass cards, motion, 3D tilt |
| `23b59f7` | **One web build everywhere** (website, exe, APK, Termux kit); retired the old gateway exe |

* **Learned:** pydantic v2 depends on a Rust core with no Android build, so the team wrote **pure-Python shims** for `pydantic`, `pydantic_settings` and `fastapi` (on Starlette); all 53 tests passed against them.

### Phase 4 · Nov 29: real-time features, Android hardening, Network Lab, brand
| Commit | What changed |
|---|---|
| `a959bd9` | Fixed CORS `PUT` (blocked likes/RSVPs/votes), token-refresh race (migration 0007), startup hang; **Download page**; exe single-instance, port fallback, Start-menu shortcut |
| `23ce885` | Fixed pop-ups trapped by glass/3D CSS (containing-block bug); **People Near Me** (LAN radar + cloud nearby, migration 0008); Roadmap v2 |
| `cf03ac5` | Termux kit rebuilt |
| `dbdf68d` | **Live channel**, WebRTC calls, LAN games, **UDP walkie-talkie**, **E2E DMs** (migration 0009), emoji/stickers, friends map, LinkBridge on Android |
| `7f8b53c` | Download page shows the APK size |
| `18e4b46` | **D1 chunked media** (migration 0010): chat files, videos, voice notes; direct WebRTC file sending |
| `0afae01` | Android: LinkBridge `/proc/net/dev` fallback, **foreground service** (multicast + wake lock), notifications, full-screen call intent, permission flow |
| `61aa3ba` | **Network Lab** (map, X-ray, speed duel), `SPEED_*` frames + capabilities; fixed `/api/live/send` 500, Android shim `APIRouter`, hotspot-host interfaces via Java; new domain in CORS; gateway tests → 111 |
| `1c03f22` | **New Nexora brand + dark theme** (Light / Dark / System, no flash on load) |
| `84621c0` | fix(chat): decrypted E2E message text; release-signed and rebuilt apps |
| `13b156c` | Rebuilt apps against the cloud API — this dropped the LAN gateway config (`DEV_GATEWAY` empty) and broke **People Near Me** discovery |
| `8a2b98c` | Chat messages sent in plaintext; auth notice and legacy placeholders updated |
| `518ab79` | **Fixed People Near Me**: restored the LAN gateway default (`http://localhost:8765`) so discovery, walkie-talkie and per-person actions (Chat/Call/Video/Wave) render again; rebuilt website assets, Windows exe, APK and Termux kit with fresh download links |

### Nov 30: documentation
* This README: a full project report consolidating architecture, protocols, status and roadmap.

---

## 18. Known limitations

* **Hardware verification pending:** no recorded run on a real Android phone, nor phone ↔ PC discovery on real Wi-Fi; LinkBridge not run across two separate networks; most mesh tests are same-host.
* **Peer-mode trust:** the built-in mesh key means any Nexora app can link; users listed in `HELLO` are not cryptographically verified yet.
* **Encryption:** LAN, mesh and group messages are not end-to-end encrypted; E2E DMs lack key verification.
* **Networks:** UDP broadcast doesn't cross subnets; client-isolated Wi-Fi blocks device-to-device traffic (use `MESH_PEERS` or a hotspot). Symmetric NAT/CGNAT or blocked UDP fall back to the relay; no TCP hole punching.
* **Android:** no 32-bit ARM build; QUIC unavailable; background behaviour depends on the vendor's battery policy; debug-signed APK.
* **Windows:** unsigned exe; two nodes on one Windows PC see each other's broadcasts one way only.
* **Cloud:** D1 free tier (500 MB) limits media; no video transcoding; Worker relay caps (64 KB/message, 25 MB/session, 200 MB/device/day).
* **Product gaps:** no close-friends/custom-list management UI, comment counts refetch instead of live updates, "mods post" channels not role-enforced.

---

## 19. Future roadmap

Our long-term goal is to turn Nexora from a messenger with social features into **a next-generation social communication platform** where the internet, the local network and offline operation are equal citizens. Each phase ships to the website, the Windows app and the Android app together.

```mermaid
flowchart LR
    subgraph Now["Built (prototype)"]
        n1["Hybrid LAN + cloud chat"]
        n2["Offline mesh + store-and-forward"]
        n3["Social platform"]
        n4["Calls · walkie · games"]
        n5["LinkBridge P2P"]
        n6["Network Lab"]
    end
    subgraph Next["Next · foundations"]
        x1["Signed releases + store distribution"]
        x2["Real-device test campaign"]
        x3["Offline-first messaging everywhere"]
        x4["Presence + smart notifications"]
        x5["Nearby Share"]
    end
    subgraph Then["Then · shared experiences"]
        t1["Bluetooth transport"]
        t2["Voice rooms + group calls"]
        t3["Music Lab"]
        t4["Watch Together"]
    end
    subgraph Later["Later · ecosystem"]
        l1["Stories + short video 2.0"]
        l2["Communities 2.0 + events"]
        l3["Cross-device continuity"]
        l4["Group E2E + verified identities"]
    end
    Now --> Next --> Then --> Later
```

### 19.1 Bluetooth-based communication 📋
**Goal:** nearby devices discover and talk to each other when there is no Wi-Fi at all, not even a hotspot.
* **Discovery** with Bluetooth Low Energy advertising: a small Nexora service UUID plus a rotating short id, so devices appear on the People Near Me radar without being permanently trackable.
* **Transport** over BLE GATT for small messages and receipts, and Bluetooth Classic RFCOMM or **Wi-Fi Direct** for files and voice, chosen by payload size.
* Plug in as a new link type under the existing mesh manager, reusing the frame format, journal, dedup and store-and-forward unchanged.
* **Challenges:** BLE's tiny MTU and low throughput, Android's runtime permissions (`BLUETOOTH_SCAN/CONNECT/ADVERTISE`), battery cost of scanning, and iOS background limits.

### 19.2 Music Lab 📋
**Goal:** many phones in a room play the same song in perfect sync, like one big speaker system.
* **Rooms:** a host creates a room; participants join from the radar or a code; the host manages participants (mute, kick, hand over host).
* **Clock sync:** NTP-style round trips over the mesh link estimate each device's clock offset; the host broadcasts `play at T_host + Δ` with the track position, and each device schedules playback in Web Audio against its corrected clock.
* **Drift correction:** periodic position reports with small playback-rate nudges instead of audible jumps.
* **Shared controls and queue:** play, pause, seek, skip, voting on the next track.
* **Content:** pre-shared or locally transferred files first (via TCP file transfer), so no licensed streaming is needed.

### 19.3 Watch Together 📋
**Goal:** watch the same video together, in the same room or across the world.
* Reuses Music Lab's clock and room engine for synchronized play/pause/seek.
* Nearby: the host's file streams to others over the LAN; remote: each side loads the same source, and only control events travel.
* Live reactions, chat overlay and a voice channel during playback.

### 19.4 Nearby Share 📋
**Goal:** make sending files, photos, videos and documents to someone nearby as easy as possible.
* Drag a file onto a person on the radar, or use the share sheet from the phone gallery.
* Automatic transport choice: TCP file transfer on the same Wi-Fi, WebRTC data channel across networks, Bluetooth/Wi-Fi Direct when there's no network.
* Multi-recipient send, previews, accept/decline, resume (all transport pieces already exist).

### 19.5 Voice Rooms and group communication 📋
**Goal:** real-time group voice conversations and social audio spaces.
* Small rooms (≤ 4–6) as a WebRTC mesh; larger rooms via a selective forwarding unit (SFU) online, or a host-relayed mix on the LAN.
* Speaker/listener roles, raise hand, moderators, scheduled rooms attached to communities and events.
* Group walkie-talkie channels on the LAN using the existing UDP voice path.

### 19.6 Offline-first messaging 📋 (partly built)
**Goal:** messages are always accepted instantly and delivered automatically when *any* path appears.
* Today: an outbox in the browser, a store-and-forward journal on the node and exactly-once cloud sync already exist.
* Next: one unified queue across all transports (LAN, cloud, Bluetooth), per-message delivery-path history, offline posts and comments, conflict-free edits/deletes, and bundles carried by intermediate devices that later meet the recipient ("delay-tolerant" delivery, with E2E so carriers can't read them).

### 19.7 Social Feed 2.0 📋 (base built)
* Video posts, richer media, comment threads with live counts (a planned `PostRoom` DO), personalised ranking that stays explainable, and a **local feed** of posts from people physically nearby that works offline.

### 19.8 Stories and short videos 📋 (base built)
* Stickers, text and drawing on stories, close-friends ring, reactions, and a short-video feed with server-side transcoding once object storage (R2) is enabled.

### 19.9 Communities and groups 📋 (base built)
* Interest-based discovery, community events and voice rooms, collaborative spaces (shared files, wikis, whiteboards), and **local community rooms** for everyone on the same Wi-Fi (classroom, office, event) with announcements and live polls.

### 19.10 Cross-device continuity 📋
**Goal:** move between phone, tablet and computer without losing your place.
* Builds on LinkBridge identities: pair your devices once; conversations, drafts, read state and active calls follow you.
* Hand-off: start a call on the phone and move it to the laptop; continue an upload on another device; per-device E2E keys with cross-signing.

### 19.11 Smart notifications and presence 📋 (partly built)
* Online/last-seen status, typing indicators across LAN and cloud, activity updates, quiet hours, per-chat and per-community priorities, and on-device notification summaries.

### 19.12 More ideas that fit the vision
| Idea | Why it fits |
|---|---|
| **Offline emergency mode** | SOS broadcast to everyone nearby with GPS, and an "I'm safe" check-in board for disasters and blackouts |
| **Classroom/event rooms with live quizzes** | UDP buzzers with millisecond fairness; a natural teaching demo |
| **Shared whiteboard** | strokes over UDP, snapshots over TCP |
| **LAN screen share / present to the room** | WebRTC + the live channel |
| **Real-time UDP games** (Pong, air hockey) | shows live ping and packet loss while playing |
| **Nearby marketplace and lost & found** | local, trust-by-proximity listings |
| **Disappearing messages, edit/delete/forward, polls in chat** | expected messenger features |
| **Group E2E (sender keys) and safety numbers** | closes the biggest security gap |
| **iOS app** | needs a Mac build pipeline and an Apple developer account |

---

## 20. Repository map

```
nexora/
├── frontend/            React app (one build for web, exe, APK, Termux)
│   └── src/
│       ├── network/     NetworkManager, LocalTransport, CloudTransport, fileTransfer, backoff
│       ├── features/    chat, social/*, nearby, map, live (calls, games, walkie, directFiles),
│       │                linkbridge, netlab, diagnostics, settings, download, auth
│       ├── lib/         cloudApi, gatewayApi, e2e, sha256, tz, db (Dexie), native bridge
│       └── stores/      session, chat (Zustand)
├── gateway/             Python node
│   ├── app/
│   │   ├── tcp/         framing, broker, client
│   │   ├── udp/         discovery
│   │   ├── mesh/        manager (links, journal, replication, topology)
│   │   ├── files/       chunked transfer
│   │   ├── linkbridge/  identity, discovery, p2p, connectivity, relay, transfers, sync, diagnostics
│   │   ├── live.py      live channel + UDP voice
│   │   ├── netlab.py    X-ray capture + speed tests
│   │   ├── ws_adapter.py, sync.py, pairing.py, db.py, main.py
│   ├── launcher.py      Windows app entry (PyInstaller)
│   └── tests/           real-socket tests (incl. tests/linkbridge/)
├── cloud/               Cloudflare Worker
│   ├── src/routes/      auth, users, conversations, messages, sync, attachments, speed, social/*
│   ├── src/do/          ConversationRoom, UserInbox
│   ├── src/linkbridge/  LbSignalRoom, LbRelaySession
│   ├── src/social/      visibility, ranking, graph, media, chunks, notify, permissions…
│   └── migrations/      0001–0010
├── android/             Gradle project (Chaquopy + WebView + NexoraService), shims/, build-apk.sh
├── relay/               self-hosted LinkBridge relay (Docker)
├── release/             INSTALL.md + Termux kit (installers are not committed)
├── shared/message.ts    shared message model (mirrors gateway/app/models.py)
├── scripts/             smoke, sync, social, mesh-demo tests; build and startup helpers
└── docs/                architecture, mesh, Network Lab, social API, database, LinkBridge, roadmap
```

---

## 21. Further documentation

| Document | Contents |
|---|---|
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Original architecture notes with real log excerpts |
| [`docs/OFFLINE_MESH.md`](docs/OFFLINE_MESH.md) | Mesh design and how to try it on two laptops |
| [`docs/APP_PLAN.md`](docs/APP_PLAN.md) | Zero-setup app plan and Android build story |
| [`docs/NETWORK_LAB.md`](docs/NETWORK_LAB.md) | Map, X-ray and speed-duel internals |
| [`docs/ROADMAP_V2.md`](docs/ROADMAP_V2.md) | Why Nexora, phased plan, status |
| [`docs/SOCIAL_API.md`](docs/SOCIAL_API.md) · [`docs/DATABASE.md`](docs/DATABASE.md) | Social routes and schema |
| [`docs/linkbridge/`](docs/linkbridge/) | NETWORKING, PROTOCOL, SECURITY, USER_GUIDE |
| [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) · [`docs/DEMO.md`](docs/DEMO.md) · [`docs/TROUBLESHOOTING.md`](docs/TROUBLESHOOTING.md) | Deploying, a 20-step demo script, common problems |
| [`release/INSTALL.md`](release/INSTALL.md) | End-user installation guide |
| [`PROGRESS.md`](PROGRESS.md) | Detailed status reports and test evidence |

---

<div align="center">

**Nexora · Connect · Share · Belong**

*Built as a university computer-networking project. Ambition: a complete social and communication ecosystem that works online, nearby and offline.*

</div>
