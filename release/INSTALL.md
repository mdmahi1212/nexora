# Installing NEXORA

**One design everywhere:** the website, `NEXORA.exe`, `NEXORA.apk` and the Termux kit ship the *identical* web build
(same hashed files), so every place looks and behaves the same.

## NEW: the NEXORA app (zero setup) — `windows/NEXORA.exe`
Put it in its own folder and double-click it. The app window opens. Sign in when online, or just type a name when offline.
Everyone else on the same Wi-Fi or hotspot who runs the app appears automatically, and chats go device to device with
**no internet, no gateway, no keys**. Allow it on **Private networks** when Windows Firewall asks.
**Choose how to connect** with the switch in the menu (bottom-left on PC, ☰ on phones):
**Auto** uses the internet when it's there and nearby devices when it isn't · **Online** uses the internet (cloud) only ·
**Offline** uses nearby devices only (same Wi-Fi or hotspot, no internet used). Messages that can't go out in the chosen mode wait and are sent when it allows.
(Advanced: `NEXORA_MODE=gateway` in `.env` brings back the old shared-hub mode below.) 
**LinkBridge (PC ↔ PC):** in the app menu → *LinkBridge*: pair your computers (6-digit code), chat, send files/folders,
sync folders — over the LAN, or across the internet (direct QUIC, else an encrypted relay). Allow TCP 8768 / UDP 8769 on Private
networks. Guide: `docs/linkbridge/USER_GUIDE.md`.

**Android: `android/NEXORA.apk`** (Android 7+, 64-bit phones). Copy it to the phone, open it and allow "install unknown apps".
It runs the same node on the phone: nearby NEXORA phones and PCs link automatically, with no internet needed. Keep the app open,
or in the background (Back = minimise), so nearby messages can arrive. *Status: the APK builds and its Python bundle was
run and tested on a PC; it has **not been run on a real phone yet**.*

---

**Only the gateway device needs this.** Everyone else just opens a browser:
- On the same Wi-Fi (works with **no internet**): open `http://<gateway-IP>:8765`, or scan the QR the gateway prints.
- Anywhere with internet: https://nexora-beta-dun.vercel.app

## Windows as a shared gateway — the same `windows/NEXORA.exe`
Set `NEXORA_MODE=gateway` and `NEXORA_REQUIRE_PAIRING=true` in the `.env` next to the exe (created on first run), then restart it.
1. Copy `NEXORA.exe` into its own folder, e.g. `C:\NEXORA\`.
2. Double-click it. Windows SmartScreen may warn about an unsigned app: choose **More info → Run anyway**.
3. When Windows Firewall asks, tick **Private networks** and click **Allow**. Without this, phones can't connect.
4. A console window shows the LAN address (`http://192.168.x.x:8765`), a pairing **QR** and an 8-character code. Your browser opens the app.
5. Phones on the same Wi-Fi scan the QR. Close the window to stop the gateway.

The first run creates `.env` (settings) and `data\` (messages) next to the exe. To link several gateways into an **offline mesh**, open `.env`, set the same `NEXORA_MESH_KEY=some-long-secret` on every gateway, and restart.

## Android gateway — `android/` (Termux)
Use this when a **phone is the hotspot**: the phone shares Wi-Fi and runs the gateway, so no router or internet is needed.
1. Install **Termux** from F-Droid (https://f-droid.org/packages/com.termux/). The Play Store version is outdated.
2. Copy the `android` folder to the phone (e.g. into Downloads). In Termux, run `termux-setup-storage` once and allow access.
3. Install it once. This takes 5–15 minutes the first time and needs internet only for this step:
   ```
   cd ~/storage/downloads/android
   bash install.sh
   ```
4. Start it whenever you need it: `~/nexora/run.sh`. It prints the URL and QR, and the phone stays awake while it runs.
5. Turn on **Hotspot**. Other phones join it, then open the printed URL or scan the QR.
6. For the mesh, edit `~/nexora/.env` (`NEXORA_MESH_KEY=…`) and restart.

Status: the Android kit's contents were tested by running them from a clean folder on Windows (the web app is served, TCP is listening, UDP is running). They **have not been run on a real Android device yet**. If `install.sh` fails on `pydantic`, run `pkg install rust` and run the script again.

## Ports
| Port | Protocol | Use |
|---|---|---|
| 8765 | TCP (HTTP/WebSocket) | the web app + the API for phones |
| 8766 | TCP | message broker + gateway-to-gateway mesh links |
| 8767 | UDP | gateway discovery (broadcast) |
