# NEXORA architecture

## Big picture

```
            same Wi-Fi / LAN                                         internet
 ┌───────────────────────────────────────────────┐         ┌──────────────────────────────────┐
 │ Phone / laptop browser                         │         │ Cloudflare                       │
 │  React app (served by the gateway, :8765)      │  HTTPS  │  Worker (Hono)  /api/*           │
 │  NetworkManager ─┬─ LocalTransport (WebSocket)─┼────┐    │   ├─ D1 (users, messages, …)     │
 │                  └─ CloudTransport ────────────┼────┼───►│   └─ Durable Object per chat     │
 │  Dexie outbox (no route → queued)              │    │    │       (WebSocket fan-out, seq)   │
 └───────────────────────────────────────────────┘    │    └──────────────────────────────────┘
                                                      │                 ▲
 ┌────────────────────────────── Gateway PC ──────────▼───────┐  sync   │ POST /api/sync/push
 │ FastAPI :8765  HTTP API + static app + /ws/local adapter   │─────────┘ GET  /api/sync/pull
 │      │ one REAL TCP client per browser session             │
 │      ▼                                                     │
 │ asyncio TCP broker :8766 ── router ── SQLite (WAL)          │
 │ UDP discovery :8767 (SO_BROADCAST) ◄──► other gateways     │
 └────────────────────────────────────────────────────────────┘
```

**Why a gateway exists:** browsers cannot open raw TCP or UDP sockets. So each browser session has
a WebSocket to the gateway's adapter, and the adapter opens a **real TCP connection** to the broker
for it. Every local chat message and file chunk travels through that socket as a binary frame.
The gateway also serves the app over plain HTTP from its own origin, `http://<LAN-IP>:8765`. An HTTPS
page (the Vercel build) can't call `http://192.168.x.x` because browsers block mixed content and private-network
requests. That's why LAN mode is opened from the gateway URL, and the Vercel build is cloud-only.

## TCP framing (gateway/app/tcp/framing.py)

```
┌──────────────────────┬──────────────────────┬───────────────────────┬──────────────────┐
│ total_len  uint32 BE │ header_len uint16 BE │ JSON header (UTF-8)   │ binary payload   │
│ = 2+header+payload   │                      │ header_len bytes      │ payload_length B │
└──────────────────────┴──────────────────────┴───────────────────────┴──────────────────┘
```

* The header is validated with Pydantic (`FrameHeader`, `extra="forbid"`): `protocol_version, message_id, type,
  sender_id, recipient_id, conversation_id, timestamp, payload_length, metadata`.
* `read_frame` uses `readexactly`, so partial reads are reassembled (tested by sending 1 byte at a time).
  `total_len > MAX_FRAME` (1 MB + 256 KB) → `FrameTooLarge`; the broker sends `CHAT_ERROR` and **closes** the connection, because
  the stream can't be trusted after that. Bad JSON with a valid length → `CHAT_ERROR`, and the connection stays open because the stream is still aligned.
  Idle timeouts and disconnects mid-frame are handled. Every write is followed by `await writer.drain()` (backpressure).
* Types: `HELLO AUTH CHAT_SEND CHAT_DELIVER CHAT_ACK CHAT_ERROR FILE_START FILE_CHUNK FILE_ACK FILE_COMPLETE
  FILE_CANCEL PING PONG DEVICE_JOIN DEVICE_LEAVE` (`SYNC_*` are reserved; sync runs over HTTPS).

Chat flow (real log excerpt, `NEXORA_LOG_LEVEL=DEBUG`):

```
20:47:36,672 DEBUG nexora.tcp: TCP ← CHAT_SEND id=db41b795-… len=212 conn=2      Bob's adapter → broker
20:47:36,676 DEBUG nexora.tcp: TCP → CHAT_ACK id=fd9cb2d3-… len=724 conn=2       persisted in SQLite → ACK to Bob
20:47:36,676 DEBUG nexora.tcp: TCP → CHAT_DELIVER id=7ba1d826-… len=794 conn=1   fan-out to Alice's connection
20:47:36,678 DEBUG nexora.tcp: TCP ← CHAT_ACK id=0359c68a-… len=0 conn=1         Alice's browser confirms DELIVERED
20:47:36,681 DEBUG nexora.tcp: TCP → CHAT_ACK id=8e9bdb61-… len=381 conn=2       … relayed to Bob (✓✓)
```

The sender id is bound to the authenticated TCP connection (`AUTH` with a gateway session token), never
taken from the frame. Delivery states only move forward:
`PENDING → SENDING → PERSISTED → DELIVERED → READ` (or `FAILED`). Writing to a socket never counts as "delivered".

## UDP discovery (gateway/app/udp/discovery.py)

A `SOCK_DGRAM` socket with `SO_BROADCAST` and `SO_REUSEADDR`, bound to `0.0.0.0:8767` and run through
`loop.create_datagram_endpoint`. Packets are JSON and contain no secrets:
`{protocol:"NEXORA_DISCOVERY", version:1, type, gateway_id, gateway_name, http_port, tcp_port, udp_port, timestamp}`.
`DISCOVER` gets a unicast `ANNOUNCE` back. `HEARTBEAT` goes out every 10 s, and peers expire after 45 s. The gateway ignores
its own packets (matched by `gateway_id`) and duplicates (matched by `(gateway_id, type, timestamp)`). The last 200 events
are exposed at `GET /diagnostics/events`.

```
UDP discovery bound to 0.0.0.0:8767
UDP → DISCOVER broadcast 255.255.255.255
UDP → ANNOUNCE broadcast 255.255.255.255
UDP → HEARTBEAT broadcast 255.255.255.255
```

## Routing — NetworkManager (frontend/src/network/NetworkManager.ts)

For each message:

1. **LOCAL** if the gateway is healthy, our gateway socket is up, and every recipient is connected to that gateway.
2. Otherwise **CLOUD** if the cloud is healthy.
3. Otherwise **LOCAL** if the gateway is healthy. The gateway stores the message and syncs it to the cloud later.
4. Otherwise **QUEUE** it in the Dexie outbox, which is flushed when any route comes back.

Health is checked every 15 s. After a failure, checks back off 1 s → 30 s. **Hysteresis:** a route only flips after
2 consecutive opposite results. The last 50 decisions appear on the Diagnostics page. If the route a
message was sent on fails, the other route is tried with the **same id**.

## Sync & dedup

* Every message id is a client-generated UUIDv4, and it's the PRIMARY KEY in both SQLite and D1. All inserts use
  `INSERT … ON CONFLICT(id) DO NOTHING`. The same message arriving by LAN *and* cloud, or sent twice after a
  retry, is stored **once**. Verified: `scripts/sync-test.py` → "cloud has each id exactly once".
* LAN messages in cloud-linked conversations are stored with `sync_status=PENDING_SYNC`. When the gateway and
  the cloud are both reachable, the browser hands its access token to the gateway. The gateway checks that the token
  belongs to the same user, pushes that user's pending rows in batches of ≤100 (`POST /api/sync/push`),
  marks them `SYNCED`, and pulls newer cloud messages (`GET /api/sync/pull?since=<received_at cursor>`).
  An expired token keeps the queue and reports `relogin_needed`. Unsynced rows are never deleted.
* Cloud conversations are mirrored onto the gateway with the same id when every member has a cloud-linked
  gateway profile. That's what lets one conversation use both routes.

## Files

LAN transfers send `FILE_START` (name, size, sha256, total_chunks), then 256 KB `FILE_CHUNK` frames (each with its own SHA-256, each
answered by `FILE_ACK`), then `FILE_COMPLETE`. The gateway streams chunks to `data/files/<transfer_id>/` at their offsets.
It hashes the whole file from disk (never holding it in RAM) and only then creates the `FILE` chat message. **Resume:** the
transfer id is derived from the file's hash, so re-sending reports which chunks were already received and skips them.
File names containing `/ \ ..`, hidden names or device names are **rejected** (not "cleaned"). The browser computes SHA-256
in plain TypeScript because `crypto.subtle` isn't available on `http://` LAN pages.
Cloud files go to R2 (25 MB limit) when `FILES_CLOUD_ENABLED=true` and an R2 bucket is bound. Otherwise those routes
answer `503 cloud_files_disabled`.

## Security summary

* Passwords are hashed with PBKDF2-SHA256 at 100 000 iterations (the maximum Workers allows).
* Access JWTs are HS256 and last 15 min. Refresh tokens are opaque, rotated on every use, and stored hashed in D1. In the browser,
  the refresh token lives in IndexedDB (never localStorage).
* Every conversation REST route and the WebSocket upgrade check membership in D1. WebSockets use a 60 s ticket.
  The sender id always comes from the session.
* Inputs are validated with Zod (Worker) and Pydantic (gateway). CORS is an allowlist (the Vercel origin, localhost, and private-LAN `:8765`).
  Auth routes are rate-limited (D1 fixed window). The Worker fails closed if `JWT_SECRET` is missing.
* Gateway pairing uses a `secrets.token_urlsafe(32)` token plus an 8-character code. It's single-use, expires after 5 min, is stored hashed,
  and is never logged. Session tokens are redacted from uvicorn logs. Revoking a device closes its live TCP connection.

## Social platform (expansion)

The social features are cloud-only (Worker + D1 + Durable Objects, plus R2 when enabled). The LAN engine (TCP broker, UDP discovery, file transfer, NetworkManager, sync/dedup) is unchanged.

* **One visibility predicate:** `cloud/src/social/visibility.ts` builds the SQL for posts (`visibleTo`), stories, videos, events, listings and communities. Feed, profile, search, Discover, saved items and notifications all embed it in the same query. Visibility is never filtered after the query, and inner aliases are `vis_*` so they can't shadow the caller's aliases. That shadowing caused a real leak during development, and a unit test now guards against it.
* **Blocking** is part of every predicate and every write route: it removes follows and friendships both ways, closes DMs (`isMember`), and suppresses notifications.
* **Feed:** fan-out on read. The For you ranking is documented and explainable (no ML):
  `0.45·recency + 0.25·relationship + 0.15·engagement + 0.10·community + 0.05·interest`, with recency = exp(−age_h/24).
  The candidates are visible posts from the last 7 days (up to 300), scored in the Worker. The cursor is `(asOf, score, id)`, so pages never duplicate or skip posts. The dominant factor is shown as "Why am I seeing this?".
* **Realtime:** a `UserInbox` Durable Object per user (SQLite-backed, hibernating WebSockets) carries `notification.new` and `feed.new_posts` events. Events contain IDs or counts only, and the client refetches through the authorized API.
* **Media pipeline:** the browser resizes images to 1080 px plus a 320 px thumbnail (WebP, or JPEG where WebP can't be encoded). The Worker checks magic bytes, size and dimensions. Images are stored in R2 when enabled, otherwise in D1 `media_blobs`. They're served by `GET /api/media/:id` through 1-hour HMAC-signed URLs, minted only after a visibility check. There's no transcoding: video needs R2, and without it the API returns `503 video_requires_r2` honestly.
* **Communities:** the permission matrix lives in `communityPermissions.ts` (owner > admin > moderator > member). It covers suspensions, bans, join requests, invites (max uses + expiry, consumed atomically), and a moderators' report queue. Reports never trigger automatic action.
* **Stories:** every query checks `expires_at > now`, and the hourly cron deletes rows and media 7 days after expiry. Only the owner can see the viewer list.
* **Events:** stored as UTC ISO plus an IANA time zone. The browser converts wall-clock time to UTC (`frontend/src/lib/tz.ts`, DST-safe). The API offers `.ics` export and a Google Calendar link, and puts overflow on a waitlist that gets promoted automatically when a seat frees up.
* **Marketplace:** has no payments. A permanent safety banner is shown, and "Message seller" opens a DM containing a listing card.
* **Polls:** single-choice voting replaces the user's vote inside one D1 batch. Anonymous polls never return voter IDs.

## LinkBridge (computer ↔ computer P2P section)
A separate section inside NEXORA (`gateway/app/linkbridge/`, `frontend/src/features/linkbridge/`, `cloud/src/linkbridge/`, `relay/`).
* It has its own ports (TCP 8768 for TLS peer links, UDP 8769 for signed discovery), its own SQLite file (`data/linkbridge/linkbridge.db`, `lb_*` tables) and its own API (`/api/linkbridge/*`, loopback only plus a token).
* **Identity.** An Ed25519 device key and a self-signed certificate. The device id is derived from the key.
* **Links.** LAN TLS 1.3 with certificate pinning and mutual auth. Internet links use the signaling DO (`LbSignalRoom`), then STUN, hole punching and QUIC on the punched socket, with a direct TCP attempt in parallel. The fallback is a relay (`LbRelaySession` DO, or the self-hosted `relay/`) with an X25519/ChaCha20-Poly1305 E2E channel.
* **Features.** P2P messaging, a transfer manager (resume, per-chunk and per-file SHA-256), folder sync (watchdog, version vectors, keep-both conflicts), network diagnostics and an audit log.
* Its messages and files never touch D1 or R2, and NEXORA chats never use LinkBridge links.
* Details: `docs/linkbridge/{NETWORKING,PROTOCOL,SECURITY,USER_GUIDE}.md`.
