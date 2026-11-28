"""UDP hole punching: both sides send signed PROBEs from the SAME socket to every candidate every 200 ms (≤ 8 s).
The first valid PROBE_ACK wins; we keep answering PROBEs briefly so the other side can finish too."""
from __future__ import annotations

import asyncio
import base64
import json
import socket
import time

from ..identity.keys import Identity, verify


def _pkt(identity: Identity, t: str, session: str) -> bytes:
    d = {"t": t, "from": identity.device_id, "session": session, "ts": int(time.time() * 1000)}
    body = json.dumps(d, sort_keys=True, separators=(",", ":")).encode()
    d["sig"] = base64.b64encode(identity.sign(b"NEXORA-PROBE-v1|" + body)).decode()
    return json.dumps(d, separators=(",", ":")).encode()


def _check(data: bytes, peer_id: str, peer_pub: bytes, session: str) -> str | None:
    try:
        d = json.loads(data)
        sig = base64.b64decode(d.pop("sig"))
    except Exception:  # noqa: BLE001 — not ours (e.g. stray STUN/QUIC)
        return None
    if d.get("from") != peer_id or d.get("session") != session:
        return None
    body = json.dumps(d, sort_keys=True, separators=(",", ":")).encode()
    return d.get("t") if verify(peer_pub, sig, b"NEXORA-PROBE-v1|" + body) else None


async def punch(sock: socket.socket, identity: Identity, peer_id: str, peer_pub: bytes, candidates: list[dict], session: str,
                timeout: float = 8.0, interval: float = 0.2, linger: float = 1.0, drop_probes: bool = False) -> tuple[str, int] | None:
    loop = asyncio.get_running_loop()
    targets = [(c["ip"], int(c["port"])) for c in candidates]
    probe, ack = _pkt(identity, "PROBE", session), _pkt(identity, "PROBE_ACK", session)
    won: tuple[str, int] | None = None
    deadline = loop.time() + timeout
    next_send = 0.0
    linger_until = None
    while True:
        now = loop.time()
        if linger_until is not None and now >= linger_until:
            return won
        if linger_until is None and now >= deadline:
            return None
        if linger_until is None and now >= next_send:
            for t in targets:
                try:
                    await loop.sock_sendto(sock, probe, t)
                except OSError:
                    pass
            next_send = now + interval
        wait = max(0.01, min(next_send - now, (linger_until or deadline) - now))
        try:
            data, src = await asyncio.wait_for(loop.sock_recvfrom(sock, 4096), wait)
        except (asyncio.TimeoutError, OSError):
            continue
        if drop_probes:  # test fixture: a network that silently drops our UDP probes
            continue
        kind = _check(data, peer_id, peer_pub, session)
        if kind == "PROBE":
            try:
                await loop.sock_sendto(sock, ack, src)
            except OSError:
                pass
        elif kind == "PROBE_ACK" and won is None:
            won = (src[0], src[1])
            linger_until = loop.time() + linger
