"""One state machine per trusted peer.

DISCOVERING → AVAILABLE → NEGOTIATING → CONNECTING → CONNECTED_DIRECT_TCP | CONNECTED_DIRECT_QUIC | CONNECTED_RELAY
→ RECONNECTING → FAILED | OFFLINE.   (LAN paths only until the internet milestones add QUIC/relay.)
Heartbeat every 10 s on the active link; 3 misses → RECONNECTING with exponential backoff 1 s → 60 s (+ jitter).
"""
from __future__ import annotations

import random
import time

CONNECTED = ("CONNECTED_DIRECT_TCP", "CONNECTED_DIRECT_QUIC", "CONNECTED_RELAY")


def backoff(attempts: int, lo: float = 1.0, hi: float = 60.0) -> float:
    base = min(hi, lo * 2 ** max(0, attempts - 1))
    return base * random.uniform(0.8, 1.2)


class PeerState:
    def __init__(self, device_id: str):
        self.device_id = device_id
        self.state = "DISCOVERING"
        self.transport: str | None = None
        self.direct: bool | None = None
        self.rtt_ms: float | None = None
        self.setup_ms: float | None = None
        self.last_error: str | None = None
        self.since = time.time()
        self.attempts = 0
        self.next_try = 0.0
        self.was_connected = False
        self.dialing = False
        self.endpoint: tuple[str, int] | None = None

    def set(self, state: str, **kw) -> bool:
        changed = state != self.state
        if changed:
            self.state, self.since = state, time.time()
        for k, v in kw.items():
            setattr(self, k, v)
        if state in CONNECTED:
            self.was_connected, self.attempts, self.last_error = True, 0, None
        return changed

    def view(self) -> dict:
        return {"state": self.state, "transport": self.transport, "direct": self.direct, "relayed": self.state == "CONNECTED_RELAY",
                "rtt_ms": None if self.rtt_ms is None else round(self.rtt_ms, 1), "setup_ms": None if self.setup_ms is None else round(self.setup_ms, 1),
                "last_error": self.last_error, "since": int(self.since * 1000), "attempts": self.attempts,
                "next_retry_in_s": max(0, round(self.next_try - time.time(), 1)) if self.state in ("RECONNECTING", "FAILED") else None}


class ConnectionManager:
    def __init__(self):
        self.peers: dict[str, PeerState] = {}

    def get(self, did: str) -> PeerState:
        if did not in self.peers:
            self.peers[did] = PeerState(did)
        return self.peers[did]

    def drop(self, did: str) -> None:
        self.peers.pop(did, None)
