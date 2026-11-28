# LinkBridge protocol (`lb/1`)

LinkBridge is NEXORA's computer-to-computer section. It has its own ports, tables, API and protocol, and NEXORA's broker protocol is unchanged.

## Ports
| Port | Proto | Use |
|---|---|---|
| 8768 | TCP | TLS 1.3 peer links (LAN, or direct over the internet when reachable) |
| 8769 | UDP | signed discovery: broadcast plus multicast `239.255.77.77`; PROBE/PROBE_ACK |
| ephemeral | UDP | per-attempt socket: STUN, hole punching, then QUIC on the **same** socket |

## Frames (TCP, QUIC stream and relay channel)
* The byte layout is the same as NEXORA's: `[4B total_len][2B header_len][JSON header][payload]`. The length structs and error classes are imported from `tcp/framing.py`.
* Each frame has its own JSON header: `{v:"lb/1", type, message_id, timestamp, session_id, sender_device_id, seq, payload_length, …}`.
* The link (TLS, QUIC or the E2E channel) provides integrity and authentication, so frames carry no extra MAC.
* Types: `HELLO PAIR_REQUEST PAIR_RESPONSE AUTH_CHALLENGE AUTH_RESPONSE HEARTBEAT CHAT_MESSAGE CHAT_ACK FILE_OFFER FILE_ACCEPT FILE_REJECT FILE_PAUSE FILE_RESUME FILE_START FILE_CHUNK FILE_ACK FILE_COMPLETE FILE_CANCEL SYNC_INDEX SYNC_PULL SYNC_PUSH CONNECTION_REQUEST CONNECTION_RESPONSE ERROR DISCONNECT`. The frontend mirrors them in `frontend/src/features/linkbridge/types.ts`.

## Handshake (every transport)
1. The client sends `HELLO{device_id, name, versions, nonce(32B), pub, via}` and the server answers with its own `HELLO`. Both sides pick the highest common version, or send `ERROR VERSION_UNSUPPORTED`.
2. `device_id` must equal `base32(SHA-256(pub)[:20])`, so an id is bound to its key.
3. **Pinning.** SHA-256 of the server's certificate (DER) must equal the paired device's stored certificate fingerprint. QUIC does the same check on the QUIC TLS certificate.
4. Each side sends `AUTH_RESPONSE{sig}` = Ed25519 over `"NEXORA-AUTH-v1" ‖ own_nonce ‖ peer_nonce ‖ server_cert_sha256`. The peer verifies it with the **stored** key.
5. Nonces are single-use (LRU cache), so a replayed HELLO is refused with `ERROR REPLAY`.
6. An unknown device that passes the key check may send only `PAIR_REQUEST`.

## Pairing
`PAIR_REQUEST{name, fingerprint, cert_sha256, peer_port, sas[, pair_token]}`.
* The SAS is 6 digits from `SHA-256("NEXORA-SAS|" + sorted fingerprints)`, so both screens show the same digits. The user approves on the receiver.
* A one-time `pair_token` (QR or code, valid 10 minutes) approves the request automatically.
* `PAIR_RESPONSE{ok}` follows, and both sides store each other in `lb_trusted_peers`.

## Discovery packets (UDP 8769)
`{t, v, device_id, name, fingerprint, pub, peer_port, udp_port, seq, ts, sig}`. The signature is Ed25519 over the canonical JSON (sorted keys, signature removed). A receiver drops a packet when:
* the signature is bad;
* the key doesn't match a trusted id;
* `|ts| skew > 30 s`;
* `seq` is not above the last one seen (duplicates and reordering);
* the device is blocked;
* the packet is malformed (it's counted).

## Messaging, transfers and sync
* **Chat.** `CHAT_MESSAGE{conversation{id,title,members}, created_at, attachment}` with the body as payload, answered by `CHAT_ACK{ref}`. Each recipient has its own delivery row, and the queue survives restarts.
* **Files.**
  * `FILE_OFFER` carries a JSON manifest. The receiver answers `FILE_ACCEPT{ids, have}` (`have` is its chunk set, for resume) or `FILE_REJECT`.
  * The sender streams `FILE_START`, then `FILE_CHUNK{id, idx, sha256}`. The receiver answers each chunk with `FILE_ACK{ok}`; `ok:false` means "resend it" (at most 3 times).
  * The sender ends with `FILE_COMPLETE{sha256}`. The receiver checks the whole-file hash and replies `FILE_ACK{complete}`.
  * `FILE_PAUSE`, `FILE_RESUME` and `FILE_CANCEL` work from either side.
* **Folder sync.** `SYNC_INDEX{folder_id, name, mode, entries[{rel_path,size,sha256,deleted,vv}]}`, then `SYNC_PULL{rel, as_rel}`, then `SYNC_PUSH` chunks (each with sha256 and vv).
* **Speed test.** `CONNECTION_REQUEST{kind:speed_data|speed_end}`, answered by `CONNECTION_RESPONSE{bytes, seconds}`.

## Internet path
* **Signaling.** A WebSocket to `/api/linkbridge/signal?pair=<idA>.<idB>` (sorted), served by the `LbSignalRoom` DO.
  * The DO sends a challenge. The gateway answers with `auth{device_id, pub, sig("NEXORA-SIGNAL-v1|pair|nonce"), trust{peer, sig("NEXORA-TRUST-v1|me|peer")}}`.
  * Signals are forwarded only when both sides are connected **and** each signed trust in the other.
* **Candidates.** `{kind:"cands", token, cands[{type:host|srflx, ip, port, priority}], peer_port, nat}`. The session id is the two tokens, sorted and joined.
* **Probes.** `{t:PROBE|PROBE_ACK, from, session, ts, sig}`, where sig = Ed25519 over `"NEXORA-PROBE-v1|" + canonical JSON`. A probe goes out every 200 ms for at most 8 s. The first valid ACK wins, and the side keeps answering for another second so the peer can finish too.
* **QUIC.** aioquic with ALPN `nexora/1` on the punched socket. The lower device id is the server. Frames go over one bidirectional stream.
* **Relay E2E.**
  * Each side sends an X25519 ephemeral key, then signs `"NEXORA-E2E-v1|" ‖ pair ‖ eph(lower id) ‖ eph(higher id)` with Ed25519. The peer verifies it with the pinned key.
  * HKDF-SHA256 derives two directional ChaCha20-Poly1305 keys.
  * Each record is `ctr(8B) ‖ AEAD`, with nonce `0^4 ‖ ctr`. A reused or decreasing counter is rejected.
