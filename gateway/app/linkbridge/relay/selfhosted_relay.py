"""SelfHostedRelay client: TCP to relay/server.py with a signed ticket from the signaling DO. For big files."""
from __future__ import annotations

import asyncio
import json
import struct

from .e2e import RecordTransport


class TcpRecords(RecordTransport):
    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter):
        self.r, self.w = reader, writer

    async def send(self, data: bytes) -> None:
        self.w.write(struct.pack(">I", len(data)) + data)
        await self.w.drain()

    async def recv(self) -> bytes:
        (n,) = struct.unpack(">I", await self.r.readexactly(4))
        if n > 1 << 20:
            raise ValueError("record too large")
        return await self.r.readexactly(n)

    async def close(self) -> None:
        self.w.close()


async def open_selfhosted(url: str, ticket: str, timeout: float = 10.0) -> TcpRecords:
    host, _, port = url.replace("tcp://", "").rpartition(":")
    r, w = await asyncio.wait_for(asyncio.open_connection(host, int(port)), timeout)
    w.write((json.dumps({"ticket": ticket}) + "\n").encode())
    await w.drain()
    while True:
        line = json.loads(await asyncio.wait_for(r.readline(), timeout * 3))
        if line.get("error"):
            w.close()
            raise ConnectionError(line["error"])
        if line.get("ready"):
            return TcpRecords(r, w)
