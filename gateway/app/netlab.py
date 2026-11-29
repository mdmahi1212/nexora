"""Network Lab: what makes NEXORA's networking visible.

* ``Capture`` — "X-ray" packet inspector: every real TCP frame and UDP datagram this node sends/receives, with the
  decoded header, wire sizes and a hex dump of the frame head. Message bodies, tokens, keys, MACs, SDP/ICE are never
  recorded (only sizes). Records are only built while someone is watching (polled in the last few seconds).
* ``SpeedTests`` — "Speed duel" between this device and a linked nearby device:
    - TCP lane: N bytes as 256 KB frames over the authenticated mesh TCP link; the receiver times it.
    - UDP lane: a burst of numbered datagrams to the peer's live UDP port; the receiver counts what arrived
      (throughput + loss + reordering — UDP has no retransmission or congestion control).
  The cloud lane (upload + download through Cloudflare) is measured by the app itself.
"""
from __future__ import annotations

import asyncio
import itertools
import json
import os
import struct
import time
import uuid
from collections import deque
from typing import Any

from .models import FrameHeader, FrameType

HIDDEN = "‹hidden›"
_SECRET_KEYS = {"token", "session", "session_token", "mac", "nonce", "password", "sdp", "cand", "candidate", "content", "text", "key", "jwk", "ticket"}
WATCH_WINDOW_S = 6.0
SPEED_MAGIC = b"NXS1"
CHUNK = 256 * 1024
MAX_TCP_BYTES = 64 * 1024 * 1024
MAX_UDP_PACKETS = 20_000
UDP_SIZE = 1200
CAPS = ["topo", "speed"]


def _redact(v: Any, depth: int = 0) -> Any:
    if depth > 4:
        return "…"
    if isinstance(v, dict):
        return {k: (HIDDEN if k.lower() in _SECRET_KEYS else _redact(x, depth + 1)) for k, x in list(v.items())[:40]}
    if isinstance(v, list):
        return [_redact(x, depth + 1) for x in v[:20]] + (["…"] if len(v) > 20 else [])
    if isinstance(v, str) and len(v) > 120:
        return v[:117] + "…"
    return v


def _hex(b: bytes, limit: int = 160) -> str:
    return b[:limit].hex(" ")


class Capture:
    def __init__(self, maxlen: int = 800) -> None:
        self.records: deque[dict] = deque(maxlen=maxlen)
        self._seq = itertools.count(1)
        self.watched_until = 0.0
        # always-on counters (cheap): proto -> dir -> [packets, bytes]
        self.totals: dict[str, dict[str, list[int]]] = {p: {"in": [0, 0], "out": [0, 0]} for p in ("tcp", "udp")}
        self.started = time.time()

    @property
    def active(self) -> bool:
        return time.monotonic() < self.watched_until

    def touch(self) -> None:
        self.watched_until = time.monotonic() + WATCH_WINDOW_S

    def count(self, proto: str, direction: str, size: int) -> None:
        t = self.totals[proto][direction]
        t[0] += 1
        t[1] += size

    def tcp(self, direction: str, local: str, remote: str, header: FrameHeader, payload_len: int, channel: str = "") -> None:
        wire = 4 + 2 + payload_len  # + header bytes below
        if not self.active:
            self.count("tcp", direction, wire + 200)  # header size estimate when nobody watches
            return
        shown = header.model_dump(mode="json", exclude_none=True)
        shown["metadata"] = _redact(shown.get("metadata") or {})
        hb = json.dumps(shown, separators=(",", ":")).encode()
        wire += len(hb)
        self.count("tcp", direction, wire)
        head = struct.pack(">IH", 2 + len(hb) + payload_len, len(hb)) + hb
        self.records.append({
            "seq": next(self._seq), "at": int(time.time() * 1000), "proto": "TCP", "dir": direction,
            "local": local, "remote": remote, "channel": channel, "type": header.type.value,
            "size": wire, "header_size": 6 + len(hb), "payload_size": payload_len,
            "fields": {"total_len": 2 + len(hb) + payload_len, "header_len": len(hb), **shown},
            "hex": _hex(head), "note": "payload hidden (only its size is shown)" if payload_len else "",
        })

    def udp(self, direction: str, local: str, remote: str, kind: str, size: int, fields: dict | None = None, raw_head: bytes = b"", channel: str = "") -> None:
        self.count("udp", direction, size + 8)
        if not self.active:
            return
        self.records.append({
            "seq": next(self._seq), "at": int(time.time() * 1000), "proto": "UDP", "dir": direction,
            "local": local, "remote": remote, "channel": channel, "type": kind,
            "size": size + 8, "header_size": 8, "payload_size": size,  # +8 = UDP header on the wire
            "fields": _redact(fields or {}), "hex": _hex(raw_head, 96), "note": "",
        })

    def since(self, seq: int, limit: int = 300) -> list[dict]:
        out = [r for r in self.records if r["seq"] > seq]
        return out[-limit:]

    def stats(self) -> dict:
        up = max(1.0, time.time() - self.started)
        return {
            "uptime_s": round(up),
            "totals": {p: {d: {"packets": v[0], "bytes": v[1]} for d, v in dirs.items()} for p, dirs in self.totals.items()},
        }


capture = Capture()


# ---------------------------------------------------------------------- speed duel
class _UdpRx:
    def __init__(self, test_id: str, peer_ip: str, count: int) -> None:
        self.test_id, self.peer_ip, self.count = test_id, peer_ip, count
        self.received = 0
        self.bytes = 0
        self.first: float | None = None
        self.last: float | None = None
        self.max_seq = -1
        self.reordered = 0
        self.created = time.monotonic()


class SpeedTests:
    """Both sides of the duel. Sender: run(); receiver: on_frame() + on_udp()."""

    def __init__(self, mesh: Any) -> None:
        self.mesh = mesh
        self.live = None  # LiveHub: provides the UDP socket + the peer's UDP port
        self.runs: dict[str, dict] = {}
        self._tcp_rx: dict[str, dict] = {}
        self._udp_rx: dict[str, _UdpRx] = {}
        self._waiters: dict[str, asyncio.Future] = {}
        self._blob = os.urandom(CHUNK)

    # ---------------- sender
    def start(self, peer_gid: str, lanes: list[str], tcp_bytes: int, udp_packets: int) -> dict:
        link = self.mesh.links.get(peer_gid)
        if not link:
            raise LookupError("not linked to that device")
        if "speed" not in (link.caps or []):
            raise PermissionError("that device runs an older NEXORA without speed tests — update it")
        rid = uuid.uuid4().hex[:12]
        run = {"id": rid, "peer": peer_gid, "peer_name": link.name, "started_at": int(time.time() * 1000), "lanes": {}}
        for lane in lanes:
            total = min(max(tcp_bytes, 64 * 1024), MAX_TCP_BYTES) if lane == "tcp" else min(max(udp_packets, 50), MAX_UDP_PACKETS) * UDP_SIZE
            run["lanes"][lane] = {"state": "running", "sent": 0, "total": total, "result": None, "error": None}
        self.runs[rid] = run
        while len(self.runs) > 20:
            self.runs.pop(next(iter(self.runs)))
        for lane in lanes:
            coro = self._run_tcp(run, link, run["lanes"][lane]["total"]) if lane == "tcp" else self._run_udp(run, link, run["lanes"][lane]["total"] // UDP_SIZE)
            asyncio.create_task(self._guard(run["lanes"][lane], coro))
        return run

    async def _guard(self, lane: dict, coro) -> None:
        try:
            await coro
        except Exception as e:  # noqa: BLE001
            lane["state"], lane["error"] = "failed", f"{type(e).__name__}: {e}"[:200]

    async def _reply(self, tid: str, timeout: float) -> dict:
        fut = asyncio.get_running_loop().create_future()
        self._waiters[tid] = fut
        try:
            return await asyncio.wait_for(fut, timeout)
        finally:
            self._waiters.pop(tid, None)

    async def _run_tcp(self, run: dict, link: Any, total: int) -> None:
        lane = run["lanes"]["tcp"]
        tid = uuid.uuid4().hex
        t0 = time.perf_counter()
        await link.sender.send(FrameType.SPEED_START, metadata={"test_id": tid, "mode": "tcp", "bytes": total})
        sent = 0
        while sent < total:
            n = min(CHUNK, total - sent)
            await link.sender.send(FrameType.SPEED_DATA, self._blob[:n], metadata={"test_id": tid})
            sent += n
            lane["sent"] = sent
        reply_task = asyncio.ensure_future(self._reply(tid, 30))
        await link.sender.send(FrameType.SPEED_END, metadata={"test_id": tid})
        r = await reply_task
        ms = max(float(r.get("ms", 0)), 0.001)
        lane["result"] = {"bytes": int(r.get("bytes", 0)), "ms": round(ms, 1), "mbps": round(int(r.get("bytes", 0)) * 8 / ms / 1000, 2),
                          "sender_ms": round((time.perf_counter() - t0) * 1000, 1), "loss_pct": 0.0, "note": "TCP retransmits lost segments: 0 % loss, every byte arrives in order"}
        lane["state"] = "done"

    async def _run_udp(self, run: dict, link: Any, count: int) -> None:
        lane = run["lanes"]["udp"]
        if not self.live or not self.live.transport or not link.live_udp:
            raise RuntimeError("no UDP path to that device")
        host = link.addr.rsplit(":", 1)[0]
        dest = (host, int(link.live_udp))
        tid = uuid.uuid4().hex
        reply_task = None
        await link.sender.send(FrameType.SPEED_START, metadata={"test_id": tid, "mode": "udp", "count": count, "size": UDP_SIZE})
        await asyncio.sleep(0.05)  # let the receiver register the test before the burst
        head = SPEED_MAGIC + bytes.fromhex(tid)
        filler = self._blob[: UDP_SIZE - len(head) - 4]
        tr = self.live.transport
        for seq in range(count):
            tr.sendto(head + struct.pack(">I", seq) + filler, dest)
            capture.count("udp", "out", UDP_SIZE + 8)
            if seq % 64 == 63:
                lane["sent"] = (seq + 1) * UDP_SIZE
                await asyncio.sleep(0)  # yield; no pacing beyond that — UDP has no congestion control
        lane["sent"] = count * UDP_SIZE
        if capture.active:
            capture.udp("out", f":{self.live.udp_port}", f"{dest[0]}:{dest[1]}", "SPEED", UDP_SIZE, {"test_id": tid[:8], "packets": count, "burst": True}, head + struct.pack(">I", 0), channel="speed")
        await asyncio.sleep(0.4)  # stragglers
        reply_task = asyncio.ensure_future(self._reply(tid, 10))
        await link.sender.send(FrameType.SPEED_END, metadata={"test_id": tid})
        r = await reply_task
        got = int(r.get("received", 0))
        ms = max(float(r.get("ms", 0)), 0.001)
        lane["result"] = {"bytes": int(r.get("bytes", 0)), "ms": round(ms, 1), "mbps": round(int(r.get("bytes", 0)) * 8 / ms / 1000, 2),
                          "sent_packets": count, "received_packets": got, "loss_pct": round((1 - got / count) * 100, 2) if count else 0.0,
                          "reordered": int(r.get("reordered", 0)), "note": "UDP: no retransmission — what's lost stays lost"}
        lane["state"] = "done"

    # ---------------- receiver
    async def on_frame(self, link: Any, h: FrameHeader, payload: bytes) -> None:
        md = h.metadata or {}
        tid = str(md.get("test_id", ""))[:64]
        if h.type == FrameType.SPEED_START:
            if md.get("mode") == "udp":
                if len(self._udp_rx) < 8:
                    self._udp_rx[tid] = _UdpRx(tid, link.addr.rsplit(":", 1)[0], int(md.get("count", 0)))
            elif len(self._tcp_rx) < 8:
                self._tcp_rx[tid] = {"bytes": 0, "t0": time.perf_counter(), "created": time.monotonic()}
            self._expire()
        elif h.type == FrameType.SPEED_DATA:
            st = self._tcp_rx.get(tid)
            if st is not None:
                st["bytes"] += len(payload)
        elif h.type == FrameType.SPEED_END:
            if tid in self._tcp_rx:
                st = self._tcp_rx.pop(tid)
                reply = {"test_id": tid, "bytes": st["bytes"], "ms": (time.perf_counter() - st["t0"]) * 1000}
            elif tid in self._udp_rx:
                rx = self._udp_rx.pop(tid)
                span = ((rx.last or 0) - (rx.first or 0)) * 1000 if rx.first else 0.0
                reply = {"test_id": tid, "received": rx.received, "bytes": rx.bytes, "ms": max(span, 0.001), "reordered": rx.reordered}
            else:
                reply = {"test_id": tid, "bytes": 0, "received": 0, "ms": 0}
            await link.sender.send(FrameType.SPEED_DONE, metadata=reply)
        elif h.type == FrameType.SPEED_DONE:
            fut = self._waiters.get(tid)
            if fut and not fut.done():
                fut.set_result(md)

    def on_udp(self, data: bytes, addr: tuple[str, int]) -> bool:
        """Speed-test datagram on the live UDP port. Returns True if it was one (handled or ignored)."""
        if not data.startswith(SPEED_MAGIC):
            return False
        if len(data) < 4 + 16 + 4:
            return True
        tid = data[4:20].hex()
        rx = self._udp_rx.get(tid)
        if rx is None or addr[0] != rx.peer_ip:
            return True  # unknown test or not from the device that announced it → ignore
        (seq,) = struct.unpack(">I", data[20:24])
        capture.count("udp", "in", len(data) + 8)
        if seq % 500 == 0 and capture.active:  # sample: one record per 500 datagrams keeps the X-ray readable
            capture.records.append({"seq": next(capture._seq), "at": int(time.time() * 1000), "proto": "UDP", "dir": "in", "local": "", "remote": f"{addr[0]}:{addr[1]}",
                                    "channel": "speed", "type": "SPEED", "size": len(data) + 8, "header_size": 8, "payload_size": len(data),
                                    "fields": {"test_id": tid[:8], "seq": seq, "received_so_far": rx.received + 1, "sampled": "1 of every 500 shown"},
                                    "hex": data[:24].hex(" "), "note": ""})
        now = time.perf_counter()
        rx.first = rx.first or now
        rx.last = now
        rx.received += 1
        rx.bytes += len(data)
        if seq < rx.max_seq:
            rx.reordered += 1
        rx.max_seq = max(rx.max_seq, seq)
        return True

    def _expire(self) -> None:
        cut = time.monotonic() - 60
        for tid in [t for t, r in self._udp_rx.items() if r.created < cut]:
            self._udp_rx.pop(tid, None)
        for tid in [t for t, r in self._tcp_rx.items() if r["created"] < cut]:
            self._tcp_rx.pop(tid, None)
