"""Real TCP client for the broker. Used by the WS adapter (one connection per browser session) and diagnostics."""
from __future__ import annotations

import asyncio
import contextlib
import logging
from typing import Any

from ..models import FrameHeader, FrameType, now_ms
from ..netlab import capture
from .framing import DEFAULT_MAX_FRAME, encode_frame, read_frame

# frames a *device* client sends/receives (vs. gateway↔gateway mesh links) — only used to label X-ray records
_DEVICE = {FrameType.CHAT_SEND, FrameType.CHAT_ACK, FrameType.CHAT_DELIVER, FrameType.FILE_START, FrameType.FILE_CHUNK,
           FrameType.FILE_ACK, FrameType.FILE_COMPLETE, FrameType.FILE_CANCEL}

log = logging.getLogger("nexora.tcp.client")


class TcpClient:
    def __init__(self, host: str, port: int, max_frame: int = DEFAULT_MAX_FRAME) -> None:
        self.host, self.port, self.max_frame = host, port, max_frame
        self.reader: asyncio.StreamReader | None = None
        self.writer: asyncio.StreamWriter | None = None
        self._lock = asyncio.Lock()

    async def connect(self, timeout: float = 5.0) -> "TcpClient":
        self.reader, self.writer = await asyncio.wait_for(asyncio.open_connection(self.host, self.port), timeout)
        return self

    @property
    def local_addr(self) -> str:
        if not self.writer:
            return "-"
        a = self.writer.get_extra_info("sockname")
        return f"{a[0]}:{a[1]}"

    async def send(self, type_: FrameType, payload: bytes = b"", **fields: Any) -> FrameHeader:
        assert self.writer, "not connected"
        header = FrameHeader(type=type_, **fields)
        data = encode_frame(header, payload, self.max_frame)
        capture.tcp("out", self.local_addr, f"{self.host}:{self.port}", header, len(payload), channel="mesh" if header.type not in _DEVICE else "device")
        async with self._lock:
            self.writer.write(data)
            await self.writer.drain()
        log.debug("TCP → %s id=%s len=%d", type_.value, header.message_id, len(data))
        return header

    async def recv(self, timeout: float | None = None) -> tuple[FrameHeader, bytes]:
        assert self.reader, "not connected"
        header, payload = await read_frame(self.reader, self.max_frame, timeout)
        capture.tcp("in", self.local_addr, f"{self.host}:{self.port}", header, len(payload), channel="mesh" if header.type not in _DEVICE else "device")
        log.debug("TCP ← %s id=%s len=%d", header.type.value, header.message_id, header.payload_length)
        return header, payload

    async def recv_type(self, *types: FrameType, timeout: float = 5.0) -> tuple[FrameHeader, bytes]:
        """Read frames until one of `types` arrives (others are discarded)."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        while True:
            remaining = deadline - loop.time()
            if remaining <= 0:
                raise asyncio.TimeoutError(f"no {types} within {timeout}s")
            h, p = await self.recv(remaining)
            if h.type in types:
                return h, p

    async def authenticate(self, token: str, timeout: float = 5.0) -> dict:
        await self.send(FrameType.HELLO)
        await self.recv_type(FrameType.HELLO, timeout=timeout)
        await self.send(FrameType.AUTH, metadata={"token": token})
        h, _ = await self.recv_type(FrameType.AUTH, timeout=timeout)
        return h.metadata

    async def ping(self, timeout: float = 5.0) -> float:
        """Round-trip PING/PONG over the real socket. Returns latency in ms."""
        t0 = asyncio.get_running_loop().time()
        await self.send(FrameType.PING, metadata={"t": now_ms()})
        await self.recv_type(FrameType.PONG, timeout=timeout)
        return (asyncio.get_running_loop().time() - t0) * 1000

    async def close(self) -> None:
        if self.writer:
            self.writer.close()
            with contextlib.suppress(Exception):
                await self.writer.wait_closed()
            self.writer = None
