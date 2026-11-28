# LinkBridge networking

## Connection order
1. **LAN.** Signed UDP discovery on 8769 (broadcast plus multicast on every private interface), then a TLS 1.3 TCP link on 8768. Manual IP works when discovery can't (other subnets, multicast blocked).
2. **Internet** (when the peer isn't on this LAN and `NEXORA_LINKBRIDGE_SIGNAL_URL` is set; it defaults to the NEXORA cloud Worker):
   1. connect to signaling and wait until the peer is online and the trust is mutual;
   2. STUN against `stun.cloudflare.com:3478` and `stun.l.google.com:19302` **from the punch socket**. If the mapped ports differ, the NAT is classified "endpoint-dependent (symmetric-like)" and the app warns that hole punching will likely fail;
   3. exchange candidates (host > srflx);
   4. punch UDP with signed PROBEs every 200 ms for up to 8 s. The first valid PROBE_ACK wins;
   5. run QUIC on the **same** socket, with the certificate pinned;
   6. in parallel, attempt direct TCP to each candidate (3 s timeout);
   7. if neither works, use the relay: the Cloudflare Worker relay (chat and files up to 25 MB per session) or the self-hosted relay (big files). Both are E2E encrypted;
   8. if the relay fails too, the state is `FAILED` with the reason from every step (shown on LinkBridge → Network).
3. **Back on the LAN.** If the peer is seen by LAN discovery twice in a row while connected over QUIC or the relay, the app moves the link to LAN TLS. Path preference: LAN TLS > QUIC > internet TCP > relay.

State machine: `DISCOVERING → AVAILABLE → NEGOTIATING → CONNECTING → CONNECTED_DIRECT_TCP | CONNECTED_DIRECT_QUIC | CONNECTED_RELAY → RECONNECTING → FAILED | OFFLINE`.
* A heartbeat runs every 10 s. Three misses move the link to RECONNECTING.
* Reconnects back off exponentially from 1 s to 60 s, with jitter.

## Error classes
`NO_ROUTE`, `REFUSED`, `TIMEOUT`, `FIREWALL_SUSPECTED` (UDP works but TCP doesn't, or the reverse), `NAT_TRAVERSAL_FAILED`, `PEER_OFFLINE`, `RELAY_UNAVAILABLE`, `SIGNALING_UNAVAILABLE`, plus the handshake codes `PIN_MISMATCH`, `BLOCKED`, `BAD_SIGNATURE`, `REPLAY`, `VERSION_UNSUPPORTED`.

## Measured numbers
All on one Windows 11 PC, loopback and Wi-Fi interface, two agents. These are **same-host** numbers:

| What | How | Result |
|---|---|---|
| UDP probe RTT | signed PROBE → PROBE_ACK, via the Network page | 1.9 ms |
| Packet loss | 50 sequenced probes at 20 ms intervals | 0 % (50/50), RTT 1.65 / 1.96 / 2.42 ms |
| TCP connect | `open_connection` to the peer port | 0.46 ms |
| 200 MB file over LAN TLS | pause → receiver killed → restart → resume, hashes match | ~9 s for the whole test, including hashing |
| STUN (real server) | Binding Request to stun.cloudflare.com from this PC | public mapping returned (the IP isn't recorded here) |
| Signaling → QUIC | two agents via `wrangler dev`, loopback candidates | CONNECTED_DIRECT_QUIC |
| Worker relay | probes dropped + no TCP, via `wrangler dev` | CONNECTED_RELAY; message and a 2 MB file delivered |

Same-host tests prove the protocol logic, **not** real-world NAT traversal.

## Manual two-computer checklist (fill in only with results really observed)
| Step | Result |
|---|---|
| Discovery on the same Wi-Fi | not yet run |
| Pairing (SAS matches on both screens) | not yet run |
| Chat both ways | not yet run |
| File + resume after unplugging Wi-Fi | not yet run |
| Folder sync conflict | not yet run |
| Laptop B on a phone hotspot (different network): NAT types A / B | not yet run |
| Result: direct QUIC / direct TCP / relay / failed | not yet run |

## Limitations
* STUN doesn't guarantee traversal. Symmetric NAT, carrier-grade NAT and networks that block UDP (common on campus Wi-Fi) fall back to the relay.
* TCP hole punching isn't attempted. Direct TCP works only when a port is reachable.
* The Worker relay is limited by free-tier limits (64 KB messages, 25 MB per session, 200 MB per device per day). Use the self-hosted relay for big files.
* Browsers can't open raw sockets, so LinkBridge works only on the computer running the NEXORA gateway (`localhost`). It isn't available on phones (the Android app has it turned off) or on the website.
* Signaling and relay need the cloud Worker. LAN LinkBridge works with no internet and no cloud.
