"""QUIC (aioquic, TLS 1.3, ALPN nexora/1) over the already-punched UDP socket. The peer cert is pinned like on TCP.
Lower device id = QUIC server, higher = client. LinkBridge frames ride one bidirectional QUIC stream unchanged."""
from __future__ import annotations

import asyncio
import hashlib
import socket

from aioquic.asyncio.protocol import QuicConnectionProtocol
from aioquic.asyncio.server import QuicServer
from aioquic.quic.configuration import QuicConfiguration
from aioquic.quic.connection import QuicConnection
from cryptography import x509
from cryptography.hazmat.primitives import serialization

from ..identity.keys import Identity
from ..p2p.peer_link import PeerLink

ALPN = ["nexora/1"]


def _server_config(identity: Identity) -> QuicConfiguration:
    cfg = QuicConfiguration(is_client=False, alpn_protocols=ALPN, idle_timeout=60.0)
    cfg.certificate = x509.load_pem_x509_certificate(identity.cert_pem)
    cfg.private_key = identity.key
    return cfg


async def quic_server(sock: socket.socket, identity: Identity, timeout: float = 10.0) -> tuple[PeerLink, QuicServer]:
    loop = asyncio.get_running_loop()
    got: asyncio.Future = loop.create_future()

    def handler(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        if not got.done():
            got.set_result((reader, writer))

    transport, server = await loop.create_datagram_endpoint(lambda: QuicServer(configuration=_server_config(identity), stream_handler=handler), sock=sock)
    try:
        reader, writer = await asyncio.wait_for(got, timeout)
    except asyncio.TimeoutError:
        transport.close()
        raise
    link = PeerLink(reader, writer, "in", identity.cert_sha256, transport_kind="QUIC")
    link._quic_close = transport.close
    return link, server


async def quic_client(sock: socket.socket, addr: tuple[str, int], timeout: float = 10.0) -> PeerLink:
    loop = asyncio.get_running_loop()
    cfg = QuicConfiguration(is_client=True, alpn_protocols=ALPN, idle_timeout=60.0)
    cfg.verify_mode = __import__("ssl").CERT_NONE  # self-signed device cert → pinned below
    conn = QuicConnection(configuration=cfg)
    transport, proto = await loop.create_datagram_endpoint(lambda: QuicConnectionProtocol(conn), sock=sock)
    try:
        proto.connect(addr)
        await asyncio.wait_for(proto.wait_connected(), timeout)
        cert = conn.tls._peer_certificate  # aioquic keeps the server's leaf cert here
        der = cert.public_bytes(serialization.Encoding.DER)
        reader, writer = await proto.create_stream()
    except BaseException:
        transport.close()
        raise
    link = PeerLink(reader, writer, "out", hashlib.sha256(der).hexdigest(), transport_kind="QUIC")
    link.remote = addr
    link._quic_close = lambda: (proto.close(), transport.close())
    return link
