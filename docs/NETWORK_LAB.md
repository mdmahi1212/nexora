# Network Lab

Menu → **Network Lab**. Three tabs that make NEXORA's real TCP/UDP networking visible. Full features need the app
(a NEXORA node on the device); the website shows the cloud path and the cloud lane of the speed duel.

## Network map (`GET /api/local/netmap`)
- This device in the middle; devices linked over the mesh TCP link around it, each edge labelled with the **measured
  round-trip time** (mesh PING/PONG). Colour: green < 5 ms, amber < 40 ms, red above.
- **Multi-hop:** every PING/PONG also carries the edges and node names this node knows (`metadata.topo`, `metadata.nodes`,
  with ages; entries expire after 60 s). So in A–B–C, A learns the B–C edge from B and draws C as "2 hops away".
  Only sent to nodes that announced the `topo` capability in HELLO.
- **Hops:** each journal record pushed/received over a link and each LIVE frame is logged as `{from, to, kind}`
  (kinds only — never contents) and animated as a moving dot.
- Devices seen over UDP discovery but not linked are listed separately (e.g. a different mesh key).

## X-ray (`GET /api/local/xray?since=`)
- Every TCP frame (`[4 B total_len][2 B header_len][JSON header][payload]`) and UDP datagram (discovery, walkie-talkie
  voice, speed test) this node sends/receives: direction, addresses, type, wire size, decoded header, hex of the frame head.
- **Privacy:** metadata keys such as token, session, mac, nonce, password, sdp, candidate, content and key are replaced by
  `‹hidden›`; payloads are never recorded (size only); the hex dump is built from the redacted header.
- **Loopback only:** in gateway mode other people's traffic passes through the node, so LAN clients get 403.
- Records are only built while the page polls (6 s window); packet/byte totals are always counted. Speed-test UDP
  bursts are sampled (1 record per 500 datagrams).

## Speed duel (`POST /api/local/speedtest`, `GET /api/local/speedtest/{id}`, Worker `/api/speed/{up,down}`)
| Lane | How | What it shows |
|---|---|---|
| Direct TCP | `SPEED_START` → N × 256 KB `SPEED_DATA` frames → `SPEED_END` over the authenticated mesh link; receiver times it and replies `SPEED_DONE` | reliable, ordered, 0 % loss |
| Direct UDP | `SPEED_START` over TCP, then a burst of 1200-byte datagrams (`NXS1` + test id + seq) to the peer's live UDP port; receiver counts arrivals, reordering, first→last time | raw speed + **packet loss** (no retransmission, no congestion control) |
| Cloud | the app uploads N bytes (≤ 10 MB) to the Worker and downloads N bytes back | what a normal messenger does: up + down through the internet |

- Only runs against devices announcing the `speed` capability (older apps never receive the new frame types).
- UDP datagrams are only counted from the IP that announced the test over the authenticated TCP link.
- Limits: TCP ≤ 64 MB, UDP ≤ 20 000 packets, cloud ≤ 10 MB per direction, 60 cloud tests per user per hour.
- "All at once" runs every lane together (they compete for the same Wi-Fi); the default runs them one after another.

Tests: `gateway/tests/test_netlab.py` (real sockets: 2-hop map via gossip, message hops without content, TCP+UDP duel,
old/unknown peer refused, stranger UDP ignored, X-ray hides the session token, API loopback-only).
