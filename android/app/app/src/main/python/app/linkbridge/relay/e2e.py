"""End-to-end encryption for relayed links — the relay only ever sees ciphertext.

1. Each side sends a fresh X25519 ephemeral public key.
2. Each side signs  "NEXORA-E2E-v1" ‖ pair ‖ eph(lower device id) ‖ eph(higher device id)  with its Ed25519 device key;
   the other side verifies with the PINNED (trusted) public key → no MITM, even by the relay.
3. HKDF-SHA256(X25519 shared secret, salt = SHA-256(transcript)) → two directional ChaCha20-Poly1305 keys.
4. Records: 8-byte big-endian counter ‖ AEAD(ciphertext). Nonce = 4 zero bytes ‖ counter. A reused or decreasing
   counter is rejected (replay / reordering through the relay).
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import struct

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.x25519 import X25519PrivateKey, X25519PublicKey
from cryptography.hazmat.primitives.ciphers.aead import ChaCha20Poly1305
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from ..identity.keys import Identity, verify

RECORD_MAX = 60 * 1024  # stays under the Worker relay's 64 KB message limit


class E2EError(Exception):
    pass


class RecordTransport:
    """send(bytes) / recv() -> bytes, one record each (WebSocket message or length-prefixed TCP record)."""

    async def send(self, data: bytes) -> None: ...
    async def recv(self) -> bytes: ...
    async def close(self) -> None: ...


class SecureChannel:
    def __init__(self, rt: RecordTransport, send_key: bytes, recv_key: bytes):
        self.rt = rt
        self.tx, self.rx = ChaCha20Poly1305(send_key), ChaCha20Poly1305(recv_key)
        self.tx_ctr = 0
        self.rx_last = -1

    async def send(self, plaintext: bytes) -> None:
        self.tx_ctr += 1
        nonce = b"\0\0\0\0" + struct.pack(">Q", self.tx_ctr)
        await self.rt.send(struct.pack(">Q", self.tx_ctr) + self.tx.encrypt(nonce, plaintext, None))

    async def recv(self) -> bytes:
        rec = await self.rt.recv()
        if len(rec) < 8 + 16:
            raise E2EError("short record")
        (ctr,) = struct.unpack(">Q", rec[:8])
        if ctr <= self.rx_last:
            raise E2EError(f"replayed or reordered record (counter {ctr} <= {self.rx_last})")
        try:
            pt = self.rx.decrypt(b"\0\0\0\0" + rec[:8], rec[8:], None)
        except InvalidTag:
            raise E2EError("record failed authentication") from None
        self.rx_last = ctr
        return pt


async def handshake(rt: RecordTransport, identity: Identity, peer_id: str, peer_pub: bytes, pair: str, timeout: float = 10.0) -> SecureChannel:
    eph = X25519PrivateKey.generate()
    my_eph = eph.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    await rt.send(json.dumps({"e2e": "eph", "pub": base64.b64encode(my_eph).decode()}).encode())
    m = json.loads(await asyncio.wait_for(rt.recv(), timeout))
    their_eph = base64.b64decode(m["pub"])
    if len(their_eph) != 32:
        raise E2EError("bad ephemeral key")
    lo, hi = (my_eph, their_eph) if identity.device_id < peer_id else (their_eph, my_eph)
    transcript = b"NEXORA-E2E-v1|" + pair.encode() + b"|" + lo + hi
    await rt.send(json.dumps({"e2e": "sig", "sig": base64.b64encode(identity.sign(transcript)).decode()}).encode())
    m = json.loads(await asyncio.wait_for(rt.recv(), timeout))
    if not verify(peer_pub, base64.b64decode(m["sig"]), transcript):
        raise E2EError("peer signature over the ephemeral keys is invalid (possible MITM)")
    shared = eph.exchange(X25519PublicKey.from_public_bytes(their_eph))
    okm = HKDF(algorithm=hashes.SHA256(), length=64, salt=hashlib.sha256(transcript).digest(), info=b"NEXORA-E2E-v1 keys").derive(shared)
    k_lo_hi, k_hi_lo = okm[:32], okm[32:]
    if identity.device_id < peer_id:
        return SecureChannel(rt, k_lo_hi, k_hi_lo)
    return SecureChannel(rt, k_hi_lo, k_lo_hi)


class _Transport(asyncio.Transport):
    def __init__(self, w: "ChannelWriter"):
        super().__init__()
        self.w = w

    def abort(self):
        asyncio.ensure_future(self.w.ch.rt.close())

    def get_extra_info(self, name, default=None):
        return self.w.get_extra_info(name, default)


class ChannelWriter:
    """StreamWriter look-alike so PeerLink can run unchanged over the encrypted relay channel."""

    def __init__(self, ch: SecureChannel, peer: tuple[str, int]):
        self.ch, self.buf, self.peer = ch, bytearray(), peer
        self.transport = _Transport(self)
        self.closed = False

    def write(self, data: bytes) -> None:
        self.buf += data

    async def drain(self) -> None:
        while self.buf:
            chunk = bytes(self.buf[:RECORD_MAX])
            del self.buf[:RECORD_MAX]
            await self.ch.send(chunk)

    def close(self) -> None:
        if not self.closed:
            self.closed = True
            asyncio.ensure_future(self._flush_close())

    async def _flush_close(self):
        try:
            await self.drain()
        except Exception:  # noqa: BLE001
            pass
        await self.ch.rt.close()

    async def wait_closed(self) -> None:
        return None

    def get_extra_info(self, name, default=None):
        return self.peer if name == "peername" else default


async def pump(ch: SecureChannel, reader: asyncio.StreamReader) -> None:
    try:
        while True:
            reader.feed_data(await ch.recv())
    except Exception:  # noqa: BLE001 — closed / tampered → EOF for the link
        reader.feed_eof()
