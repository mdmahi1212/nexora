"""Framing tests over REAL TCP sockets (no mocks)."""
import asyncio
import json
import struct

import pytest

from app.models import FrameHeader, FrameType
from app.tcp.framing import (
    ConnectionClosed,
    FrameDecodeError,
    FrameTooLarge,
    encode_frame,
    read_frame,
)


async def socket_pair():
    """A real loopback TCP connection: returns (server_reader, client_writer, cleanup)."""
    accepted: asyncio.Queue = asyncio.Queue()

    async def on_conn(r, w):
        await accepted.put((r, w))

    server = await asyncio.start_server(on_conn, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    _, cw = await asyncio.open_connection("127.0.0.1", port)
    sr, sw = await accepted.get()

    async def cleanup():
        cw.close()
        sw.close()
        server.close()
        await server.wait_closed()

    return sr, cw, cleanup


async def test_round_trip_with_payload():
    sr, cw, cleanup = await socket_pair()
    try:
        payload = b"\x00\x01binary\xff" * 1000
        cw.write(encode_frame(FrameHeader(type=FrameType.CHAT_SEND, conversation_id="c1", metadata={"k": "v"}), payload))
        await cw.drain()
        h, p = await read_frame(sr, timeout=2)
        assert h.type == FrameType.CHAT_SEND
        assert h.conversation_id == "c1"
        assert h.metadata == {"k": "v"}
        assert h.payload_length == len(payload)
        assert p == payload
    finally:
        await cleanup()


async def test_fragmented_frame_one_byte_at_a_time():
    sr, cw, cleanup = await socket_pair()
    try:
        data = encode_frame(FrameHeader(type=FrameType.PING), b"hello")
        data += encode_frame(FrameHeader(type=FrameType.PONG), b"")  # second frame back-to-back

        async def dribble():
            for i in range(len(data)):
                cw.write(data[i : i + 1])
                await cw.drain()
                await asyncio.sleep(0)

        task = asyncio.create_task(dribble())
        h1, p1 = await read_frame(sr, timeout=5)
        h2, p2 = await read_frame(sr, timeout=5)
        await task
        assert (h1.type, p1) == (FrameType.PING, b"hello")
        assert (h2.type, p2) == (FrameType.PONG, b"")
    finally:
        await cleanup()


async def test_oversized_frame_rejected():
    sr, cw, cleanup = await socket_pair()
    try:
        cw.write(struct.pack(">I", 50 * 1024 * 1024))  # declares 50 MB
        await cw.drain()
        with pytest.raises(FrameTooLarge):
            await read_frame(sr, max_frame=1024 * 1024, timeout=2)
    finally:
        await cleanup()


async def test_encode_refuses_oversized():
    with pytest.raises(FrameTooLarge):
        encode_frame(FrameHeader(type=FrameType.FILE_CHUNK), b"x" * 2048, max_frame=1024)


def raw_frame(header_bytes: bytes, payload: bytes = b"") -> bytes:
    return struct.pack(">I", 2 + len(header_bytes) + len(payload)) + struct.pack(">H", len(header_bytes)) + header_bytes + payload


@pytest.mark.parametrize(
    "header",
    [
        b"{not json",
        json.dumps({"type": "NOPE"}).encode(),
        json.dumps({"type": "PING", "protocol_version": 99}).encode(),
        json.dumps({"type": "PING", "payload_length": 5}).encode(),  # length mismatch
        json.dumps({"type": "PING", "evil": 1}).encode(),  # extra field forbidden
    ],
)
async def test_bad_header_rejected_but_stream_stays_aligned(header):
    sr, cw, cleanup = await socket_pair()
    try:
        cw.write(raw_frame(header) + encode_frame(FrameHeader(type=FrameType.PING)))
        await cw.drain()
        with pytest.raises(FrameDecodeError):
            await read_frame(sr, timeout=2)
        h, _ = await read_frame(sr, timeout=2)  # next frame still readable
        assert h.type == FrameType.PING
    finally:
        await cleanup()


async def test_disconnect_mid_frame():
    sr, cw, cleanup = await socket_pair()
    try:
        data = encode_frame(FrameHeader(type=FrameType.PING), b"abcdef")
        cw.write(data[:7])
        await cw.drain()
        cw.close()
        with pytest.raises(ConnectionClosed):
            await read_frame(sr, timeout=2)
    finally:
        await cleanup()


async def test_read_timeout():
    sr, cw, cleanup = await socket_pair()
    try:
        with pytest.raises(asyncio.TimeoutError):
            await read_frame(sr, timeout=0.2)
    finally:
        await cleanup()
