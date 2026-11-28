"""TLS 1.3 peer links (port 8768) with cert pinning + Ed25519 mutual authentication inside the tunnel.

Client → HELLO{device_id,name,versions,nonce,pub}   Server → HELLO{…}
Both pick the highest common version (else ERROR VERSION_UNSUPPORTED).
Client pins: SHA-256(server cert DER) must equal the trusted peer's stored cert fingerprint.
AUTH_RESPONSE: each side signs "NEXORA-AUTH-v1" ‖ own_nonce ‖ peer_nonce ‖ server_cert_sha256; the other side
verifies with the stored key (trusted) or — only for the pairing flow — the key from HELLO (proves possession).
"""
from __future__ import annotations

import asyncio
import base64
import hashlib
import os
import ssl
import time
from collections import OrderedDict

from ...tcp.framing import ConnectionClosed, FrameError
from ..identity.keys import Identity, device_id_for, verify
from ..protocol import SUPPORTED, LbType, encode, pick_version, read

AUTH_CONTEXT = b"NEXORA-AUTH-v1"
HANDSHAKE_TIMEOUT = 10.0


class AuthError(Exception):
    def __init__(self, code: str, msg: str = ""):
        super().__init__(f"{code}: {msg}" if msg else code)
        self.code = code


def server_context(identity: Identity) -> ssl.SSLContext:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_3
    ctx.load_cert_chain(identity.cert_path, identity.key_path)
    return ctx


def client_context() -> ssl.SSLContext:
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_3
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE  # self-signed device certs: we PIN the cert hash instead (see handshake)
    return ctx


def _auth_bytes(own_nonce: bytes, peer_nonce: bytes, cert_sha256: str) -> bytes:
    return AUTH_CONTEXT + own_nonce + peer_nonce + bytes.fromhex(cert_sha256)


class PeerLink:
    def __init__(self, reader: asyncio.StreamReader, writer, direction: str, server_cert_sha256: str, transport_kind: str = "TCP"):
        self.reader, self.writer, self.direction = reader, writer, direction
        self.kind = transport_kind  # TCP | QUIC | RELAY
        self._quic_close = None
        self.server_cert_sha256 = server_cert_sha256
        self.peer_id = self.peer_name = self.peer_pub_b64 = self.version = ""
        self.trusted = False
        self.session_id = base64.urlsafe_b64encode(os.urandom(9)).decode()
        self.my_id = ""
        self.seq = 0
        self.last_rx = time.time()
        self.rtt_ms: float | None = None
        self.established_at = 0.0
        self.setup_ms = 0.0
        self.bytes_out = self.bytes_in = 0
        self._wlock = asyncio.Lock()
        self.closed = False
        peer = writer.get_extra_info("peername") or ("?", 0)
        self.remote = (peer[0], peer[1])
        self.dialer_id = ""  # device id of the side that opened the TCP connection (dedupe rule)

    @property
    def transport_label(self) -> str:
        return {"QUIC": "CONNECTED_DIRECT_QUIC", "RELAY": "CONNECTED_RELAY"}.get(self.kind, "CONNECTED_DIRECT_TCP")

    @property
    def tls_version(self) -> str | None:
        obj = self.writer.get_extra_info("ssl_object") if self.kind == "TCP" else None
        return obj.version() if obj else ("TLS 1.3 (QUIC)" if self.kind == "QUIC" else ("E2E ChaCha20-Poly1305" if self.kind == "RELAY" else None))

    async def send(self, t: LbType, payload: bytes = b"", **fields) -> None:
        if self.closed:
            raise ConnectionClosed("link closed")
        async with self._wlock:
            self.seq += 1
            data = encode(t, payload, session_id=self.session_id, sender_device_id=self.my_id, seq=self.seq, **fields)
            self.writer.write(data)
            await self.writer.drain()  # backpressure
            self.bytes_out += len(data)

    async def recv(self, timeout: float | None = None) -> tuple[dict, bytes]:
        h, p = await read(self.reader, timeout=timeout)
        self.last_rx = time.time()
        self.bytes_in += len(p) + 64
        return h, p

    async def close(self, reason: str = "") -> None:
        if self.closed:
            return
        self.closed = True
        try:
            if reason:
                self.writer.write(encode(LbType.DISCONNECT, reason=reason[:200]))
            self.writer.close()
            if self.kind == "TCP":
                await asyncio.wait_for(self.writer.wait_closed(), 2)
        except Exception:  # noqa: BLE001
            pass
        if self._quic_close:
            try:
                self._quic_close()
            except Exception:  # noqa: BLE001
                pass
        if self.kind != "TCP":  # QUIC stream / relay channel: wake our own reader loop so the link is torn down
            try:
                self.reader.feed_eof()
            except Exception:  # noqa: BLE001
                pass


class NonceCache:
    """Single-use nonces (replay protection) — bounded LRU."""

    def __init__(self, size: int = 4096):
        self.seen: OrderedDict[bytes, None] = OrderedDict()
        self.size = size

    def use(self, n: bytes) -> bool:
        if n in self.seen:
            return False
        self.seen[n] = None
        if len(self.seen) > self.size:
            self.seen.popitem(last=False)
        return True


def _hello(identity: Identity, name: str, nonce: bytes, via: str = "lan") -> dict:
    return {"device_id": identity.device_id, "name": name, "versions": SUPPORTED, "nonce": base64.b64encode(nonce).decode(), "pub": identity.pub_b64, "via": via}


def _parse_hello(h: dict) -> tuple[str, str, bytes, str, bytes, list]:
    try:
        pub = base64.b64decode(h["pub"], validate=True)
        nonce = base64.b64decode(h["nonce"], validate=True)
        did = str(h["device_id"])
    except Exception:  # noqa: BLE001
        raise AuthError("BAD_HELLO") from None
    if len(nonce) != 32 or len(pub) != 32 or device_id_for(pub) != did:
        raise AuthError("BAD_HELLO", "device id does not match its key")
    return did, str(h.get("name", "?"))[:64], pub, h["pub"], nonce, h.get("versions") or []


async def _expect(link: PeerLink, t: LbType) -> tuple[dict, bytes]:
    h, p = await link.recv(timeout=HANDSHAKE_TIMEOUT)
    if h["type"] == LbType.ERROR.value:
        raise AuthError(h.get("code", "ERROR"), h.get("message", ""))
    if h["type"] != t.value:
        raise AuthError("PROTOCOL", f"expected {t.value}, got {h['type']}")
    return h, p


async def client_handshake(link: PeerLink, identity: Identity, name: str, store, allow_untrusted: bool, via: str = "lan") -> None:
    """Outbound side. Raises AuthError on any failure (caller closes the link)."""
    link.my_id = link.dialer_id = identity.device_id
    nonce = os.urandom(32)
    t0 = time.perf_counter()
    await link.send(LbType.HELLO, **_hello(identity, name, nonce, via))
    h, _ = await _expect(link, LbType.HELLO)
    did, pname, pub, pub_b64, pnonce, versions = _parse_hello(h)
    if not (ver := pick_version(versions)):
        await link.send(LbType.ERROR, code="VERSION_UNSUPPORTED", message=f"we speak {SUPPORTED}")
        raise AuthError("VERSION_UNSUPPORTED")
    peer = await store.peer(did)
    if peer and peer["status"] == "blocked":
        raise AuthError("BLOCKED")
    trusted = bool(peer and peer["status"] == "trusted")
    if trusted:
        if peer["cert_sha256"] != link.server_cert_sha256:
            raise AuthError("PIN_MISMATCH", "server certificate does not match the paired device")
        if peer["pub_b64"] != pub_b64:
            raise AuthError("KEY_MISMATCH")
    elif not allow_untrusted:
        raise AuthError("UNTRUSTED")
    await link.send(LbType.AUTH_RESPONSE, sig=base64.b64encode(identity.sign(_auth_bytes(nonce, pnonce, link.server_cert_sha256))).decode())
    h, _ = await _expect(link, LbType.AUTH_RESPONSE)
    if not verify(pub, base64.b64decode(h.get("sig", "")), _auth_bytes(pnonce, nonce, link.server_cert_sha256)):
        raise AuthError("BAD_SIGNATURE")
    link.peer_id, link.peer_name, link.peer_pub_b64, link.version, link.trusted = did, pname, pub_b64, ver, trusted
    link.setup_ms = (time.perf_counter() - t0) * 1000
    link.established_at = time.time()


async def server_handshake(link: PeerLink, identity: Identity, name: str, store, nonces: NonceCache) -> None:
    """Inbound side. Untrusted (but key-proven) peers get trusted=False: they may only send PAIR_REQUEST."""
    link.my_id = identity.device_id
    t0 = time.perf_counter()
    h, _ = await _expect(link, LbType.HELLO)
    did, pname, pub, pub_b64, pnonce, versions = _parse_hello(h)
    link.dialer_id = did
    if h.get("via") == "internet" and link.kind == "TCP":
        link.path_label = "TLS/TCP direct (internet)"
    if not nonces.use(pnonce):
        await link.send(LbType.ERROR, code="REPLAY", message="nonce already used")
        raise AuthError("REPLAY")
    if not (ver := pick_version(versions)):
        await link.send(LbType.ERROR, code="VERSION_UNSUPPORTED", message=f"we speak {SUPPORTED}")
        raise AuthError("VERSION_UNSUPPORTED")
    peer = await store.peer(did)
    if peer and peer["status"] == "blocked":
        await link.send(LbType.ERROR, code="BLOCKED")
        raise AuthError("BLOCKED")
    trusted = bool(peer and peer["status"] == "trusted")
    if trusted and peer["pub_b64"] != pub_b64:
        await link.send(LbType.ERROR, code="KEY_MISMATCH")
        raise AuthError("KEY_MISMATCH")
    nonce = os.urandom(32)
    await link.send(LbType.HELLO, **_hello(identity, name, nonce))
    h, _ = await _expect(link, LbType.AUTH_RESPONSE)
    if not verify(pub, base64.b64decode(h.get("sig", "")), _auth_bytes(pnonce, nonce, identity.cert_sha256)):
        await link.send(LbType.ERROR, code="BAD_SIGNATURE")
        raise AuthError("BAD_SIGNATURE")
    await link.send(LbType.AUTH_RESPONSE, sig=base64.b64encode(identity.sign(_auth_bytes(nonce, pnonce, identity.cert_sha256))).decode())
    link.peer_id, link.peer_name, link.peer_pub_b64, link.version, link.trusted = did, pname, pub_b64, ver, trusted
    link.setup_ms = (time.perf_counter() - t0) * 1000
    link.established_at = time.time()


async def dial(host: str, port: int, identity: Identity, name: str, store, allow_untrusted: bool = False, timeout: float = 5.0, via: str = "lan") -> PeerLink:
    reader, writer = await asyncio.wait_for(asyncio.open_connection(host, port, ssl=client_context(), server_hostname=None), timeout)
    der = writer.get_extra_info("ssl_object").getpeercert(binary_form=True)
    link = PeerLink(reader, writer, "out", hashlib.sha256(der).hexdigest())
    try:
        await client_handshake(link, identity, name, store, allow_untrusted, via)
    except (AuthError, FrameError, asyncio.TimeoutError, OSError):
        await link.close()
        raise
    return link
