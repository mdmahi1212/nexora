# 20-step demo script (≈10 minutes)

Setup: the gateway PC plus one phone on the same Wi-Fi. A second laptop or browser profile helps. The gateway `.env` has
`NEXORA_LOG_LEVEL=DEBUG` and `NEXORA_CLOUD_API_URL` pointing at the Worker. Keep the gateway terminal visible.

1. **Start the gateway.** `cd gateway; .venv\Scripts\python -m app.main`. Point out the startup lines:
   `TCP broker listening on 0.0.0.0:8766`, `UDP discovery on 0.0.0.0:8767`, `ready — open http://192.168.x.x:8765`,
   and the pairing QR printed in the terminal.
2. **Prove the ports are real** (second PowerShell):
   ```powershell
   Get-NetTCPConnection -LocalPort 8765,8766 -State Listen | Select LocalAddress,LocalPort,OwningProcess
   Get-NetUDPEndpoint -LocalPort 8767 | Select LocalAddress,LocalPort,OwningProcess
   ```
   Expected: `0.0.0.0 8765/8766 Listen` and `0.0.0.0 8767`, all owned by the same Python PID.
3. On the gateway PC, open `http://localhost:8765` and **sign in** with cloud account A.
4. **Pair the phone.** Go to Settings → "Show pairing QR" (or open `http://localhost:8765/pair`) and scan it with the phone camera.
   The phone opens `http://192.168.x.x:8765/#pair=…`. Sign in with account B. Show Settings → Devices on the phone.
5. Open **Diagnostics** and point out the **UDP event stream**: `UDP → HEARTBEAT broadcast 255.255.255.255` every 10 s.
6. Click **Test UDP**. With one gateway: "DISCOVER broadcast … no other gateway answered". With a second gateway on another
   PC: `DISCOVER → 1 ANNOUNCE: Gateway-B@192.168.x.y (0.5 ms)`.
7. Click **Test TCP**: a new socket `127.0.0.1:5xxxx → 127.0.0.1:8766`, PING/PONG ≈0.4 ms.
8. A starts a chat with B (New chat → Cloud → search B). The chat list shows **HYBRID**, and the header badge shows **LOCAL · TCP**.
9. **Send a message over TCP.** In the gateway terminal, show the frames:
   `TCP ← CHAT_SEND … → CHAT_ACK … → CHAT_DELIVER … ← CHAT_ACK`. The phone shows it instantly with a `TCP` tag.
10. **Show the SQLite row** (PowerShell, from `gateway\`):
    ```powershell
    .venv\Scripts\python -c "import sqlite3;print(sqlite3.connect('data/nexora.db').execute('select content,transport,delivery_status,sync_status from messages order by created_at desc limit 3').fetchall())"
    ```
11. **Send a file over TCP.** Paperclip → pick a file (tens of MB is fine). Show the progress bar "TCP xx%", then "sent ✓ SHA-256 verified".
    The terminal shows a stream of `TCP ← FILE_CHUNK`, and Diagnostics shows `FILE_COMPLETE …: SHA-256 verified`.
12. On the phone, tap download. The browser re-checks the SHA-256 before saving.
13. **Cut the internet** (unplug the uplink / disable the router's WAN, *not* the Wi-Fi). Diagnostics shows Cloud API: DOWN after
    2 failed checks (hysteresis). The badge stays **LOCAL · TCP** because both people are on the LAN.
14. Send "sent while offline". It goes over TCP. The bubble shows the cloud-upload icon, meaning *waiting to sync*.
15. Run the SQLite command from step 10 again: `('sent while offline', 'LOCAL', …, 'PENDING_SYNC')`.
16. **Optional: full outage.** Stop the gateway (Ctrl+C) and send from the laptop. The badge shows **OFFLINE · 1 queued** and the bubble says "queued".
    Start the gateway again. The outbox flushes over TCP automatically (badge back to LOCAL · TCP).
17. **Restore the internet.** Within about 30 s (or click **Test sync**), the gateway pushes the queue. Diagnostics shows
    `pushed N → cloud (N ok, 0 rejected)`, and the bubbles lose the sync icon.
18. **Prove there are no duplicates:**
    ```powershell
    cd cloud
    npx wrangler d1 execute nexora --remote --command "SELECT content, COUNT(*) AS copies FROM messages GROUP BY id ORDER BY created_at DESC LIMIT 5"
    ```
    Every row shows `copies = 1`, even for messages that travelled over both LAN and cloud.
19. **Cloud fallback.** Take the phone off Wi-Fi (mobile data) and open https://nexora-beta-dun.vercel.app, signed in as B. A's badge
    switches to **CLOUD** (B is no longer on the gateway). Messages arrive in real time through the Durable Object.
    Click **Test realtime**: DO WebSocket ping/pong in ms.
20. **Revoke the phone.** Settings → Devices → trash icon. The terminal shows `#N closed: device revoked`, and the phone's local
    session stops working immediately.

## Offline mesh demo (two laptops, internet unplugged)
1. On both laptops set the same `NEXORA_MESH_KEY` in `gateway\.env` and start the gateway. Within about 3 s the terminals log `mesh link up: <other gateway>`, after UDP discovery and the TCP handshake.
2. Diagnostics → **Offline mesh** card: 1 linked gateway. **Test mesh** shows the TCP RTT and records ↓/↑.
3. Alice opens laptop A's URL and Bob opens laptop B's. In New chat → This network, Bob appears on A marked *via mesh*.
4. Alice sends a message. Bob gets it instantly, and the event stream on A shows `relay`/`link_up`.
5. Bob closes the app. Alice sends 3 messages. Bob reopens, and all 3 arrive in order (store-and-forward).
6. Unplug laptop B's Wi-Fi and send from A. Plug it back in: the link comes back and B catches up from A's journal (`catch_up` event).
7. Optional third laptop C linked only to B (`NEXORA_MESH_PEERS`): A → C still works through B (multi-hop).
Scripted version: `gateway\.venv\Scripts\python scripts\mesh-demo.py http://<A>:8765 http://<B>:8765`.

Reset between runs: stop the gateway, delete `gateway\data\nexora.db*`, and restart it.

## LinkBridge demo (two laptops)
1. Open **LinkBridge** on both laptops. Under Devices, each sees the other; the Network page shows the interface used.
2. Click **Pair** on laptop A. Both show the same 6 digits; approve on B. Both now show **LAN · TLS**. Optionally show Wireshark on port 8768: a TLS handshake, no plaintext.
3. **Messages:** chat both ways and point out *delivered* per recipient. Unplug B's Wi-Fi, send a message (*queued*), reconnect it (*delivered*).
4. **File Transfer:** drop a large file, pause it, close NEXORA on B, start it again, resume. It continues from where it stopped, and the SHA-256 matches.
5. **Folder Sync:** sync a folder two-way. Edit the same file on both laptops while sync is paused, then resume: a conflict copy appears, and nothing is overwritten.
6. **Internet:** put laptop B on a phone hotspot, then click Network → **Connect via internet**. Show the steps (signaling, STUN with the NAT type, hole punch, QUIC) or the **Relayed** label, honestly, whichever happened.
7. **Network page:** latency, 50-probe packet loss, the 10 s throughput test and the path diagram.
