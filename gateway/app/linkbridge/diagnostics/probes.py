"""Per-peer measurements — every number comes from a measurement just taken, with its timestamp."""
from __future__ import annotations

import asyncio
import time

from ..protocol import LbType
from .classify import FIREWALL_SUSPECTED, PEER_OFFLINE, classify

SPEED_CHUNK = 256 * 1024


async def tcp_connect_ms(host: str, port: int, timeout: float = 3.0) -> tuple[float | None, str | None]:
    t0 = time.perf_counter()
    try:
        _, w = await asyncio.wait_for(asyncio.open_connection(host, port), timeout)
        ms = (time.perf_counter() - t0) * 1000
        w.close()
        return ms, None
    except Exception as e:  # noqa: BLE001
        return None, classify(e)


async def udp_loss(discovery, addr: tuple[str, int], n: int = 50, interval: float = 0.02) -> dict:
    """50 sequenced PROBEs at 20 ms intervals; count PROBE_ACKs (RTT stats from the replies)."""
    rtts: list[float] = []

    async def one(i: int):
        await asyncio.sleep(i * interval)
        r = await discovery.probe(addr, timeout=1.0)
        if r is not None:
            rtts.append(r)

    await asyncio.gather(*(one(i) for i in range(n)))
    got = len(rtts)
    return {"sent": n, "received": got, "loss_pct": round(100 * (n - got) / n, 1),
            "rtt_ms": {"min": round(min(rtts), 2), "avg": round(sum(rtts) / got, 2), "max": round(max(rtts), 2)} if got else None}


class SpeedTest:
    """Timed stream over the ACTIVE link (TLS / QUIC / relay) using CONNECTION_REQUEST frames."""

    def __init__(self, lb):
        self.lb = lb
        self.rx: dict[str, dict] = {}
        self.waiters: dict[str, asyncio.Future] = {}
        lb.handlers[LbType.CONNECTION_REQUEST.value] = self._on_req
        lb.handlers[LbType.CONNECTION_RESPONSE.value] = self._on_resp

    async def _on_req(self, link, h, payload) -> None:
        tid = str(h.get("test_id"))
        if h.get("kind") == "speed_data":
            st = self.rx.setdefault(tid, {"bytes": 0, "t0": time.perf_counter()})
            st["bytes"] += len(payload)
        elif h.get("kind") == "speed_end":
            st = self.rx.pop(tid, {"bytes": 0, "t0": time.perf_counter()})
            await link.send(LbType.CONNECTION_RESPONSE, test_id=tid, kind="speed_result", bytes=st["bytes"], seconds=time.perf_counter() - st["t0"])

    async def _on_resp(self, link, h, payload) -> None:
        fut = self.waiters.pop(str(h.get("test_id")), None)
        if fut and not fut.done():
            fut.set_result(h)

    async def run(self, did: str, seconds: float = 10.0) -> dict:
        link = self.lb.links.get(did)
        if not link:
            return {"ok": False, "error": PEER_OFFLINE}
        tid = str(time.time_ns())
        data = bytes(SPEED_CHUNK)
        sent, t0 = 0, time.perf_counter()
        while time.perf_counter() - t0 < seconds:
            await link.send(LbType.CONNECTION_REQUEST, data, test_id=tid, kind="speed_data")
            sent += len(data)
        fut = asyncio.get_running_loop().create_future()
        self.waiters[tid] = fut
        await link.send(LbType.CONNECTION_REQUEST, test_id=tid, kind="speed_end")
        try:
            res = await asyncio.wait_for(fut, 30)
        except asyncio.TimeoutError:
            return {"ok": False, "error": "TIMEOUT"}
        elapsed = time.perf_counter() - t0
        return {"ok": True, "bytes": res["bytes"], "seconds": round(elapsed, 2), "mb_per_s": round(res["bytes"] / elapsed / 1e6, 2),
                "path": getattr(link, "path_label", link.kind), "method": f"{seconds:.0f} s timed stream of 256 KB frames over the active link; bytes counted by the receiver"}


async def peer_tests(lb, did: str, throughput: bool, seconds: float) -> dict:
    now = int(time.time() * 1000)
    out: dict = {"device_id": did, "measured_at": now}
    link = lb.links.get(did)
    out["path"] = {"state": lb.cm.get(did).state, "label": getattr(link, "path_label", None) if link else None,
                   "rtt_ms": round(link.rtt_ms, 2) if link and link.rtt_ms is not None else None}
    d = lb.discovery.devices.get(did) if lb.discovery else None
    peer = await lb.store.peer(did)
    host = (d or {}).get("host") or (peer or {}).get("last_host")
    port = (d or {}).get("peer_port") or (peer or {}).get("last_port")
    if host and port:
        ms, err = await tcp_connect_ms(host, int(port))
        out["tcp_connect"] = {"target": f"{host}:{port}", "ms": round(ms, 2) if ms else None, "error": err}
    else:
        out["tcp_connect"] = {"error": PEER_OFFLINE}
    if d and lb.discovery:
        addr = (d["host"], d["udp_port"])
        rtt = await lb.discovery.probe(addr, 1.5)
        out["udp_probe"] = {"target": f"{addr[0]}:{addr[1]}", "rtt_ms": round(rtt, 2) if rtt is not None else None, "error": None if rtt is not None else "TIMEOUT"}
        out["packet_loss"] = await udp_loss(lb.discovery, addr)
    else:
        out["udp_probe"] = {"error": PEER_OFFLINE, "note": "not seen by LAN discovery"}
    tcp_ok, udp_ok = out["tcp_connect"].get("ms") is not None, (out.get("udp_probe") or {}).get("rtt_ms") is not None
    if tcp_ok != udp_ok and "PEER_OFFLINE" not in (out["tcp_connect"].get("error"), out["udp_probe"].get("error")):
        out["classification"] = FIREWALL_SUSPECTED  # one protocol gets through, the other doesn't
    if throughput:
        out["throughput"] = await lb.speed.run(did, seconds)
    return out
