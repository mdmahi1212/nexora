"""LinkBridge wire protocol `lb/1`.

Same byte layout as NEXORA frames ([4B total][2B header_len][JSON header][payload], the length structs and
error classes are imported from tcp/framing.py) but with its own header model and type enum, so NEXORA's
broker protocol is untouched. Integrity/authentication come from TLS (LAN) — no MAC inside frames.
"""
from __future__ import annotations

import asyncio
import json
import time
import uuid
from enum import Enum

from ..tcp.framing import _HLEN, _TOTAL, DEFAULT_MAX_FRAME, ConnectionClosed, FrameDecodeError, FrameTooLarge

VERSION = "lb/1"
SUPPORTED = [VERSION]


class LbType(str, Enum):
    HELLO = "HELLO"
    PAIR_REQUEST = "PAIR_REQUEST"
    PAIR_RESPONSE = "PAIR_RESPONSE"
    AUTH_CHALLENGE = "AUTH_CHALLENGE"
    AUTH_RESPONSE = "AUTH_RESPONSE"
    HEARTBEAT = "HEARTBEAT"
    CHAT_MESSAGE = "CHAT_MESSAGE"
    CHAT_ACK = "CHAT_ACK"
    FILE_OFFER = "FILE_OFFER"
    FILE_ACCEPT = "FILE_ACCEPT"
    FILE_REJECT = "FILE_REJECT"
    FILE_PAUSE = "FILE_PAUSE"
    FILE_RESUME = "FILE_RESUME"
    FILE_START = "FILE_START"
    FILE_CHUNK = "FILE_CHUNK"
    FILE_ACK = "FILE_ACK"
    FILE_COMPLETE = "FILE_COMPLETE"
    FILE_CANCEL = "FILE_CANCEL"
    SYNC_INDEX = "SYNC_INDEX"
    SYNC_PULL = "SYNC_PULL"
    SYNC_PUSH = "SYNC_PUSH"
    CONNECTION_REQUEST = "CONNECTION_REQUEST"
    CONNECTION_RESPONSE = "CONNECTION_RESPONSE"
    ERROR = "ERROR"
    DISCONNECT = "DISCONNECT"


_TYPES = {t.value for t in LbType}


def encode(type_: LbType, payload: bytes = b"", max_frame: int = DEFAULT_MAX_FRAME, **fields) -> bytes:
    header = {"v": VERSION, "type": type_.value, "message_id": fields.pop("message_id", None) or str(uuid.uuid4()), "timestamp": int(time.time() * 1000), **fields, "payload_length": len(payload)}
    hb = json.dumps(header, separators=(",", ":")).encode()
    if len(hb) > 0xFFFF:
        raise FrameTooLarge("header too large")
    total = 2 + len(hb) + len(payload)
    if total > max_frame:
        raise FrameTooLarge(f"frame {total} B > max {max_frame}")
    return _TOTAL.pack(total) + _HLEN.pack(len(hb)) + hb + payload


async def read(reader: asyncio.StreamReader, max_frame: int = DEFAULT_MAX_FRAME, timeout: float | None = None) -> tuple[dict, bytes]:
    try:
        prefix = await asyncio.wait_for(reader.readexactly(4), timeout)
    except asyncio.IncompleteReadError:
        raise ConnectionClosed("eof") from None
    (total,) = _TOTAL.unpack(prefix)
    if total < 2 or total > max_frame:
        raise FrameTooLarge(f"invalid frame length {total}")
    try:
        body = await asyncio.wait_for(reader.readexactly(total), timeout)
    except asyncio.IncompleteReadError:
        raise ConnectionClosed("eof mid-frame") from None
    (hlen,) = _HLEN.unpack_from(body, 0)
    if hlen == 0 or hlen > total - 2:
        raise FrameDecodeError("header_len out of range")
    try:
        h = json.loads(body[2 : 2 + hlen])
    except ValueError:
        raise FrameDecodeError("header is not JSON") from None
    payload = body[2 + hlen :]
    if not isinstance(h, dict) or h.get("type") not in _TYPES:
        raise FrameDecodeError(f"unknown frame type {h.get('type') if isinstance(h, dict) else '?'}")
    if h.get("payload_length") != len(payload):
        raise FrameDecodeError("payload_length mismatch")
    return h, payload


def pick_version(theirs: list) -> str | None:
    common = [v for v in SUPPORTED if v in (theirs or [])]
    return max(common) if common else None
