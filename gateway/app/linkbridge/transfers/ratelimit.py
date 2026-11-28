"""Token bucket bandwidth limit (bytes/s). 0 = unlimited."""
from __future__ import annotations

import asyncio
import time


class TokenBucket:
    def __init__(self, rate_bps: int = 0, burst: int | None = None):
        self.rate = rate_bps
        self.capacity = burst or max(rate_bps, 256 * 1024)
        self.tokens = float(self.capacity)
        self.t = time.monotonic()

    async def take(self, n: int) -> None:
        if self.rate <= 0:
            return
        while True:
            now = time.monotonic()
            self.tokens = min(self.capacity, self.tokens + (now - self.t) * self.rate)
            self.t = now
            if self.tokens >= n or self.tokens >= self.capacity:
                self.tokens -= n
                return
            await asyncio.sleep((n - self.tokens) / self.rate)
