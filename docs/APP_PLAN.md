# NEXORA App — "works offline, zero setup" plan

## What the user experiences
1. Install the NEXORA app (Android or Windows). Open it and sign in, or just type a name if offline.
2. **Online:** everything works through the cloud, as it does today (chats, feed, communities, …).
3. **Internet drops:** nothing to do. The app switches by itself:
   - people on the same Wi-Fi or hotspot appear under **Nearby**;
   - chats, group chats, files, read receipts and presence keep working **device to device**;
   - messages for people who aren't around wait on your phone and are delivered when they appear;
   - posts and messages written offline sync to the cloud automatically when the internet returns (exactly once).
4. No gateway, QR codes, settings files or keys to type in.

## How (the networking part — the point of the project)
Every app contains a small **node** (what the gateway does today, but built in):
| Job | Protocol | Detail |
|---|---|---|
| Find people nearby | **UDP broadcast** :8767 | Each node announces itself (node id, user id, name, TCP port) every few seconds. Silence for 45 s → gone. |
| Talk to them | **TCP** :8766 | A direct link per pair of nodes, using the same framed protocol (length + JSON header + payload), with ACKs and keepalive. |
| Not reachable right now | store-and-forward | The sender's node keeps the message and delivers it when the recipient's announcement is heard again. Dedup by message id. |
| Internet back | HTTPS | The node's offline queue syncs to the cloud (the existing `/api/sync`). |
| Trust | signed hello | Each node has a keypair. Peers verify the hello signature, and an account signed in online is bound to its key. No shared password for the user to type. |

Privacy change compared with the gateway mesh: messages travel **only between the conversation members' devices**, not through everybody's phone.

## Build approach (reuse almost everything)
* **UI:** the existing React app, packaged with **Capacitor** for Android and as a desktop window for Windows. Nothing is redesigned.
* **Node:**
  * **Windows:** the existing Python node, made device-local (one user, no pairing) and bundled in the app.
  * **Android:** a native **Kotlin** node implementing the same UDP/TCP protocol, so Android and Windows devices talk to each other.
* **Online:** the existing Cloudflare backend, unchanged.

## Phases
1. **Node v2:** peer-to-peer mode in the Python node (UDP presence of people, direct TCP to members, store-and-forward, signed hellos). Tests with real sockets.
2. **Windows app:** one installer/exe that opens the app window with the node built in. Zero setup.
3. **Android app:** Capacitor APK plus a Kotlin node. Test on a real phone or emulator, and Android ↔ Windows interop.
4. **Auto-switch UI:** a "Nearby" section, an offline banner, and an offline queue → cloud sync.

## Needs / limits
* Android build tools (JDK + Android SDK, several GB) on this PC, plus a phone over USB or an emulator for testing.
* Everyone must share one Wi-Fi or a phone hotspot. The Wi-Fi doesn't need internet. Some public/campus Wi-Fi blocks device-to-device traffic, but a hotspot always works.
* iPhone isn't included (it needs a Mac and an Apple developer account).

## Status (2026-11-28)
* **Phase 1 done: peer mode in the node.** `NEXORA_MODE=peer` (now the default in the app's `.env`):
  * built-in mesh key, so there's no setup; nearby apps link automatically over UDP discovery + TCP;
  * each HELLO lists the node's home users;
  * records are pushed, and catch-up served, **only to nodes hosting a conversation member**; the user directory is shared;
  * nothing is relayed through third parties, and presence isn't relayed;
  * the HTTP API binds `127.0.0.1`, while TCP 8766 and UDP 8767 listen on the network; no pairing.
  * Test: `test_peer_mode_only_members_get_messages` (3 real nodes; the non-member gets nothing). The full suite (53 tests) passes.
* **Phase 2 done: Windows app.** `release/windows/NEXORA.exe`. Double-click it and it opens its own app window (Edge/Chrome `--app`) on `http://127.0.0.1:8765`. Smoke-tested: mode=peer, the UI is served, 8765 is bound to loopback and 8766 to 0.0.0.0.
* ~~Phase 3 blocked~~ → see the update below. Original note: The Python node depends on FastAPI → pydantic v2 → `pydantic-core` (Rust), and there is **no Android build** of it (checked the Chaquopy index and PyPI). The Android SDK, JDK 17 and Gradle 8.7 are installed in `%USERPROFILE%
exora-tools`. Ways forward:
  1. **Recommended:** port the node's HTTP layer from FastAPI to Starlette (pure Python), and swap pydantic for a small pure-Python shim (only `models.py`, `config.py` and request bodies use it). Then Chaquopy runs the same node: an Android app with a WebView on `127.0.0.1:8765`, a foreground service and a MulticastLock.
  2. A native Kotlin node speaking the same TCP/UDP protocol (more work, but a smaller APK).
  3. Cross-compile pydantic-core with Rust + the Android NDK (fragile).

### Update: Phase 3 built (Android APK)
* `android/shims/`: pure-Python stand-ins for `pydantic`, `pydantic_settings` and `fastapi` (on Starlette), covering only what the node uses. **All 53 gateway tests pass against the shims** (`PYTHONPATH=../android/shims`).
* `android/app/`: a Gradle project. Chaquopy (Python 3.12) runs `android_main.py`, which starts the node in peer mode (uvicorn h11/wsproto on 127.0.0.1:8765). A Java `MainActivity` holds a **MulticastLock** (for UDP broadcast), copies the web app out of the assets, and shows it in a WebView. The libraries are vendored pure Python; no pip at build time.
* `release/android/NEXORA.apk` (38 MB, arm64 + x86_64). Rebuild it with `bash android/build-apk.sh`.
* Verified: the APK compiles. Its exact Python bundle was run on desktop with `-S` (no site-packages): mode=peer, UDP running, UI 200, session created, WebSocket ready.
* **Not verified:** running on a real phone, and phone ↔ PC discovery on real Wi-Fi.
* Known limits: no foreground service yet, so Android may kill the node when the app is in the background for long; no 32-bit ARM build (Chaquopy has no Python 3.12 for armeabi-v7a).
