# Offline mesh — TCP + UDP communication without internet

## The problem it solves
NEXORA's offline mode should work even when the internet is gone: during an outage or disaster, in a basement lab, on a field trip, or on a campus whose uplink is down. Before the mesh, one gateway served one Wi-Fi network only, and a message reached someone only if their device was connected at that moment.

The mesh fixes both:
1. **Several gateways become one network.** Gateways find each other over **UDP** and link up over **authenticated TCP**. A message sent on gateway A reaches a person whose phone is on gateway B, and it keeps hopping (A→B→C) when A and C can't see each other directly, for example on different subnets or floors.
2. **Store-and-forward.** If a gateway or a device is offline, its messages wait in SQLite. They are delivered when it comes back, exactly once, and in order.

## Roles of the protocols
| Layer | Protocol | Job |
|---|---|---|
| Discovery | **UDP** broadcast `:8767` | `DISCOVER/ANNOUNCE/HEARTBEAT/GOODBYE` carry `gateway_id`, the TCP port and a **mesh fingerprint** (first 16 hex of `SHA-256(mesh key)`, never the key itself). Peers with the same fingerprint are candidates for a link. Missing heartbeats → the peer expires after 45 s. |
| Transport | **TCP** `:8766` (same framed protocol as phones) | One long-lived link per gateway pair. The gateway with the smaller `gateway_id` dials, so there are never two links for one pair. Keepalive `PING/PONG` every 15 s; reconnects with backoff from 1 s up to 30 s. |
| Static peers | TCP to `NEXORA_MESH_PEERS=host:port,…` | For routed networks where UDP broadcast doesn't cross subnets. |

## Link handshake (mutual authentication, the key never goes on the wire)
```
dialer  → HELLO {role:gateway, gateway_id, name, nonce_c}
server  → HELLO {role:gateway, gateway_id, name, nonce_s, mac = HMAC(key, "srv"|nonce_c|server_id)}
dialer  checks mac → AUTH {gateway_id, mac = HMAC(key, "cli"|nonce_s|dialer_id)}
server  checks mac → AUTH {ok:true}       (wrong key → CHAT_ERROR + close)
both    → SYNC_REQUEST {since: last journal seq received from this peer}
```

## Replication = journal + anti-entropy + flooding with dedup
* Every gateway keeps an append-only **journal** (`mesh_journal`) of `user`, `conversation`, `message` and `receipt` records. Each record has a globally unique identity `(origin_gateway, origin_seq)`.
* **Live push:** a new record goes to every link at once as `SYNC_RESPONSE`.
* **Catch-up:** after a reconnect, a peer sends `SYNC_REQUEST {since}` and gets every record after `since`, in batches.
* **Multi-hop:** a gateway that receives a record it hasn't seen applies it, appends it to its own journal and forwards it to its other links. Records it has already seen are ignored. This stops loops and makes delivery exactly-once.
* Applying records is idempotent (`messages.id` primary key, upserts), so replays are harmless.

## Delivery to people
* **Online on any gateway:** the receiving gateway pushes `CHAT_DELIVER` to the person's devices. Their `CHAT_ACK DELIVERED/READ` becomes a `receipt` record that travels back, and the sender sees ✓✓ even across gateways.
* **Offline device (store-and-forward):** when a device authenticates, the gateway sends the person's undelivered messages from the last 7 days. The person's own messages go to their other devices too.
* **Presence across the mesh:** `DEVICE_JOIN/LEAVE` events are relayed over links, so the app's route badge shows `LOCAL · TCP` for people on other gateways as well.

## Security model
The mesh key (`NEXORA_MESH_KEY`) is a shared secret for trusted gateways, like a Wi-Fi password. Records are stored on every gateway in the mesh. That's what makes multi-hop store-and-forward possible, and it means **messages aren't end-to-end encrypted** from gateway operators. With no mesh key set, the mesh is off and a gateway works alone, as before.

## Try it (two laptops, no internet)
```powershell
# on both laptops, gateway\.env:
NEXORA_MESH_KEY=pick-a-long-shared-secret
# optional across subnets: NEXORA_MESH_PEERS=192.168.20.15:8766
.venv\Scripts\python -m app.main
```
Diagnostics → **Mesh** lists the links (RTT, records in/out). **Test mesh** pings every link over TCP.
