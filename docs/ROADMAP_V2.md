# NEXORA v2: what makes it special, and the build plan

## Why NEXORA (and not just WhatsApp + Wi-Fi)
"Every Wi-Fi has internet" isn't true, and even when it is, the internet is the wrong path for nearby people:

| Situation | Other apps | NEXORA |
|---|---|---|
| No internet: blackout, flood, flight, ship, remote village, exam hall, mobile data finished | nothing works | chat, files, games and calls keep working between nearby devices (one phone hotspot is enough, no SIM data used) |
| Same room/campus, internet *available* | every message and file goes to a server abroad and back | goes **directly** at Wi-Fi speed: a 2 GB video in seconds, 1–5 ms latency, zero mobile data |
| Privacy | your chats sit on someone's server | nearby chats never leave the room; messages end-to-end encrypted |
| Discovery | you need phone numbers or usernames | **People Near Me**: see who's around on the same network right now, with no account exchange |
| Real-time fun | games and voice go through servers (lag) | LAN games and walkie-talkie over **UDP** with millisecond latency |

That last row is also the university angle: it shows real TCP (reliable chat, files, game state) and real UDP (discovery, voice, fast game moves), with measured latency and loss.

## Features to build, in order
Each phase ships to the **website, Windows app and Android app** together. Features that need device-to-device networking show a "Get the app" prompt on the website.

### Phase 1: Fix + People Near Me
- [x] Stories: the composer was trapped inside the story strip by the glass/3D effects. Fixed for every pop-up.
- [ ] **People Near Me** (new menu item):
  - **LAN** (app): an animated radar of people on your Wi-Fi/hotspot (UDP discovery). They pop in when they connect; closer = faster link (measured RTT). Tap someone: chat, send file, play a game, wave, walkie-talkie.
  - **Cloud** (web + app): opt-in "show me to people nearby". Your location is rounded to about 1 km and hidden after 30 minutes. People nearby are shown by distance band (under 1 km, under 5 km, under 25 km); tap to view the profile, follow or message them.

### Phase 2: LAN games + walkie-talkie (the UDP/TCP showcase)
- Games between nearby devices: Tic-Tac-Toe and Connect Four (turns over TCP); a real-time **Pong / reaction duel over UDP** (sequence numbers, loss shown live); a quiz/trivia room for a whole classroom.
- **Walkie-talkie**: push-to-talk voice to one person or the whole network over UDP (jitter buffer, packet loss counter).
- **LAN rooms**: a shared room for everyone on this Wi-Fi (class, event, office), with an announcement board and quick polls.

### Phase 3: Chat upgrades (cloud + LAN)
- Emoji picker everywhere (chat, comments, stories, posts), sticker packs, GIF-style animated stickers.
- Reply, react, edit/delete, forward, pin, typing indicator, read receipts (already there), voice notes, photo/video messages, polls in chat, disappearing messages.
- Stories: photo stories with stickers/text/drawing, close-friends ring, replies into chat, story reactions.

### Phase 4: End-to-end encryption
- Each user gets an encryption key (X25519) per device; messages are encrypted in the app (AES-GCM via WebCrypto), and the server and gateway only see ciphertext.
- Safety numbers to verify a contact; a key-change warning. Works for cloud and LAN chats. (Group E2E: sender keys.)

### Phase 5: Friends map
- **Cloud:** a map of friends who share their location (friends-only, optional precise or about 1 km), on OpenStreetMap tiles.
- **LAN / offline:** a radar or compass view using the GPS of phones that share it over the LAN. It works with no internet; map tiles are cached when they were seen online.

### Phase 6: LinkBridge on Android
- Bundle `cryptography` and `psutil` (Chaquopy has Android builds): pairing, TLS links, chat, files.
- Folder sync uses polling instead of `watchdog`; internet connections use direct TCP or the relay (`aioquic` isn't available on Android).

## Honest limits
- Browsers can't open TCP/UDP sockets, so People Near Me (LAN), games, walkie-talkie and LinkBridge on the website show "Get the app".
- Android may pause the app in the background, so nearby features work best with the app open; a foreground service comes later.
- Phones can't be tested here on real hardware; every phase is tested on PC (same-host) and in the Android build.


## Status (2026-11-29)
**Done:**
- **Live channel:** instant, unstored events, carried over the LAN (mesh TCP `FrameType.LIVE`) or through the cloud relay (`/api/live/send` → inbox WebSocket).
- **Calls:** voice and video over WebRTC. On the LAN, signalling stays inside the network and media flows directly between the devices (no internet). Online it uses STUN and shows the path (direct or relayed).
- **Games:** Tic-Tac-Toe and Connect Four, over LAN TCP or the cloud.
- **Waves** 👋.
- **Walkie-talkie** over **UDP**: 8 kHz µ-law, 64 ms frames with sequence numbers; the receiver counts lost frames.
- **People Near Me:** a LAN radar plus cloud "around me"; each person has Call, Video, Games, Wave and Chat.
- **Chat:** emoji picker, sticker pack (big animated stickers), and 🔒 end-to-end encrypted DMs (ECDH P-256 → AES-256-GCM; keys stay on the device).
- **Friends map:** Leaflet/OpenStreetMap. Friends share their area through the cloud; people nearby share live GPS over the LAN.
- **Android:** LinkBridge enabled (Chaquopy `cryptography` + `psutil`; folder sync polls, no QUIC); mic, camera and location permissions for calls, walkie-talkie and the map.

**More ideas** (next, roughly by value):
1. **LAN file drop:** drag a file onto someone on the radar; it transfers at Wi-Fi speed (the TCP file transfer is already there).
2. **Classroom/event rooms:** one room for everyone on this Wi-Fi, with a host, live polls/quiz (Kahoot-style, UDP buzzers) and an announcement board.
3. **Shared whiteboard:** draw together in real time; strokes over UDP, snapshots over TCP.
4. **LAN screen share and "present to the room"** (WebRTC + the live channel).
5. **Group calls** (mesh WebRTC for up to 4 people) and **group walkie-talkie channels**.
6. **Offline emergency mode:** an SOS broadcast to everyone nearby with your GPS, and a check-in "I'm safe" board for disasters and blackouts.
7. **Nearby marketplace/lost & found** for the people around you.
8. **Music party:** listen to the same song in sync (play position sent over UDP).
9. **More games:** a real-time Pong/air-hockey over UDP showing live ping/loss, quiz battles, chess.
10. **Disappearing messages, message edit/delete/forward, voice notes, polls in chat.**
11. **E2E for groups** (sender keys) and safety-number verification screens.
12. **A background service on Android** so nearby messages and calls arrive with the app closed.
