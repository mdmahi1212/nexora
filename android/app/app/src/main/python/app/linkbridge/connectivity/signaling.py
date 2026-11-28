"""Outbound WebSocket to the signaling Worker (LbSignalRoom DO for this pair). Device-key challenge auth + signed trust."""
from __future__ import annotations

import asyncio
import base64
import contextlib
import json

import websockets

from ..identity.keys import Identity


def pair_of(a: str, b: str) -> str:
    return ".".join(sorted([a, b]))


def auth_message(identity: Identity, peer_id: str, pair: str, nonce: str) -> dict:
    s = lambda text: base64.b64encode(identity.sign(text.encode())).decode()  # noqa: E731
    return {"t": "auth", "device_id": identity.device_id, "pub": identity.pub_b64, "sig": s(f"NEXORA-SIGNAL-v1|{pair}|{nonce}"),
            "trust": {"peer": peer_id, "sig": s(f"NEXORA-TRUST-v1|{identity.device_id}|{peer_id}")}}


class SignalChannel:
    def __init__(self, base_url: str, identity: Identity, peer_id: str):
        self.url = base_url.rstrip("/").replace("http", "ws", 1) + f"/api/linkbridge/signal?pair={pair_of(identity.device_id, peer_id)}"
        self.identity, self.peer_id = identity, peer_id
        self.pair = pair_of(identity.device_id, peer_id)
        self.ws = None
        self.ready = asyncio.Event()
        self.inbox: asyncio.Queue = asyncio.Queue()
        self.ticket: asyncio.Future | None = None
        self._task: asyncio.Task | None = None
        self.error: str | None = None

    async def connect(self, timeout: float = 8.0) -> None:
        self.ws = await asyncio.wait_for(websockets.connect(self.url, open_timeout=timeout, max_size=64 * 1024), timeout)
        ch = json.loads(await asyncio.wait_for(self.ws.recv(), timeout))
        await self.ws.send(json.dumps(auth_message(self.identity, self.peer_id, self.pair, ch["nonce"])))
        self._task = asyncio.ensure_future(self._reader())

    async def _reader(self) -> None:
        try:
            async for raw in self.ws:
                m = json.loads(raw)
                t = m.get("t")
                if t == "presence":
                    (self.ready.set if m.get("ready") else self.ready.clear)()
                elif t == "signal":
                    await self.inbox.put(m.get("data") or {})
                elif t == "relay_ticket" and self.ticket and not self.ticket.done():
                    self.ticket.set_result(m)
                elif t == "error":
                    self.error = m.get("error")
        except Exception as e:  # noqa: BLE001
            self.error = f"signaling closed: {type(e).__name__}"
        finally:
            self.ready.clear()

    async def send(self, data: dict) -> None:
        await self.ws.send(json.dumps({"t": "signal", "data": data}))

    async def expect(self, kind: str, timeout: float) -> dict:
        end = asyncio.get_running_loop().time() + timeout
        while True:
            left = end - asyncio.get_running_loop().time()
            if left <= 0:
                raise asyncio.TimeoutError
            m = await asyncio.wait_for(self.inbox.get(), left)
            if m.get("kind") == kind:
                return m

    async def relay_ticket(self, timeout: float = 5.0) -> dict:
        self.ticket = asyncio.get_running_loop().create_future()
        await self.ws.send(json.dumps({"t": "relay_ticket"}))
        return await asyncio.wait_for(self.ticket, timeout)

    async def close(self) -> None:
        if self._task:
            self._task.cancel()
        if self.ws:
            with contextlib.suppress(Exception):
                await self.ws.close()
