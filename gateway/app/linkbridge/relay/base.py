"""Relay fallback: a RecordTransport through a relay + the E2E channel → a PeerLink labeled CONNECTED_RELAY."""
from __future__ import annotations

import asyncio
import base64

from ..p2p.peer_link import PeerLink
from .e2e import ChannelWriter, handshake, pump


async def link_over(rt, identity, peer: dict, pair: str, relay_name: str) -> PeerLink:
    ch = await handshake(rt, identity, peer["device_id"], base64.b64decode(peer["pub_b64"]), pair)
    reader = asyncio.StreamReader(limit=4 * 1024 * 1024)
    writer = ChannelWriter(ch, (relay_name, 0))
    link = PeerLink(reader, writer, "out" if identity.device_id < peer["device_id"] else "in", "", transport_kind="RELAY")
    link.peer_id, link.peer_name, link.peer_pub_b64, link.version, link.trusted = peer["device_id"], peer["name"], peer["pub_b64"], "lb/1", True
    link.my_id = identity.device_id
    link.dialer_id = min(identity.device_id, peer["device_id"])
    link.remote = (relay_name, 0)
    link.relay_name = relay_name
    link._pump = asyncio.ensure_future(pump(ch, reader))
    return link
