"""Live channel: instant, NOT stored messages between people (calls signalling, games, waves, locations)
and walkie-talkie voice.

* Control messages (JSON) go browser → gateway WebSocket → (same gateway: straight to the other browser)
  or → mesh TCP link (FrameType.LIVE) → the other device's gateway → its browser.
* Voice goes over **UDP** between devices: 20 ms µ-law frames with a sequence number, so loss/reordering are
  visible (stats per sender). Only datagrams from hosts we hold an authenticated mesh link with are accepted.
"""
from __future__ import annotations

import asyncio
import json
import logging
import socket
import struct
import time
import uuid
from collections import defaultdict

from .models import FrameType
from .netlab import capture

log = logging.getLogger("nexora.live")
VOICE_MAGIC = b"NXV1"
MAX_JSON = 64 * 1024


class _Udp(asyncio.DatagramProtocol):
    def __init__(self, hub: "LiveHub"):
        self.hub = hub

    def datagram_received(self, data: bytes, addr) -> None:
        self.hub._on_udp(data, addr)


class LiveHub:
    def __init__(self, mesh, udp_port: int = 8770):
        self.mesh = mesh
        self.sockets: dict[str, set] = defaultdict(set)  # user id -> websockets on THIS gateway
        self.udp_port = udp_port
        self.transport: asyncio.DatagramTransport | None = None
        self.stats: dict[str, dict] = {}  # sender user id -> {received, lost, last_seq, last_at}
        self.sent_frames = 0
        self.speed = None  # netlab.SpeedTests: speed-duel datagrams share this UDP port

    async def start(self) -> None:
        loop = asyncio.get_running_loop()
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind(("0.0.0.0", self.udp_port))
        self.udp_port = s.getsockname()[1]
        s.setblocking(False)
        self.transport, _ = await loop.create_datagram_endpoint(lambda: _Udp(self), sock=s)

    def stop(self) -> None:
        if self.transport:
            self.transport.close()

    # ---------------------------------------------------------------- browsers
    def attach(self, uid: str, ws) -> None:
        self.sockets[uid].add(ws)

    def detach(self, uid: str, ws) -> None:
        self.sockets[uid].discard(ws)
        if not self.sockets[uid]:
            self.sockets.pop(uid, None)

    async def _push_local(self, uid: str, msg: dict | bytes) -> int:
        n = 0
        for ws in list(self.sockets.get(uid, ())):
            try:
                if isinstance(msg, bytes):
                    await ws.send_bytes(msg)
                else:
                    await ws.send_text(json.dumps(msg))
                n += 1
            except Exception:  # noqa: BLE001
                self.detach(uid, ws)
        return n

    async def send(self, sender: dict, to: str, kind: str, data) -> int:
        """Deliver a control message to user `to` ('*' = everyone nearby). Returns how many endpoints got it."""
        msg = {"from": {"id": sender["id"], "display_name": sender.get("display_name")}, "to": to, "kind": str(kind)[:40], "data": data, "at": int(time.time() * 1000), "via": "lan"}
        n = 0
        targets = [u for u in self.sockets if u != sender["id"]] if to == "*" else [to]
        for uid in targets:
            n += await self._push_local(uid, msg)
        body = json.dumps(msg).encode()
        for link in list(self.mesh.links.values()):
            if to == "*" or to in link.users:
                if await self.mesh._send(link, FrameType.LIVE, body):
                    n += 1
        return n

    async def on_mesh_frame(self, link, payload: bytes) -> None:
        try:
            msg = json.loads(payload)
        except ValueError:
            return
        if len(payload) > MAX_JSON or not isinstance(msg, dict):
            return
        msg["from_device"] = link.name
        to = msg.get("to")
        targets = [u for u in self.sockets if u != (msg.get("from") or {}).get("id")] if to == "*" else [to]
        for uid in targets:
            await self._push_local(uid, msg)

    # ---------------------------------------------------------------- walkie-talkie (UDP)
    def _peer_addrs(self, to: str) -> list[tuple[str, int]]:
        out = []
        for link in list(self.mesh.links.values()):
            port = getattr(link, "live_udp", None)
            if port and (to == "*" or to in link.users):
                out.append((link.addr.rsplit(":", 1)[0], int(port)))
        return out

    async def voice_from_browser(self, sender_id: str, to: str, frame: bytes) -> None:
        """frame = [u32 seq][µ-law audio]; fan out to local listeners and over UDP to nearby devices."""
        if len(frame) < 5 or len(frame) > 2000:
            return
        sid = uuid.UUID(sender_id).bytes
        out = sid + frame
        for uid in (u for u in list(self.sockets) if u != sender_id and (to == "*" or u == to)):
            await self._push_local(uid, out)
        if self.transport:
            dgram = VOICE_MAGIC + (b"*" if to == "*" else b"1") + out + (b"" if to == "*" else uuid.UUID(to).bytes)
            for addr in self._peer_addrs(to):
                self.transport.sendto(dgram, addr)
                self.sent_frames += 1
                capture.udp("out", f":{self.udp_port}", f"{addr[0]}:{addr[1]}", "VOICE", len(dgram), {"seq": int.from_bytes(frame[:4], "big"), "to": "everyone" if to == "*" else "one person", "codec": "G.711 µ-law 8 kHz"}, dgram[:30], channel="walkie")

    def _on_udp(self, data: bytes, addr) -> None:
        if self.speed and self.speed.on_udp(data, addr):
            return
        if not data.startswith(VOICE_MAGIC) or len(data) < 4 + 1 + 16 + 4 + 1:
            return
        if not any(addr[0] == link.addr.rsplit(":", 1)[0] for link in self.mesh.links.values()):
            return  # only from devices we hold an authenticated mesh link with
        scope = data[4:5]
        body = data[5:]
        target = None
        if scope == b"1":
            body, target = body[:-16], str(uuid.UUID(bytes=body[-16:]))
        sender = str(uuid.UUID(bytes=body[:16]))
        (seq,) = struct.unpack(">I", body[16:20])
        st = self.stats.setdefault(sender, {"received": 0, "lost": 0, "last_seq": None, "last_at": 0})
        if st["last_seq"] is not None and seq > st["last_seq"] + 1:
            st["lost"] += seq - st["last_seq"] - 1
        if st["last_seq"] is None or seq > st["last_seq"]:
            st["last_seq"] = seq
        st["received"] += 1
        capture.udp("in", f":{self.udp_port}", f"{addr[0]}:{addr[1]}", "VOICE", len(data), {"seq": seq, "lost_so_far": st["lost"], "codec": "G.711 µ-law 8 kHz"}, data[:30], channel="walkie")
        st["last_at"] = int(time.time() * 1000)
        for uid in list(self.sockets):
            if uid != sender and (target is None or uid == target):
                asyncio.ensure_future(self._push_local(uid, body))
