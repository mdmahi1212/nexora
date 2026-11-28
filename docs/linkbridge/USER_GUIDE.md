# LinkBridge user guide

LinkBridge connects **your computers directly**: chat, send files and folders, and keep folders in sync. On the same Wi-Fi it needs no internet; across networks it connects directly when it can and through an encrypted relay when it can't.

1. **Open it.** Start NEXORA on each computer and click **LinkBridge** in the menu (`http://localhost:8765/linkbridge`). Allow NEXORA on *Private networks* when Windows Firewall asks.
2. **Pair.**
   - Under **Devices**, the other computer appears automatically. Click **Pair**.
   - Both screens show a 6-digit code. If the codes match, click **approve** on the other computer.
   - No discovery? Use **Connect by IP**, or **Show my code / QR** on one computer and **Pair with a code** on the other.
3. **Messages.** Start a conversation with one or more paired computers. Each message shows *queued / sent / delivered* for every recipient. Messages to an offline computer go out when it comes back.
4. **File Transfer.**
   - Drop files or folders, pick files or a folder, or type a path.
   - The receiver accepts or rejects, and can choose where to save.
   - You can pause, resume, cancel and retry. Interrupted transfers continue where they stopped.
5. **Folder Sync.**
   - Choose a folder, a device and a mode: **two-way**, or **send only** (the other side gets a read-only copy).
   - If the same file was changed on both computers, both versions are kept as `name (conflict from <device> <date>).ext`. Choose *Keep mine*, *Use theirs* or *Keep both*.
   - Previous versions are in `.nexora/versions`.
6. **Network.** Shows the path to each device (LAN, QUIC direct or **Relayed**), latency, packet loss, a throughput test, a NAT check, the default gateway and relay usage. **Connect via internet** tries signaling, STUN, hole punching and QUIC, then the relay, and shows each step's result.
7. **Activity.** A log of pairing, trust changes, connections, transfers and sync, with CSV export.
8. **Settings.** Device name, discovery and ports, where received files go, the bandwidth limit, relay mode, notifications, and **regenerate identity** (un-pairs everyone).

Turn LinkBridge off with `NEXORA_LINKBRIDGE_ENABLED=false` in the `.env` next to `NEXORA.exe`.
