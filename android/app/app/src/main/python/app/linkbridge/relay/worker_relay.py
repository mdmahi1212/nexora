"""WorkerRelay: Cloudflare LbRelaySession DO (WebSocket, 64 KB/msg, 25 MB/session). For chat and small files."""
from __future__ import annotations

import asyncio
import json

import websockets

from ..connectivity.signaling import auth_message
from .e2e import RecordTransport


class WsRecords(RecordTransport):
    def __init__(self, ws):
        self.ws = ws
        self.seen_bytes = 0

    async def send(self, data: bytes) -> None:
        await self.ws.send(data)

    async def recv(self) -> bytes:
        while True:
            m = await self.ws.recv()
            if isinstance(m, bytes):
                self.seen_bytes += len(m)
                return m
            if isinstance(m, str) and m.startswith("{") and '"e2e"' in m:
                return m.encode()  # handshake records sent as text by some peers

    async def close(self) -> None:
        await self.ws.close()


async def open_worker_relay(base_url: str, identity, peer_id: str, pair: str, timeout: float = 10.0) -> WsRecords:
    url = base_url.rstrip("/").replace("http", "ws", 1) + f"/api/linkbridge/relay?pair={pair}"
    ws = await asyncio.wait_for(websockets.connect(url, max_size=128 * 1024, open_timeout=timeout), timeout)
    ch = json.loads(await asyncio.wait_for(ws.recv(), timeout))
    await ws.send(json.dumps(auth_message(identity, peer_id, pair, ch["nonce"])))
    while True:  # wait until the other gateway is in the relay session too
        m = json.loads(await asyncio.wait_for(ws.recv(), timeout * 3))
        if m.get("t") == "presence" and m.get("ready"):
            return WsRecords(ws)
