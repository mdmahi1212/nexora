"""In-memory ring buffer of TCP/UDP/system events, exposed at GET /diagnostics/events."""
from __future__ import annotations

import itertools
from collections import deque
from typing import Any

from .models import now_ms


class EventLog:
    def __init__(self, maxlen: int = 200) -> None:
        self._events: deque[dict[str, Any]] = deque(maxlen=maxlen)
        self._seq = itertools.count(1)

    def add(self, source: str, kind: str, message: str = "", **data: Any) -> dict[str, Any]:
        ev = {"seq": next(self._seq), "at": now_ms(), "source": source, "kind": kind, "message": message, **data}
        self._events.append(ev)
        return ev

    def list(self, since: int = 0, source: str | None = None) -> list[dict[str, Any]]:
        return [e for e in self._events if e["seq"] > since and (source is None or e["source"] == source)]

    def last(self, source: str, kind: str | None = None) -> dict[str, Any] | None:
        for e in reversed(self._events):
            if e["source"] == source and (kind is None or e["kind"] == kind):
                return e
        return None
