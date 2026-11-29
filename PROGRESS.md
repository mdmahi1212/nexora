# NEXORA — PROGRESS · FINAL REPORT (M1–M6)

Live: frontend https://nexora-net.vercel.app · API https://nexora-cloud.nexora-cloud.workers.dev (D1 `nexora`, APAC)
Status: university demo / prototype. **Not production-ready. Not end-to-end encrypted.**

## Definition of done
| Item | Status | Evidence |
|---|---|---|
| React app + mobile layout | Tested ✅ | 375 px viewport: no horizontal scroll, all targets ≥ 44 px; 3-column desktop |
| Vercel deploy | Tested ✅ | `vercel deploy --prod` → 200 on `/` and deep link `/diagnostics`, no console errors |
| Worker deploy | Tested ✅ | `cloud-smoke.py` vs production **33/33** |
| D1 migrations | Tested ✅ | `0001_init.sql` applied `--remote` and `--local` |
| R2 | Built, untested ⚠️ | Routes stream to/from R2 but R2 isn't enabled on the account → `FILES_CLOUD_ENABLED=false`, routes return 503 (reported honestly in UI) |
| Durable Object realtime | Tested ✅ | WS fan-out, typing, receipts, `?since=` replay (prod smoke + browser) |
| Auth | Tested ✅ | PBKDF2 100k, 15-min JWT, rotating hashed refresh, old refresh rejected, 401 without token, rate limit 429 observed in prod |
| 2 users over internet | Partial 🟡 | Two accounts chatted in real time via the **production** Worker (smoke script, real WS). Not tested from two *different physical networks* — needs a person with a second network |
| Groups | Tested ✅ | 3-member group; MEMBER can't add (403), OWNER can |
| Gateway starts | Tested ✅ | `Get-NetTCPConnection` 8765/8766 Listen, `Get-NetUDPEndpoint` 8767, same PID |
| TCP broker carries chat | Tested ✅ | Broker DEBUG log `TCP ← CHAT_SEND / → CHAT_ACK / → CHAT_DELIVER / ← CHAT_ACK` from browser sends |
| UDP real discovery | Tested ✅ | Gateway A discovered Gateway-B via real broadcast DISCOVER → unicast ANNOUNCE (0.5 ms). One-way on a single Windows host (see notes) |
| SQLite persistence | Tested ✅ | Rows `LOCAL/READ`, `PENDING_SYNC → SYNCED` |
| Local file transfer + SHA-256 | Tested ✅ | pytest 50 MB over TCP + resume + traversal rejection; browser 6 MB (25 chunks) verified on both ends |
| Offline queue | Tested ✅ | Gateway + cloud down → "OFFLINE · 1 queued" → gateway back → outbox flushed over TCP |
| Cloud sync | Tested ✅ | Auto-sync after the cloud came back; `sync-test.py` **16/16** locally and against **production** |
| No duplicates | Tested ✅ | D1 `COUNT(*) GROUP BY id` = 1 for every id; same id via LAN+cloud → 1 row |
| Diagnostics real | Tested ✅ | All 7 buttons produce live results (cloud 8 ms, DO ping 172 ms, TCP 0.4 ms, file 1 MB SHA match, UDP, sync) |
| Security checklist | Tested ✅ | See below; found & fixed a token leak in uvicorn logs |
| Docs | Tested ✅ | README, docs/ARCHITECTURE.md, docs/DEMO.md (20 steps), docs/TROUBLESHOOTING.md — log excerpts copied from real runs |
| P2 (stickers, communities, notifications, light theme…) | Not done ❌ | Out of time; P0/P1 prioritised |

## Last test run (2026-11-25)
- gateway `pytest -q` → **46 passed** (real TCP/UDP sockets, no mocks; includes 50 MB transfer)
- frontend `vitest run` → **21 passed** (NetworkManager hysteresis/backoff/routing, dedup/status merge, SHA-256 vs node:crypto)
- `scripts/cloud-smoke.py` → **33/33** local · **33/33** production
- `scripts/sync-test.py` → **16/16** local · **16/16** production
- TypeScript: frontend + Worker `tsc --noEmit` clean; `vite build` OK

## Security checklist
✅ PBKDF2-SHA256 (100k = Workers max) · ✅ 15-min HS256 JWT + rotating, hashed refresh tokens · ✅ refresh token in IndexedDB (Dexie), never localStorage ·
✅ membership checked on every conversation REST route + before WS upgrade (60 s ticket) · ✅ sender bound to session (REST, WS, TCP, sync) ·
✅ Zod (Worker) / Pydantic (gateway, frame headers `extra=forbid`) · ✅ CORS allowlist (evil origin gets no ACAO) · ✅ auth rate limit (429 seen) ·
✅ pairing token single-use, 5 min, hashed, not logged · ✅ filename validation, no traversal · ✅ **fixed:** session tokens appeared in uvicorn WS log lines → redaction filter + test ·
✅ Worker fails closed without JWT_SECRET · ✅ no "end-to-end encrypted" claim (UI says it isn't).

## Known limitations
- Not tested across two real networks, nor on a physical phone. Both need a person; the steps are in docs/DEMO.md.
- Two gateways on **one** Windows host see each other one way only (both on UDP 8767 with SO_REUSEADDR). Two PCs work.
- The Vercel (HTTPS) build can't reach a LAN gateway (mixed content / private network access): LAN mode = open `http://<LAN-IP>:8765`.
- Service worker/PWA only on HTTPS or localhost; LAN http origin runs without offline shell.
- Cloud conversations are mirrored to the gateway only when every member has a cloud-linked gateway profile. LAN files can't be downloaded off-LAN. Reactions are cloud-only.
- New cloud conversations started by someone else show up within 20 s (polling; there's no per-user socket).
- Gateway session token sits in the `/ws/local` query string (LAN only, redacted in logs).
- The browser hashes files in pure JS: about 1–2 s per 50 MB on a laptop, slower on phones.
- Prod test accounts were created by the smoke/sync scripts (`alice_*`, `bob_*`, `eve_*`); safe to delete from D1. Rate limits: 50 sign-ups/hour per IP; logins count only failures (10 per account+IP, 100 per IP, per 15 min). The first deploy used 10 sign-ups/hour per IP, which my own test runs exhausted and that blocked real sign-ups — fixed.
- Changing `database_id` in wrangler.toml resets local D1 state → re-run `npx wrangler d1 migrations apply nexora --local`.

## Exact start commands (PowerShell, from `nexora\`)
```powershell
cd cloud; npx wrangler dev --port 8787                     # local API (after: npx wrangler d1 migrations apply nexora --local)
cd frontend; npm run build                                  # or .\scripts\build-lan.ps1 to target the deployed API
cd gateway; .venv\Scripts\python -m app.main                # http://<LAN-IP>:8765 · TCP 8766 · UDP 8767
cd cloud; npx wrangler deploy                               # production Worker (JWT_SECRET already stored as a secret)
vercel deploy --prod --build-env VITE_API_BASE_URL=https://nexora-cloud.nexora-cloud.workers.dev   # from nexora\
```

## File map
- shared/message.ts ⇄ gateway/app/models.py (Message, FrameHeader, FrameType)
- cloud/src: index.ts · routes/{auth,users,conversations,messages,sync,attachments}.ts · do/{ConversationRoom,publish}.ts · auth/* · db/queries.ts · lib/* · migrations/0001_init.sql
- gateway/app: main.py · tcp/{framing,broker,client}.py · udp/discovery.py · files/transfer.py · ws_adapter.py · sync.py · pairing.py · db.py · diagnostics.py · netinfo.py · config.py
- gateway/tests: test_framing, test_broker, test_udp, test_files, test_app
- frontend/src: network/{NetworkManager,chatService,LocalTransport,CloudTransport,fileTransfer,backoff}.ts · stores/{session,chat}.ts · lib/{cloudApi,gatewayApi,http,db,sha256,uuid,config,format}.ts · features/{auth,chat,diagnostics,settings}/* · public/{sw.js,manifest.webmanifest,icon.svg}
- scripts/{cloud-smoke.py,sync-test.py,build-lan.ps1,dev-test-accounts.md} · docs/* · vercel.json · .vercelignore

## Social expansion (expansion.md) — Session C DONE (M1–M3) · next: Session D (M4–M6)
Plan: 0002 base P2 tables → 0003 social core (+FTS5, D1 media fallback) → 0004 communities; Worker `src/social/*` (visibility.ts = the ONE predicate, graph, ranking, media, hydrate, notify, communityPermissions, limits) + `routes/social/{media,people,posts,interactions,notifications,discovery,communities}.ts` + `do/UserInbox.ts`; frontend `features/social/*`, `services/social/{api,types,live}.ts`, `app/MainLayout.tsx` (sidebar / bottom bar / drawer / NetPill), lazy routes. Networking code untouched (gateway tcp/udp/files, NetworkManager, sync/dedup).
- **Media decision (user): no card → R2 off** → images in D1 `media_blobs` (≤1.5 MB full, ≤200 KB thumb, browser-resized WebP/JPEG, magic-byte checked), served by `GET /api/media/:id` with 1 h HMAC-signed URLs minted only after visibility checks (or Bearer + visibility). Video upload → 503 `video_requires_r2`. D1 free tier is 500 MB/DB → roughly 1–2k images. Switch to R2: bind bucket + `FILES_CLOUD_ENABLED="true"` (storage column per media row).
- [x] **M1 Social core** — profiles (avatar/cover/bio/website/interests, tabs), privacy settings (enforced in Worker), follow + requests, friends, block (removes follows/friendships both ways; DMs closed via `isMember`; DM create guarded by `who_can_message`), posts (text/≤10 images/link, 6 audiences), feed (For you ranking w/ "why", Following, Latest; cursors), 6 reactions, comments (1-level), share, save, hide, nav shell, right rail.
- [x] **M2 Discovery + notifications + moderation** — hashtags/mentions, FTS5 search (people by name only — never bio; posts filtered by visibleTo in-query), Discover (real 48 h counts; empty states), hashtag page, UserInbox DO (live notification + "new posts" pill), grouped notifications, prefs/mute, blocked actors never notify, reports (no auto-action).
- [x] **M3 Communities** — public/private, open/request/invite, roles + permission matrix (`communityPermissions.ts`), join requests, invite links (max uses + expiry, atomic), community feed w/ post types, pin/lock/remove, suspend (time-limited) / ban, mod reports queue + status back to reporter, typed channels (chat via existing ConversationRoom), files tab, announcements → member notifications.
- **Bug found & fixed in M3:** `communityVisibleSql` inner alias `co` shadowed callers' `co` → private communities leaked into community search whenever any public community existed. All inner aliases now `vis_*`; unit test guards it.
- Tests (last run 2026-11-26): `scripts/social-test.py` **138/138 local, 138/138 production** (M2 forged-ticket check re-run after fixing the probe) · cloud unit **32** · frontend unit **21** + build · gateway **46** · cloud-smoke **33/33** local + prod · sync-test **16/16**.
- Deployed: migrations 0002–0004 remote ✅, Worker w/ `INBOX` (UserInbox, migration tag v2) ✅, Vercel ✅ (no console errors).
- Known gaps → Session D: stories, short videos (need R2), events, marketplace, polls, collections UI, close-friends/custom-list management UI, hashtag autocomplete in composer, `message.new` inbox badge event, PostRoom DO (live comment counts; currently refetch), Cron cleanup, Worker route tests in workers pool, docs (SOCIAL_API.md, DATABASE.md). Announcement *channels* show "mods post" but chat posting isn't role-enforced (feed announcements are).
- Bundle: main chunk 150 KB gz; all social pages are lazy chunks (main gained only MainLayout + inbox client + toasts). Pre-expansion baseline wasn't recorded, so the ≤15 KB budget is unverified.
- Local dev tip: repeated test runs exhaust the 50/h sign-up limit → `npx wrangler d1 execute nexora --local --command "DELETE FROM rate_limits"`.

## Social expansion — FINAL REPORT (Sessions C + D, M1–M6) · 2026-11-28
Live: https://nexora-net.vercel.app · API https://nexora-cloud.nexora-cloud.workers.dev (cron `0 * * * *`). Not production-ready.

| Item | Status | Evidence |
|---|---|---|
| Posts create/edit/delete | Tested ✅ | social-test M1 (author-only 403s) |
| Posts persist in D1 | Tested ✅ | counts persist after reload |
| Images in R2 via authorized route | Partial 🟡 | R2 off (no card, user's choice) → images in D1 `media_blobs` via the same authorized, signed `/api/media/:id` route |
| Reactions | Tested ✅ | one per user, change/unreact, counters recomputed |
| Comments persist | Tested ✅ | 1-level replies, who_can_comment, locks |
| Follow / friends / block | Tested ✅ | block removes graph both ways, closes DMs |
| Feed respects privacy | Tested ✅ | followers-only + private-community checks |
| Ranking documented | Tested ✅ | unit-tested formula + "why" chip |
| Profiles show real content | Tested ✅ | private profile = header only |
| Search returns only authorized results | Tested ✅ | FTS5 + visibleTo in-query; bios not searchable |
| Communities: membership, roles, moderation | Tested ✅ | permission matrix, suspension expiry, invites, bans, mod queue |
| Notifications persist + realtime | Tested ✅ | UserInbox WS live mention; grouping; mute; block |
| Saved items + collections | Tested ✅ | private collection 404 for others |
| Stories + expiry | Tested ✅ | 1-min story gone; owner-only viewers; DM replies; cron cleanup |
| Short videos | Partial 🟡 | feed/view-count/2-`src` player built; upload & storage need R2 → honest 503 |
| Events + time zones | Tested ✅ | UTC+IANA, Seoul→NY unit test, capacity→waitlist→promotion, .ics, private meeting link |
| Marketplace | Tested ✅ | FTS + filters, message-seller card, sold, block, safety banner |
| Polls | Tested ✅ | single keeps 1 vote, multi, anonymous never returns voters, closed, invisible poll 404 |
| Mobile layout | Tested ✅ | 375 px: no overflow, bottom bar, NetPill |
| Existing DMs still work | Tested ✅ | cloud-smoke 33/33 local + prod |
| TCP broker / UDP discovery / local file transfer still work | Tested ✅ | gateway pytest 46 (real sockets), sync-test 16/16 |
| No fake data | Tested ✅ | real counts; empty states instead of filler |

**Last run (2026-11-28):** social-test **181/181 local** (M1 57, M2 24, M3 57, M4–5 43) and production (M1–M3 138 earlier, M4–5 **43/43** today) · cloud unit **38** · frontend unit **25** + build · gateway **46** · cloud-smoke **33/33** local + prod · sync-test **16/16**.

**New migrations:** 0002 base P2 · 0003 social core · 0004 communities · 0005 stories/videos/events/market/polls · 0006 video audience list (rollback: docs/DATABASE.md).
**Endpoints:** ~95 new social routes (docs/SOCIAL_API.md). **New frontend:** MainLayout nav, feed/composer/post card/comments/reactions/share/report, profile/edit, discover/search/hashtag, notifications, communities (list/page/mod/invite), stories tray/viewer/composer, videos feed, events list/detail/create, marketplace grid/detail/create, poll card/editor, saved + collections, social settings.
**Security pass:** all new routes behind requireAuth + Zod + visibility/ownership checks; raw storage keys never returned; signed media URLs; magic-byte upload checks; per-user rate limits; inner SQL aliases `vis_*` (fixed a real private-community search leak).
**Known limitations:** no R2 → no video upload/video stories, images limited by D1 500 MB; no transcoding; no ML ranking; channel chat isn't role-enforced for "mods post" channels; collection picker uses a simple prompt; close-friends / custom audience lists have API tables but no management UI; PostRoom DO not built (comments refetch); Worker route tests are scripted HTTP (social-test.py) rather than workers-pool Vitest; main bundle 151 KB gz (pre-expansion baseline not recorded); D1 free-tier quotas apply.
**Deploy:** `cd cloud; npx wrangler d1 migrations apply nexora --remote; npx wrangler deploy` · from `nexora\`: `vercel deploy --prod --build-env VITE_API_BASE_URL=https://nexora-cloud.nexora-cloud.workers.dev`

## Offline mesh — the core TCP/UDP feature (2026-11-28)
Problem: with no internet, one gateway only served its own Wi-Fi network, and a message reached someone only if their device was online at that moment.
Built (`gateway/app/mesh/manager.py`, docs/OFFLINE_MESH.md):
- UDP discovery now carries a mesh **fingerprint** (hash of `NEXORA_MESH_KEY`, never the key) → matching gateways link automatically over **TCP** (smaller id dials; one link per pair). `NEXORA_MESH_PEERS` for other subnets.
- **Mutual HMAC challenge-response** on HELLO/AUTH (key never on the wire); wrong key → refused.
- **Journal replication**: users, conversations, messages, receipts → `mesh_journal` with global id (origin, origin_seq); live push + `SYNC_REQUEST{since}` catch-up after any outage; **multi-hop flooding with dedup** (exactly once, no loops).
- **Store-and-forward to devices**: undelivered messages (7 days) pushed when the person's device authenticates.
- Cross-gateway **presence** (relayed, loop-guarded) and **delivery/read receipts**; keepalive PING/PONG + reconnect backoff 1→30 s.
- Diagnostics: Offline-mesh card + **Test mesh** (TCP RTT per link); New-chat shows people "via mesh".
Tests: gateway pytest **52** (6 new mesh tests, real sockets, stable 5/5 runs): wrong key refused, cross-gateway chat + receipt, link-down store-and-forward + ordered catch-up, A–B–C multi-hop + no duplicates on replay, UDP-triggered auto link, mesh off without key. Live two-process check `scripts/mesh-demo.py` **9/9** (9 ms A→B, offline device gets 3 queued msgs in order, 1 row each).
Limits: messages replicate to every gateway in the mesh (trusted by shared key; not E2E); delivery status is per message (a group message counts as delivered once any member's device acks it); a user's login is tied to their home gateway (moving to another gateway needs a new local profile); 2 gateways on one Windows PC need `NEXORA_MESH_PEERS` (same-host broadcast is one-way).

## Packaging (2026-11-28)
- `release/windows/NEXORA-Gateway.exe` — PyInstaller one-file (22 MB) with the web app bundled (`gateway/launcher.py`). Tested from an empty folder: creates `.env` + `data/`, serves the app, TCP/UDP up, QR printed. Rebuild: build frontend with `--outDir ../gateway/build/frontend_dist`, then the PyInstaller command (see release/INSTALL.md history in this file's commit) — unsigned (SmartScreen warning).
- `release/android/` — Termux kit (`install.sh`, `run.sh`, `nexora-gateway.zip`). Zip contents verified on Windows; **not yet run on a real Android device**.
- Clients (any OS) need only a browser. Guide: `release/INSTALL.md`.


## Zero-setup app (2026-11-28)
- Peer mode node (member-only delivery, auto-linking, loopback UI): done and tested (53/53).
- Windows app `release/windows/NEXORA.exe`: done and smoke-tested.
- Android APK `release/android/NEXORA.apk`: built (Chaquopy + pure-Python shims, 53/53 tests pass on the shims, bundle smoke-tested on PC). **Not yet run on a real phone.** Rebuild with `android/build-apk.sh`.
exora-tools`.

## P2P expansion (LinkBridge) — `p2p-expansion.md`
Plan: a separate section (own folders `gateway/app/linkbridge/`, `frontend/src/features/linkbridge/`; own ports 8768 TLS / 8769 UDP;
own SQLite file `data/linkbridge/linkbridge.db` with `lb_*` tables; own API `/api/linkbridge/*`). M1 identity+TLS peering → M2 messaging+transfers
→ M3 folder sync (Session E); M4–M6 internet paths, relay, diagnostics (Session F). Outside-folder edits: main.py (router + lifespan), test_app env,
App.tsx route, MainLayout nav entry. `NEXORA_LINKBRIDGE_ENABLED=false` → no sockets, `/api/linkbridge/*` 404.

### Milestone 1 — done (same-host)
- Ed25519 identity + self-signed cert (`identity/keys.py`), key file owner-only (icacls). device_id = fingerprint (bound to the key).
- TLS 1.3 peer server/links (`p2p/peer_link.py`): cert pinning + Ed25519 mutual auth over both nonces + server cert hash; nonce replay cache; version negotiation.
- Signed UDP discovery (`discovery/udp.py`): broadcast + multicast 239.255.77.77 per private interface, sig/key/skew/seq checks, PROBE/PROBE_ACK, manual targets.
- Pairing with 6-digit SAS approval, or a one-time code/QR token; trust/revoke/block (blocked discovery ignored); connection manager (states, heartbeat, backoff, dedupe).
- API hardening (`security.py`): loopback only, Host allowlist, Origin allowlist, per-start control token, path confinement. Live WS `/api/linkbridge/ws`.
- UI: LinkBridge nav entry → own layout + sub-nav: Overview, Devices (SAS prompt, pair, code/QR, connect by IP, revoke/block/auto-accept), Activity (filter + CSV).
- Tests: `tests/linkbridge/` 21 tests (real sockets; same-host). Full gateway suite 74/74. Manual: two gateways on one PC paired in the UI, SAS matched, state LAN · TLS.

### Milestone 2 — done (same-host)
- Messaging (`messaging/service.py`): 1:1 (stable id) + groups (fan-out), per-recipient queued/sent/delivered/failed, retry, FTS5 search; the delivery table is the persistent outbound queue (flushed on link-up). No cloud involved.
- Transfers (`transfers/manager.py`): offer → approve/reject/auto-accept + destination; files, multi-file, folders (manifest, `../` rejected); 3 concurrent/peer; per-chunk + whole-file SHA-256; bad chunk resent ≤3× then FAILED; pause/resume/cancel/retry; resume from the receiver's chunk set; survives restarts; `.part` + rename; `name (1).ext`; token-bucket limit; speed (5 s window) + ETA.
- API: conversations/messages/search, stage uploads (streamed), transfers + actions. UI: Messages, File Transfer (drag-drop files/folders, folder picker, path, incoming approval, tabs, pause/resume/cancel/retry), Overview transfers card.
- Tests: 12 more (incl. **200 MB pause → receiver killed → restarted → resumed, hashes match**, ~9 s on loopback). LinkBridge suite 33. Manual: UI message delivered A→B; 5 MB file accepted in B's UI, SHA-256 matched.

### Milestone 3 — done (same-host)
- `sync/`: watchdog watcher (2 s debounce) + 5-min full scan; index (size, mtime, sha256, tombstones, version vector per file);
  SYNC_INDEX → per-file VV comparison → SYNC_PULL/SYNC_PUSH (chunked, SHA-256 verified, `.nexora/tmp` → atomic move).
- Conflicts (concurrent edits, different content) keep both: `name (conflict from <device> <yyyy-mm-dd hh-mm>).ext`, listed in the UI
  with Keep mine / Use theirs / Keep both. Edit-vs-delete keeps the edit. Previous 5 versions in `.nexora/versions` (size-capped).
- Modes: two-way, send-only (peer becomes receive-only; the source always wins there, local edits go to history). Pause/resume/Sync now.
- UI: Folder Sync page (add folder + device + mode, status, conflicts, history). API `/api/linkbridge/sync/*`.
- Tests: 4 (two-way create/modify/delete within 5 s, simultaneous edits → both versions on both sides, send-only, history cap).

### Session E result
- Regression gate: gateway **90 passed** (53 NEXORA + 37 LinkBridge), cloud 38, frontend 28, build OK.
- Windows exe rebuilt with LinkBridge (cryptography/psutil/watchdog + bundled migrations); smoke: LinkBridge running on 8768/8769.
  A LinkBridge start failure is logged and never stops NEXORA. Android keeps it off (`NEXORA_LINKBRIDGE_ENABLED=false`).
- All results are **same-host** (two agents on one PC). Not yet run on two real computers.
- Next: Session F — Milestones 4–6 (signaling DO, STUN, hole punching, QUIC, relay + E2E, Network diagnostics page, settings, docs).

### Session F — Milestones 4–6 (same-host + real Cloudflare)
- **M4 Internet paths:** `cloud/src/linkbridge/` `LbSignalRoom` DO (Ed25519 challenge + mutual signed trust, in-memory, 10-min alarm);
  `connectivity/` RFC 5389 STUN client, NAT classification (2 servers), host/srflx candidates, signed UDP hole punching (200 ms, 8 s, first ACK wins),
  QUIC (aioquic, ALPN nexora/1, pinned cert) on the punched socket, parallel direct TCP; preference LAN TLS > QUIC > internet TCP > relay; LAN re-upgrade (2 sightings).
- **M5 Relay:** `LbRelaySession` DO (64 KB/msg, 25 MB/session, 10-min idle, 200 MB/device/day) + self-hosted `relay/` (ticket HMAC from the DO, caps,
  rate limit, backpressure, Dockerfile + docker-compose). E2E: X25519 + Ed25519 over both ephemerals + HKDF → ChaCha20-Poly1305, counters (replay rejected).
- **M6:** Network page (interfaces, default gateway via `route print -4`/`ip route`, NAT check, TCP connect, UDP RTT, 50-probe loss, 10 s throughput over the
  active link, error classes, path SVG, relay usage, last internet attempt steps), Settings page (persisted `settings.json`, regenerate identity), audit log,
  `scripts/install-startup.ps1`, docs `docs/linkbridge/{NETWORKING,PROTOCOL,SECURITY,USER_GUIDE}.md`, `DEPLOYMENT.md`, ARCHITECTURE + DEMO sections.
- Worker deployed (migration v3); `/api/linkbridge/health` → signal + relay OK. Exe rebuilt (aioquic/cryptography/psutil/watchdog); NAT check from the exe works.

## LinkBridge final report
Legend: ✅✅ tested on two real computers · ✅ tested same-host · ⚠️ built, untested · 🟡 partial · ⏸ postponed · ❌ not done
| # | Item | Status |
|---|---|---|
| 1 | Two computers discover each other on a LAN | ✅ (two agents, one PC; signed broadcast/unicast; multicast joined but not separately proven) |
| 2 | Real TLS-encrypted TCP connection | ✅ (TLS 1.3 verified; plaintext gets no reply) |
| 3 | Messages exchanged | ✅ (1:1, groups, offline queue; UI tested) |
| 4 | Real files transferred | ✅ (empty → 200 MB, folders; UI tested) |
| 5 | Interrupted transfers resume | ✅ (200 MB: pause → kill receiver → restart → resume, SHA-256 match) |
| 6 | UDP discovery independent of TCP | ✅ (UDP probes/loss work without a TCP link) |
| 7 | Pairing, trust, revoke, block | ✅ (SAS + code/QR; UI tested) |
| 8 | UI shows actual agent state | ✅ (WS pushes + polling; Network page shows live measurements) |
| 9 | Internet signaling between separate networks | 🟡 signaling via the **deployed** Worker works (same-host); two separate networks not yet run |
| 10 | Direct UDP (QUIC) attempted and verified | ✅ same-host via deployed signaling (loopback candidates); real NAT ⚠️ |
| 11 | Direct TCP attempted | ✅ (parallel attempt; ranked below QUIC) |
| 12 | Relay fallback implemented and tested | ✅ Worker relay via production Cloudflare (probes dropped) + self-hosted relay (relay saw only ciphertext) |
| 13 | UI says direct vs relayed | ✅ (pill "Relayed", path diagram, state CONNECTED_RELAY) |
| 14 | Works locally with no cloud signaling | ✅ (LAN path never touches the cloud; test_relay_down: signaling down → FAILED with reasons, LAN unaffected) |
| 15 | Security + error-handling tests pass | ✅ (pin mismatch, replay, forged sig, version, untrusted, Host/Origin/token, path traversal, E2E tamper/replay/MITM) |
| 16 | Folder sync with conflict handling | ✅ (keep-both conflicts, history, send-only) |
| 17 | One section in NEXORA, can be turned off | ✅ (disabled → 404 + ports closed, tested) |
| 18 | Rest of NEXORA unchanged | ✅ (all NEXORA tests pass; cloud 38, frontend 28, build OK) |

- **Test counts (last run):** gateway 101 passed + 1 skipped-by-default (signaling test; passed against `wrangler dev` **and** the deployed Worker) — of which 48 LinkBridge;
  relay 3; cloud 38; frontend 28; frontend build OK.
- **NAT observed:** this PC's network classified **ENDPOINT_INDEPENDENT** (cone NAT, both STUN servers gave the same mapped port). No second network tested yet.
- **Measured (same-host, Network page / tests):** UDP RTT 1.9 ms; loss 0 % (50/50, RTT 1.65/1.96/2.42 ms); TCP connect 0.46 ms; 200 MB resume test ≈ 9 s.
- **Limitations:** see `docs/linkbridge/NETWORKING.md` (STUN ≠ guaranteed traversal; symmetric/CGNAT/UDP-blocked → relay; no TCP hole punching; Worker relay caps;
  LinkBridge only on the computer running the gateway; same-host ≠ real NAT traversal). **Not production-ready**; no external security audit.
- **Commands:** gateway `cd gateway; .venv\Scripts\python -m app.main` · Worker `cd cloud; npx wrangler deploy` · relay `docker compose up -d relay` ·
  firewall rules + PyInstaller command in `DEPLOYMENT.md`.

## Network Lab (2026-11-29) — docs/NETWORK_LAB.md
- **Network map:** live topology (direct TCP links with measured RTT, 2+ hop nodes learned by gossip in mesh PING/PONG,
  UDP-seen devices) + animated message/receipt/live hops (kinds only).
- **X-ray:** packet inspector for every TCP frame and UDP datagram (decoded header, wire layout, hex), secrets/bodies
  never recorded, loopback-only.
- **Speed duel:** direct TCP vs direct UDP burst (loss shown) vs cloud (Worker `/api/speed/up|down`), sequential or all at once.
- New frame types `SPEED_START/DATA/END/DONE`; HELLO now announces `caps: ["topo","speed"]` (old apps never get the new frames).
- Tests: gateway **111** (6 new in test_netlab.py, stable 5/5), same on the Android shims; cloud 38; frontend 28 + build.
  Live check (two nodes on one PC + local Worker): map 0.7 ms link, X-ray counts 8003 UDP out / 8002 in, TCP 16 MB 0 % loss,
  UDP 8000/8000, cloud 2 MB up/down. Not yet run on two real devices or in a browser on a phone.
