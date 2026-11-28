"""NEXORA TCP wire format.

    [4B uint32 BE total_len][2B uint16 BE header_len][header_len B JSON header][payload]

total_len counts every byte AFTER the 4-byte length prefix: 2 + header_len + payload_len.
The JSON header is validated with Pydantic (FrameHeader) and must declare payload_length
equal to the actual payload size.
"""
from __future__ import annotations

import asyncio
import struct

from pydantic import ValidationError

from ..models import FrameHeader

_TOTAL = struct.Struct(">I")
_HLEN = struct.Struct(">H")
CHUNK_SIZE = 256 * 1024
DEFAULT_MAX_FRAME = 1024 * 1024 + CHUNK_SIZE  # 1 MB + one file chunk


class FrameError(Exception):
    """Base class for framing errors."""


class FrameTooLarge(FrameError):
    """Declared length exceeds the limit. Stream can't be trusted afterwards — close it."""


class FrameDecodeError(FrameError):
    """Length prefix was fine but the content was malformed. Stream is still aligned."""


class ConnectionClosed(FrameError):
    """Peer closed the connection (cleanly or mid-frame)."""


def encode_frame(header: FrameHeader | dict, payload: bytes = b"", max_frame: int = DEFAULT_MAX_FRAME) -> bytes:
    if isinstance(header, dict):
        header = FrameHeader(**header)
    header = header.model_copy(update={"payload_length": len(payload)})
    hb = header.model_dump_json(exclude_none=True).encode("utf-8")
    if len(hb) > 0xFFFF:
        raise FrameTooLarge(f"header {len(hb)} B > 65535")
    total = 2 + len(hb) + len(payload)
    if total > max_frame:
        raise FrameTooLarge(f"frame {total} B > max {max_frame}")
    return _TOTAL.pack(total) + _HLEN.pack(len(hb)) + hb + payload


async def read_frame(
    reader: asyncio.StreamReader,
    max_frame: int = DEFAULT_MAX_FRAME,
    timeout: float | None = None,
) -> tuple[FrameHeader, bytes]:
    """Read exactly one frame. Handles partial reads via readexactly().

    Raises ConnectionClosed, FrameTooLarge, FrameDecodeError, or asyncio.TimeoutError.
    """
    try:
        prefix = await asyncio.wait_for(reader.readexactly(4), timeout)
    except asyncio.IncompleteReadError as e:
        raise ConnectionClosed("eof" if not e.partial else "eof mid-prefix") from None
    (total,) = _TOTAL.unpack(prefix)
    if total < 2:
        raise FrameTooLarge(f"invalid total_len {total}")
    if total > max_frame:
        raise FrameTooLarge(f"frame {total} B > max {max_frame}")
    try:
        body = await asyncio.wait_for(reader.readexactly(total), timeout)
    except asyncio.IncompleteReadError:
        raise ConnectionClosed("eof mid-frame") from None

    (hlen,) = _HLEN.unpack_from(body, 0)
    if hlen == 0 or hlen > total - 2:
        raise FrameDecodeError(f"header_len {hlen} out of range")
    header_bytes = body[2 : 2 + hlen]
    payload = body[2 + hlen :]
    try:
        header = FrameHeader.model_validate_json(header_bytes)
    except ValidationError as e:
        raise FrameDecodeError(f"bad header: {e.error_count()} error(s): {e.errors()[0]['msg']}") from None
    if header.payload_length != len(payload):
        raise FrameDecodeError(f"payload_length {header.payload_length} != actual {len(payload)}")
    return header, payload
