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
