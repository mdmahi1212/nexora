"""NEXORA LinkBridge self-hosted relay (asyncio TCP). Meant for big files the Worker relay can't carry.

1. A gateway connects and sends one JSON line: {"ticket": "<pair>|<device>|<exp_ms>|<hmac>"} — the ticket is issued by the
   signaling Durable Object after it verified BOTH device keys and their mutual trust (HMAC-SHA256 with LB_RELAY_SECRET).
2. When the other device of the same pair arrives, both get {"ready": true} and the relay pipes bytes both ways.
The payload is end-to-end encrypted by the gateways (X25519 + ChaCha20-Poly1305): the relay only sees ciphertext.
Enforces: ticket expiry, session byte cap, per-direction rate limit, idle timeout, max sessions, backpressure (drain).
"""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import time
from collections import defaultdict

from config import RelayConfig

log = logging.getLogger("nexora.relay")


def check_ticket(ticket: str, secret: str) -> tuple[str, str] | str:
    try:
        pair, device, exp, mac = ticket.split("|")
    except ValueError:
        return "malformed ticket"
    good = hmac.new(secret.encode(), f"{pair}|{device}|{exp}".encode(), hashlib.sha256).hexdigest()
    if not secret or not hmac.compare_digest(good, mac):
        return "bad ticket signature"
    if int(exp) < time.time() * 1000:
        return "ticket expired"
    if device not in pair.split("."):
        return "device not in pair"
    return pair, device


class Relay:
    def __init__(self, cfg: RelayConfig, tap=None):
        self.cfg = cfg
        self.waiting: dict[str, tuple[str, asyncio.StreamReader, asyncio.StreamWriter, asyncio.Future]] = {}
        self.sessions = 0
        self.pending_per_ip: dict[str, int] = defaultdict(int)
        self.stats = {"sessions_total": 0, "bytes_relayed": 0, "rejected": 0}
        self.tap = tap  # tests: observe every relayed byte (to prove it's ciphertext)
        self.server: asyncio.base_events.Server | None = None

    async def start(self) -> int:
        self.server = await asyncio.start_server(self.handle, self.cfg.host, self.cfg.port)
        return self.server.sockets[0].getsockname()[1]

    async def stop(self) -> None:
        if self.server:
            self.server.close()

    async def _reject(self, w: asyncio.StreamWriter, why: str) -> None:
        self.stats["rejected"] += 1
        w.write((json.dumps({"error": why}) + "\n").encode())
        await w.drain()
        w.close()

    async def handle(self, r: asyncio.StreamReader, w: asyncio.StreamWriter) -> None:
        ip = (w.get_extra_info("peername") or ("?",))[0]
        if self.pending_per_ip[ip] >= self.cfg.max_handshakes_per_ip:
            return await self._reject(w, "rate limited")
        self.pending_per_ip[ip] += 1
        try:
            line = await asyncio.wait_for(r.readline(), 10)
            res = check_ticket(json.loads(line or b"{}").get("ticket", ""), self.cfg.secret)
        except (asyncio.TimeoutError, ValueError):
            res = "bad hello"
        finally:
            self.pending_per_ip[ip] -= 1
        if isinstance(res, str):
            return await self._reject(w, res)
        pair, device = res
        if self.sessions >= self.cfg.max_sessions:
            return await self._reject(w, "relay full")
        other = self.waiting.get(pair)
        if other and other[0] != device:
            del self.waiting[pair]
            other[3].set_result((r, w))
            return
        fut = asyncio.get_running_loop().create_future()
        self.waiting[pair] = (device, r, w, fut)
        try:
            r2, w2 = await asyncio.wait_for(fut, self.cfg.idle_timeout)
        except asyncio.TimeoutError:
            self.waiting.pop(pair, None)
            return await self._reject(w, "peer never arrived")
        await self.pipe_pair((r, w), (r2, w2))

    async def pipe_pair(self, a, b) -> None:
        self.sessions += 1
        self.stats["sessions_total"] += 1
        budget = {"left": self.cfg.max_session_bytes}
        for _, w in (a, b):
            w.write(b'{"ready": true}\n')
            await w.drain()
        try:
            await asyncio.gather(self._pipe(a[0], b[1], budget), self._pipe(b[0], a[1], budget))
        finally:
            self.sessions -= 1
            for _, w in (a, b):
                w.close()

    async def _pipe(self, r: asyncio.StreamReader, w: asyncio.StreamWriter, budget: dict) -> None:
        tokens, t = float(self.cfg.rate_bps or 0), time.monotonic()
        try:
            while True:
                data = await asyncio.wait_for(r.read(65536), self.cfg.idle_timeout)
                if not data:
                    break
                budget["left"] -= len(data)
                if budget["left"] < 0:
                    w.write(b"")
                    break  # session cap reached → both sides see the link close
                if self.cfg.rate_bps:
                    now = time.monotonic()
                    tokens = min(self.cfg.rate_bps, tokens + (now - t) * self.cfg.rate_bps)
                    t = now
                    if tokens < len(data):
                        await asyncio.sleep((len(data) - tokens) / self.cfg.rate_bps)
                    tokens -= len(data)
                if self.tap:
                    self.tap(data)
                self.stats["bytes_relayed"] += len(data)
                w.write(data)
                await w.drain()  # backpressure: a slow receiver slows the sender
        except (asyncio.TimeoutError, ConnectionError):
            pass
        finally:
            w.close()


async def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    cfg = RelayConfig()
    if not cfg.secret:
        raise SystemExit("LB_RELAY_SECRET is required (the same value as the Worker secret)")
    relay = Relay(cfg)
    port = await relay.start()
    log.info("LinkBridge relay listening on %s:%d", cfg.host, port)
    while True:
        await asyncio.sleep(60)
        log.info("relay stats %s, active sessions %d", relay.stats, relay.sessions)


if __name__ == "__main__":
    asyncio.run(main())
