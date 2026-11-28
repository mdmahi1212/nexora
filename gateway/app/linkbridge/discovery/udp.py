"""Signed LinkBridge discovery over UDP (port 8769): broadcast + multicast 239.255.77.77 on every private interface.

Packets: DISCOVER ANNOUNCE HEARTBEAT GOODBYE PROBE PROBE_ACK, JSON, Ed25519-signed over the canonical JSON.
Receivers drop: bad signature, key that doesn't match a trusted device, |ts skew| > 30 s, seq <= last seen
(duplicates / reordering), blocked devices, malformed packets (counted, never crash).
"""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import socket
import struct
import time
from typing import Any, Awaitable, Callable

from ..identity.keys import Identity, device_id_for, fingerprint, verify
from ..protocol import VERSION
from .interfaces import private_ipv4_interfaces

log = logging.getLogger("nexora.linkbridge.udp")
MAX_SKEW_MS = 30_000
MAX_PACKET = 1400


def canonical(d: dict) -> bytes:
    return json.dumps({k: v for k, v in d.items() if k != "sig"}, sort_keys=True, separators=(",", ":")).encode()


class _Proto(asyncio.DatagramProtocol):
    def __init__(self, owner: "LbDiscovery"):
        self.owner = owner

    def datagram_received(self, data: bytes, addr) -> None:
        self.owner._on_packet(data, addr)

    def error_received(self, exc) -> None:  # e.g. ICMP port unreachable on Windows
        self.owner.stats["errors"] += 1


class LbDiscovery:
    def __init__(self, identity: Identity, name: str, peer_port: int, udp_port: int, *, multicast: bool = True, group: str = "239.255.77.77",
                 interval: float = 5.0, timeout: float = 20.0, targets: list[tuple[str, int]] | None = None,
                 is_blocked: Callable[[str], Awaitable[bool]] | None = None, trusted_pub: Callable[[str], Awaitable[str | None]] | None = None):
        self.id, self.name, self.peer_port, self.udp_port = identity, name, peer_port, udp_port
        self.multicast, self.group, self.interval, self.timeout = multicast, group, interval, timeout
        self.targets = list(targets or [])
        self.is_blocked, self.trusted_pub = is_blocked, trusted_pub
        self.transport: asyncio.DatagramTransport | None = None
        self.sock: socket.socket | None = None
        self.seq = int(time.time() * 1000)  # monotonic across restarts
        self.devices: dict[str, dict] = {}  # device_id -> info
        self.last_seq: dict[str, int] = {}
        self.stats = {"sent": 0, "received": 0, "dropped_bad_sig": 0, "dropped_stale": 0, "dropped_replay": 0, "malformed": 0, "errors": 0}
        self.listeners: list[Callable[[str, dict], Any]] = []
        self.probe_waiters: dict[str, asyncio.Future] = {}
        self._task: asyncio.Task | None = None
        self._pending: set[asyncio.Task] = set()
        self.interfaces: list[dict] = []

    # ---------------------------------------------------------------- lifecycle
    async def start(self) -> None:
        loop = asyncio.get_running_loop()
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        s.bind(("0.0.0.0", self.udp_port))
        self.udp_port = s.getsockname()[1]
        self.interfaces = private_ipv4_interfaces()
        if self.multicast:
            s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 1)
            s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_LOOP, 1)
            for itf in self.interfaces:
                try:
                    s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, socket.inet_aton(self.group) + socket.inet_aton(itf["ip"]))
                except OSError as e:
                    log.debug("multicast join failed on %s: %s", itf["name"], e)
        s.setblocking(False)
        self.sock = s
        self.transport, _ = await loop.create_datagram_endpoint(lambda: _Proto(self), sock=s)
        self._send_all("DISCOVER")
        self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task:
            self._task.cancel()
        if self.transport:
            self._send_all("GOODBYE")
            await asyncio.sleep(0.05)
            self.transport.close()
            self.transport = None

    async def _loop(self) -> None:
        while True:
            self._send_all("ANNOUNCE")
            await asyncio.sleep(self.interval)
            now = time.time()
            for did, d in list(self.devices.items()):
                if now - d["last_seen"] > self.timeout:
                    del self.devices[did]
                    self._emit("gone", d)

    # ---------------------------------------------------------------- send
    def packet(self, t: str, **extra) -> bytes:
        self.seq += 1
        d = {"t": t, "v": VERSION, "device_id": self.id.device_id, "name": self.name, "fingerprint": self.id.fingerprint,
             "pub": self.id.pub_b64, "peer_port": self.peer_port, "udp_port": self.udp_port, "seq": self.seq, "ts": int(time.time() * 1000), **extra}
        d["sig"] = base64.b64encode(self.id.sign(canonical(d))).decode()
        return json.dumps(d, separators=(",", ":")).encode()

    def _destinations(self) -> list[tuple[str, int, str | None]]:
        dests: list[tuple[str, int, str | None]] = [("255.255.255.255", self.udp_port, None)]
        for itf in self.interfaces:
            if itf["broadcast"]:
                dests.append((itf["broadcast"], self.udp_port, None))
            if self.multicast:
                dests.append((self.group, self.udp_port, itf["ip"]))
        dests += [(h, p, None) for h, p in self.targets]
        return dests

    def _send_all(self, t: str) -> None:
        if not self.transport:
            return
        data = self.packet(t)
        for host, port, iface in self._destinations():
            try:
                if iface and self.sock:
                    self.sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_IF, socket.inet_aton(iface))
                self.transport.sendto(data, (host, port))
                self.stats["sent"] += 1
            except OSError:
                self.stats["errors"] += 1

    def send_to(self, t: str, addr: tuple[str, int], **extra) -> None:
        if self.transport:
            self.transport.sendto(self.packet(t, **extra), addr)
            self.stats["sent"] += 1

    async def probe(self, addr: tuple[str, int], timeout: float = 1.0) -> float | None:
        """UDP connection probe: signed PROBE → PROBE_ACK. Returns RTT in ms or None."""
        nonce = base64.b64encode(struct.pack(">d", time.time()) + bytes(8)).decode()[:16] + str(self.seq)
        fut = asyncio.get_running_loop().create_future()
        self.probe_waiters[nonce] = fut
        t0 = time.perf_counter()
        self.send_to("PROBE", addr, nonce=nonce)
        try:
            await asyncio.wait_for(fut, timeout)
            return (time.perf_counter() - t0) * 1000
        except asyncio.TimeoutError:
            return None
        finally:
            self.probe_waiters.pop(nonce, None)

    # ---------------------------------------------------------------- receive
    def _on_packet(self, data: bytes, addr) -> None:
        if len(data) > MAX_PACKET:
            self.stats["malformed"] += 1
            return
        try:
            d = json.loads(data)
            assert isinstance(d, dict) and isinstance(d.get("t"), str)
            pub = base64.b64decode(d["pub"], validate=True)
            sig = base64.b64decode(d["sig"], validate=True)
            did, seq, ts = str(d["device_id"]), int(d["seq"]), int(d["ts"])
        except Exception:  # noqa: BLE001 — anything malformed is ignored, never crashes the loop
            self.stats["malformed"] += 1
            return
        if did == self.id.device_id:
            return  # our own broadcast/multicast echo
        if device_id_for(pub) != did or not verify(pub, sig, canonical(d)):
            self.stats["dropped_bad_sig"] += 1
            return
        if abs(time.time() * 1000 - ts) > MAX_SKEW_MS:
            self.stats["dropped_stale"] += 1
            return
        if seq <= self.last_seq.get(did, -1):
            self.stats["dropped_replay"] += 1  # duplicate / reordered / replayed
            return
        self.last_seq[did] = seq
        self.stats["received"] += 1
        task = asyncio.ensure_future(self._accept(d, pub, addr))
        self._pending.add(task)
        task.add_done_callback(self._pending.discard)

    async def _accept(self, d: dict, pub: bytes, addr) -> None:
        did = d["device_id"]
        if self.is_blocked and await self.is_blocked(did):
            return
        if self.trusted_pub:
            known = await self.trusted_pub(did)
            if known and known != d["pub"]:
                self.stats["dropped_bad_sig"] += 1  # a trusted id announced with a different key
                return
        t = d["t"]
        if t == "PROBE":
            self.send_to("PROBE_ACK", addr, nonce=d.get("nonce"))
            return
        if t == "PROBE_ACK":
            fut = self.probe_waiters.get(str(d.get("nonce")))
            if fut and not fut.done():
                fut.set_result(True)
            return
        if t == "GOODBYE":
            gone = self.devices.pop(did, None)
            if gone:
                self._emit("gone", gone)
            return
        info = {"device_id": did, "name": str(d.get("name", "?"))[:64], "fingerprint": fingerprint(pub), "pub": d["pub"],
                "host": addr[0], "peer_port": int(d.get("peer_port") or 0), "udp_port": int(d.get("udp_port") or addr[1]), "last_seen": time.time()}
        new = did not in self.devices
        self.devices[did] = info
        if new:
            self._emit("found", info)
        if t == "DISCOVER":
            self.send_to("ANNOUNCE", addr)

    def _emit(self, kind: str, info: dict) -> None:
        for cb in self.listeners:
            try:
                r = cb(kind, info)
                if asyncio.iscoroutine(r):
                    asyncio.ensure_future(r)
            except Exception:  # noqa: BLE001
                log.exception("discovery listener failed")
