"""Real UDP LAN discovery (SOCK_DGRAM + SO_BROADCAST) on port 8767.

Packets are JSON, contain no secrets:
  {protocol:"NEXORA_DISCOVERY", version:1, type: DISCOVER|ANNOUNCE|HEARTBEAT|GOODBYE,
   gateway_id, gateway_name, http_port, tcp_port, udp_port, timestamp}

DISCOVER is answered with a unicast ANNOUNCE. HEARTBEAT every `heartbeat` s, peers expire
after `timeout` s without a packet. Own packets are ignored by gateway_id.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import socket
import time
from collections import OrderedDict
from dataclasses import asdict, dataclass
from typing import Any

from ..diagnostics import EventLog
from ..models import now_ms
from ..netlab import capture

log = logging.getLogger("nexora.udp")
PROTOCOL = "NEXORA_DISCOVERY"
TYPES = {"DISCOVER", "ANNOUNCE", "HEARTBEAT", "GOODBYE"}


@dataclass
class Peer:
    gateway_id: str
    gateway_name: str
    ip: str
    http_port: int
    tcp_port: int
    udp_port: int
    first_seen: float
    last_seen: float
    mesh: str | None = None  # mesh fingerprint (hash of the shared key — never the key)

    def public(self) -> dict[str, Any]:
        d = asdict(self)
        d["age_s"] = round(time.monotonic() - self.last_seen, 1)
        d["url"] = f"http://{self.ip}:{self.http_port}"
        d.pop("first_seen")
        d.pop("last_seen")
        return d


class _Protocol(asyncio.DatagramProtocol):
    def __init__(self, svc: "Discovery") -> None:
        self.svc = svc

    def datagram_received(self, data: bytes, addr: tuple[str, int]) -> None:
        self.svc.handle(data, addr)

    def error_received(self, exc: Exception) -> None:  # e.g. ICMP port unreachable on Windows
        self.svc.events.add("udp", "error", f"UDP error: {type(exc).__name__}")


class Discovery:
    def __init__(
        self,
        gateway_id: str,
        gateway_name: str,
        http_port: int,
        tcp_port: int,
        udp_port: int,
        events: EventLog,
        broadcast_addr: str = "255.255.255.255",
        target_ports: list[int] | None = None,
        heartbeat: float = 10.0,
        timeout: float = 45.0,
        bind_host: str = "0.0.0.0",
        mesh_fp: str | None = None,
    ) -> None:
        self.mesh_fp = mesh_fp
        self.on_peer = None  # callback(peer) — the offline mesh dials matching peers over TCP
        self.on_peer_gone = None  # callback(gateway_id)
        self.gateway_id = gateway_id
        self.gateway_name = gateway_name
        self.http_port, self.tcp_port, self.udp_port = http_port, tcp_port, udp_port
        self.events = events
        self.broadcast_addr = broadcast_addr
        self.target_ports = target_ports
        self.heartbeat, self.timeout = heartbeat, timeout
        self.bind_host = bind_host
        self.peers: dict[str, Peer] = {}
        self.transport: asyncio.DatagramTransport | None = None
        self._tasks: list[asyncio.Task] = []
        self._seen: OrderedDict[tuple, None] = OrderedDict()
        self._announce_waiters: list[asyncio.Queue] = []
        self.duplicates = 0
        self.packets_in = 0
        self.packets_out = 0
        self.last_heartbeat_sent: int | None = None

    # ---------- lifecycle ----------
    async def start(self) -> None:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.bind((self.bind_host, self.udp_port))
        sock.setblocking(False)
        self.udp_port = sock.getsockname()[1]
        loop = asyncio.get_running_loop()
        self.transport, _ = await loop.create_datagram_endpoint(lambda: _Protocol(self), sock=sock)
        self.events.add("udp", "listening", f"UDP discovery bound to {self.bind_host}:{self.udp_port}", port=self.udp_port)
        log.info("UDP discovery on %s:%d", self.bind_host, self.udp_port)
        self.broadcast("DISCOVER")
        self.broadcast("ANNOUNCE")
        self._tasks = [asyncio.create_task(self._heartbeat_loop()), asyncio.create_task(self._sweep_loop())]

    async def stop(self, goodbye: bool = True) -> None:
        for t in self._tasks:
            t.cancel()
        for t in self._tasks:
            with contextlib.suppress(asyncio.CancelledError):
                await t
        if self.transport:
            if goodbye:
                self.broadcast("GOODBYE")
            self.transport.close()
            self.transport = None

    @property
    def running(self) -> bool:
        return self.transport is not None

    # ---------- send ----------
    def packet(self, type_: str) -> dict[str, Any]:
        return {
            "protocol": PROTOCOL,
            "version": 1,
            "type": type_,
            "gateway_id": self.gateway_id,
            "gateway_name": self.gateway_name,
            "http_port": self.http_port,
            "tcp_port": self.tcp_port,
            "udp_port": self.udp_port,
            "mesh": self.mesh_fp,
            "timestamp": now_ms(),
        }

    def _sendto(self, pkt: dict[str, Any], addr: tuple[str, int]) -> None:
        if not self.transport:
            return
        try:
            raw = json.dumps(pkt).encode()
            self.transport.sendto(raw, addr)
            self.packets_out += 1
            capture.udp("out", f":{self.udp_port}", f"{addr[0]}:{addr[1]}", str(pkt.get("type")), len(raw), {k: pkt.get(k) for k in ("type", "gateway_id", "name", "tcp_port", "udp_port", "mesh", "version")}, raw, channel="discovery")
        except OSError as e:
            self.events.add("udp", "error", f"send {pkt['type']} to {addr[0]}:{addr[1]} failed: {e}")

    def broadcast(self, type_: str) -> None:
        pkt = self.packet(type_)
        for port in self.target_ports or [self.udp_port]:
            self._sendto(pkt, (self.broadcast_addr, port))
        if type_ == "HEARTBEAT":
            self.last_heartbeat_sent = pkt["timestamp"]
        self.events.add("udp", "sent", f"UDP → {type_} broadcast {self.broadcast_addr}", type=type_)

    # ---------- receive ----------
    def handle(self, data: bytes, addr: tuple[str, int]) -> None:
        self.packets_in += 1
        try:
            pkt = json.loads(data.decode("utf-8"))
            if not isinstance(pkt, dict) or pkt.get("protocol") != PROTOCOL or pkt.get("version") != 1:
                raise ValueError("not a NEXORA packet")
            type_ = pkt["type"]
            capture.udp("in", f":{self.udp_port}", f"{addr[0]}:{addr[1]}", str(type_), len(data), {k: pkt.get(k) for k in ("type", "gateway_id", "name", "tcp_port", "udp_port", "mesh", "version")}, data, channel="discovery")
            gid = str(pkt["gateway_id"])
            if type_ not in TYPES:
                raise ValueError(f"unknown type {type_}")
            ports = (int(pkt["http_port"]), int(pkt["tcp_port"]), int(pkt["udp_port"]))
        except (ValueError, KeyError, TypeError, UnicodeDecodeError) as e:
            self.events.add("udp", "invalid", f"ignored packet from {addr[0]}: {e}")
            return
        if gid == self.gateway_id:
            return  # our own broadcast echoed back

        key = (gid, type_, pkt.get("timestamp"))
        if key in self._seen:
            self.duplicates += 1
            self.events.add("udp", "duplicate", f"duplicate {type_} from {pkt.get('gateway_name')} ignored")
            return
        self._seen[key] = None
        if len(self._seen) > 512:
            self._seen.popitem(last=False)

        name = str(pkt.get("gateway_name", "?"))[:64]
        self.events.add("udp", "received", f"UDP ← {type_} from {name} @ {addr[0]}:{addr[1]}", type=type_, gateway_id=gid)

        if type_ == "GOODBYE":
            if self.peers.pop(gid, None):
                self.events.add("udp", "peer_left", f"gateway {name} left")
                if self.on_peer_gone:
                    self.on_peer_gone(gid)
            return
        mesh = pkt.get("mesh") if isinstance(pkt.get("mesh"), str) else None

        now = time.monotonic()
        peer = self.peers.get(gid)
        if peer:
            peer.last_seen, peer.ip, peer.gateway_name = now, addr[0], name
            peer.http_port, peer.tcp_port, peer.udp_port = ports
            peer.mesh = mesh
        else:
            self.peers[gid] = Peer(gid, name, addr[0], *ports, first_seen=now, last_seen=now, mesh=mesh)
            self.events.add("udp", "peer_joined", f"discovered gateway {name} at {addr[0]}", gateway_id=gid)

        if self.on_peer:
            self.on_peer(self.peers[gid])
        if type_ == "DISCOVER":
            self._sendto(self.packet("ANNOUNCE"), addr)  # unicast reply
            self.events.add("udp", "sent", f"UDP → ANNOUNCE unicast {addr[0]}:{addr[1]}")
        if type_ == "ANNOUNCE":
            for q in self._announce_waiters:
                q.put_nowait({**self.peers[gid].public()})

    # ---------- maintenance ----------
    def sweep(self) -> list[str]:
        cutoff = time.monotonic() - self.timeout
        expired = [gid for gid, p in self.peers.items() if p.last_seen < cutoff]
        for gid in expired:
            p = self.peers.pop(gid)
            self.events.add("udp", "peer_expired", f"gateway {p.gateway_name} expired (no packet for {self.timeout:.0f}s)")
            if self.on_peer_gone:
                self.on_peer_gone(gid)
        return expired

    async def _heartbeat_loop(self) -> None:
        while True:
            await asyncio.sleep(self.heartbeat)
            self.broadcast("HEARTBEAT")

    async def _sweep_loop(self) -> None:
        while True:
            await asyncio.sleep(min(self.timeout / 3, 5.0))
            self.sweep()

    async def probe(self, wait: float = 2.0) -> dict[str, Any]:
        """Diagnostics: broadcast DISCOVER and collect ANNOUNCE replies for `wait` seconds."""
        q: asyncio.Queue = asyncio.Queue()
        self._announce_waiters.append(q)
        t0 = time.perf_counter()
        replies: list[dict[str, Any]] = []
        try:
            self.broadcast("DISCOVER")
            loop = asyncio.get_running_loop()
            end = loop.time() + wait
            while (remaining := end - loop.time()) > 0:
                try:
                    r = await asyncio.wait_for(q.get(), remaining)
                    r["latency_ms"] = round((time.perf_counter() - t0) * 1000, 1)
                    replies.append(r)
                except asyncio.TimeoutError:
                    break
        finally:
            self._announce_waiters.remove(q)
        return {"sent": "DISCOVER", "broadcast_addr": self.broadcast_addr, "port": self.udp_port, "replies": replies}

    def status(self) -> dict[str, Any]:
        return {
            "running": self.running,
            "port": self.udp_port,
            "broadcast_addr": self.broadcast_addr,
            "peers": [p.public() for p in self.peers.values()],
            "packets_in": self.packets_in,
            "packets_out": self.packets_out,
            "duplicates_ignored": self.duplicates,
            "last_heartbeat_sent": self.last_heartbeat_sent,
        }
