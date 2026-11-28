"""Minimal RFC 5389 STUN client: Binding Request → XOR-MAPPED-ADDRESS (falls back to MAPPED-ADDRESS)."""
from __future__ import annotations

import asyncio
import os
import socket
import struct

MAGIC = 0x2112A442
BINDING_REQUEST = 0x0001
BINDING_SUCCESS = 0x0101
XOR_MAPPED_ADDRESS = 0x0020
MAPPED_ADDRESS = 0x0001
DEFAULT_SERVERS = [("stun.cloudflare.com", 3478), ("stun.l.google.com", 19302)]


def binding_request() -> tuple[bytes, bytes]:
    tid = os.urandom(12)
    return struct.pack(">HHI", BINDING_REQUEST, 0, MAGIC) + tid, tid


def parse_response(data: bytes, tid: bytes) -> tuple[str, int] | None:
    if len(data) < 20:
        return None
    mtype, mlen, magic = struct.unpack(">HHI", data[:8])
    if mtype != BINDING_SUCCESS or magic != MAGIC or data[8:20] != tid:
        return None
    pos, end, fallback = 20, min(len(data), 20 + mlen), None
    while pos + 4 <= end:
        atype, alen = struct.unpack(">HH", data[pos : pos + 4])
        val = data[pos + 4 : pos + 4 + alen]
        if atype in (XOR_MAPPED_ADDRESS, MAPPED_ADDRESS) and len(val) >= 8 and val[1] == 0x01:  # IPv4
            port = struct.unpack(">H", val[2:4])[0]
            ip = bytes(val[4:8])
            if atype == XOR_MAPPED_ADDRESS:
                port ^= MAGIC >> 16
                ip = bytes(a ^ b for a, b in zip(ip, struct.pack(">I", MAGIC)))
                return socket.inet_ntoa(ip), port
            fallback = (socket.inet_ntoa(ip), port)
        pos += 4 + alen + ((4 - alen % 4) % 4)
    return fallback


async def query(sock: socket.socket, server: tuple[str, int], timeout: float = 1.5, tries: int = 2) -> tuple[str, int] | None:
    """Send a Binding Request from `sock` (non-blocking UDP) and return our public (ip, port) as the server sees it."""
    loop = asyncio.get_running_loop()
    try:
        infos = await loop.getaddrinfo(server[0], server[1], family=socket.AF_INET, type=socket.SOCK_DGRAM)
    except OSError:
        return None
    addr = infos[0][4]
    for _ in range(tries):
        req, tid = binding_request()
        try:
            await loop.sock_sendto(sock, req, addr)
            end = loop.time() + timeout
            while (left := end - loop.time()) > 0:
                data, src = await asyncio.wait_for(loop.sock_recvfrom(sock, 2048), left)
                if src[0] == addr[0]:
                    r = parse_response(data, tid)
                    if r:
                        return r
        except (asyncio.TimeoutError, OSError):
            continue
    return None
