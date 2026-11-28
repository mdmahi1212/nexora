"""Offline mesh over REAL sockets: several gateways (each = SQLite + TCP broker + mesh) on loopback."""
import asyncio
import inspect
import json
import socket
import uuid

import pytest_asyncio

from app.db import Database
from app.diagnostics import EventLog
from app.mesh.manager import MeshManager, fingerprint
from app.models import FrameType
from app.tcp.broker import TcpBroker
from app.tcp.client import TcpClient
from app.udp.discovery import Discovery

KEY = "test-mesh-key-123"


class GW:
    def __init__(self, tmp, name, key=KEY, peer=False):
        self.peer = peer
        self.name = name
        self.gid = f"{name}-{uuid.uuid4().hex[:6]}"
        self.db = Database(str(tmp / f"{name}.db"))
        self.events = EventLog()
        self.key = key

    async def start(self, gid_prefix=""):
        if gid_prefix:
            self.gid = gid_prefix + self.gid
        await self.db.open()
        self.broker = TcpBroker(self.db, self.events, host="127.0.0.1", port=0, idle_timeout=30)
        await self.broker.start()
        self.mesh = MeshManager(self.db, self.events, self.broker, self.gid, self.name, self.key, dial_interval=0.2, ping_interval=5, peer_mode=self.peer)
        self.broker.mesh = self.mesh
        await self.mesh.start()
        return self

    async def stop(self):
        await self.mesh.stop()
        await self.broker.stop()
        await self.db.close()

    async def user(self, name):
        uid = str(uuid.uuid4())
        u = await self.db.upsert_user(uid, name)
        await self.db.set_home_gateway(uid, self.gid)
        await self.mesh.local("user", {**u, "home_gateway": self.gid})
        return uid, await self.db.create_session(uid, "test")

    async def client(self, token):
        c = await TcpClient("127.0.0.1", self.broker.port).connect()
        assert (await c.authenticate(token))["ok"]
        return c

    async def conversation(self, members):
        cid = str(uuid.uuid4())
        conv = await self.db.ensure_conversation(cid, members)
        await self.mesh.local("conversation", {"id": cid, "members": conv["members"], "kind": "DIRECT", "title": None, "cloud_linked": 0})
        return cid


async def until(cond, timeout=5.0):
    end = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < end:
        res = cond()
        if inspect.isawaitable(res):
            res = await res
        if res:
            return True
        await asyncio.sleep(0.05)
    return False


def chat(cid, text, mid=None):
    return json.dumps({"id": mid or str(uuid.uuid4()), "conversation_id": cid, "content": text, "content_type": "TEXT", "client_timestamp": 1}).encode()


@pytest_asyncio.fixture
async def gws(tmp_path):
    made = []

    async def make(name, key=KEY, peer=False):
        g = await GW(tmp_path, name, key, peer).start()
        made.append(g)
        return g

    yield make
    for g in made:
        await g.stop()


async def test_link_requires_same_key(gws):
    a, b, evil = await gws("A"), await gws("B"), await gws("Evil", key="other-key")
    assert await a.mesh.dial("127.0.0.1", b.broker.port)
    assert await until(lambda: a.gid in b.mesh.links and b.gid in a.mesh.links)
    assert not await evil.mesh.dial("127.0.0.1", b.broker.port), "different key must be refused"
    assert evil.gid not in b.mesh.links and b.mesh.rejected + evil.mesh.rejected >= 1
    assert not await a.mesh.dial("127.0.0.1", b.broker.port), "no duplicate link for the same pair"


async def test_cross_gateway_chat_delivery_and_receipt(gws):
    a, b = await gws("A"), await gws("B")
    await a.mesh.dial("127.0.0.1", b.broker.port)
    alice, ta = await a.user("Alice")
    bob, tb = await b.user("Bob")
    assert await until(lambda: a.db.get_user(bob)) and await until(lambda: b.db.get_user(alice))
    cid = await a.conversation([alice, bob])
    assert await until(lambda: b.db.get_conversation(cid))
    ca, cb = await a.client(ta), await b.client(tb)

    # presence crosses the mesh
    assert await until(lambda: bob in a.broker.online_user_ids())
    mid = str(uuid.uuid4())
    await ca.send(FrameType.CHAT_SEND, chat(cid, "hello over the mesh", mid), conversation_id=cid)
    h, _ = await ca.recv_type(FrameType.CHAT_ACK)
    assert h.metadata["status"] == "PERSISTED"
    h, p = await cb.recv_type(FrameType.CHAT_DELIVER)
    assert json.loads(p)["id"] == mid and json.loads(p)["sender_id"] == alice
    await cb.send(FrameType.CHAT_ACK, metadata={"message_id": mid, "status": "READ"})
    h, _ = await ca.recv_type(FrameType.CHAT_ACK, timeout=5)
    assert h.metadata == {"message_id": mid, "status": "READ", "by": bob}
    assert (await a.db.get_message(mid))["delivery_status"] == "READ"
    await ca.close()
    await cb.close()


async def test_store_and_forward_when_link_is_down(gws):
    a, b = await gws("A"), await gws("B")
    await a.mesh.dial("127.0.0.1", b.broker.port)
    alice, ta = await a.user("Alice")
    bob, tb = await b.user("Bob")
    assert await until(lambda: a.db.get_user(bob))
    cid = await a.conversation([alice, bob])
    assert await until(lambda: b.db.get_conversation(cid))

    # cut the link (no internet, no LAN path) — A keeps working and queues in its journal
    for link in list(a.mesh.links.values()):
        await link.close()
    assert await until(lambda: not a.mesh.links and not b.mesh.links)
    ca = await a.client(ta)
    ids = []
    for i in range(3):
        mid = str(uuid.uuid4())
        ids.append(mid)
        await ca.send(FrameType.CHAT_SEND, chat(cid, f"queued {i}", mid))
        await ca.recv_type(FrameType.CHAT_ACK)
    assert all([await b.db.get_message(m) is None for m in ids]), "B can't have them yet"

    # link comes back → catch-up via SYNC_REQUEST{since}; Bob's device was offline too → backlog on connect
    await a.mesh.dial("127.0.0.1", b.broker.port)
    assert await until(lambda: all_present(b, ids))
    cb = await b.client(tb)
    got = []
    for _ in ids:
        _, p = await cb.recv_type(FrameType.CHAT_DELIVER, timeout=5)
        got.append(json.loads(p)["id"])
    assert got == ids, "delivered exactly once each, in order"
    assert (await b.db.stats())["messages"] == 3
    await ca.close()
    await cb.close()


async def all_present(gw, ids):
    return all([await gw.db.get_message(m) is not None for m in ids])


async def test_multi_hop_relay_and_no_duplicates(gws):
    # A and C can't see each other (different subnets); B bridges both.
    a, b, c = await gws("A"), await gws("B"), await gws("C")
    await a.mesh.dial("127.0.0.1", b.broker.port)
    await c.mesh.dial("127.0.0.1", b.broker.port)
    assert a.gid not in c.mesh.links and c.gid not in a.mesh.links
    alice, ta = await a.user("Alice")
    carol, tc = await c.user("Carol")
    assert await until(lambda: a.db.get_user(carol)) and await until(lambda: c.db.get_user(alice))
    cid = await a.conversation([alice, carol])
    assert await until(lambda: c.db.get_conversation(cid))
    ca, cc = await a.client(ta), await c.client(tc)
    assert await until(lambda: carol in a.broker.online_user_ids()), "presence relayed over two hops"
    mid = str(uuid.uuid4())
    await ca.send(FrameType.CHAT_SEND, chat(cid, "A → B → C", mid))
    assert (await ca.recv_type(FrameType.CHAT_ACK))[0].metadata["status"] == "PERSISTED"
    _, p = await cc.recv_type(FrameType.CHAT_DELIVER, timeout=5)
    assert json.loads(p)["id"] == mid
    await cc.send(FrameType.CHAT_ACK, metadata={"message_id": mid, "status": "DELIVERED"})
    h, _ = await ca.recv_type(FrameType.CHAT_ACK, timeout=5)
    assert h.metadata["status"] == "DELIVERED" and h.metadata["by"] == carol, "receipt travels back two hops"

    # replay everything again (reconnect C) → still exactly one copy everywhere
    for link in list(c.mesh.links.values()):
        await link.close()
    await until(lambda: not c.mesh.links)
    await c.mesh.dial("127.0.0.1", b.broker.port)
    await asyncio.sleep(0.5)
    for g in (a, b, c):
        assert (await g.db.stats())["messages"] == 1
    await ca.close()
    await cc.close()


def free_udp():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


async def test_udp_discovery_creates_tcp_link_automatically(gws):
    a, b = await gws("A"), await gws("B")
    pa, pb = free_udp(), free_udp()
    fp = fingerprint(KEY)
    da = Discovery(a.gid, "A", 8765, a.broker.port, pa, a.events, broadcast_addr="127.0.0.1", target_ports=[pb], heartbeat=0.3, bind_host="127.0.0.1", mesh_fp=fp)
    db_ = Discovery(b.gid, "B", 8765, b.broker.port, pb, b.events, broadcast_addr="127.0.0.1", target_ports=[pa], heartbeat=0.3, bind_host="127.0.0.1", mesh_fp=fp)
    for d, g in ((da, a), (db_, b)):
        d.on_peer, d.on_peer_gone = g.mesh.on_peer, g.mesh.on_peer_gone
    await da.start()
    await db_.start()
    try:
        assert await until(lambda: b.gid in a.mesh.links and a.gid in b.mesh.links, timeout=8), "UDP found the peer, TCP link came up"
        assert any(e["kind"] == "link_up" for e in a.events.list())
    finally:
        await da.stop()
        await db_.stop()


async def test_mesh_disabled_without_key(gws):
    a = await gws("A", key="")
    b = await gws("B")
    assert not a.mesh.enabled
    assert not await b.mesh.dial("127.0.0.1", a.broker.port)


async def test_peer_mode_only_members_get_messages(gws):
    """Zero-setup app mode: every device is a node; a chat travels only between its members' devices."""
    a, b, c = await gws("A", peer=True), await gws("B", peer=True), await gws("C", peer=True)
    alice, ta = await a.user("Alice")
    bob, tb = await b.user("Bob")
    carol, _ = await c.user("Carol")
    for x, y in ((a, b), (a, c), (b, c)):
        await x.mesh.dial("127.0.0.1", y.broker.port)
    assert await until(lambda: len(a.mesh.links) == 2 and len(b.mesh.links) == 2 and len(c.mesh.links) == 2)
    assert await until(lambda: c.db.get_user(alice)) and await until(lambda: a.db.get_user(bob))  # nearby directory
    cid = await a.conversation([alice, bob])
    assert await until(lambda: b.db.get_conversation(cid))
    cb = await b.client(tb)
    ca = await a.client(ta)
    mid = str(uuid.uuid4())
    await ca.send(FrameType.CHAT_SEND, chat(cid, "private hi", mid), conversation_id=cid)
    got = await cb.recv_type(FrameType.CHAT_DELIVER, timeout=5)
    assert json.loads(got[1])["id"] == mid
    await asyncio.sleep(0.5)
    assert not await c.db.get_conversation(cid) and not await c.db.get_message(mid), "non-member device must not get it"
    await ca.close(); await cb.close()


async def test_nearby_lists_people_on_linked_devices(gws):
    """People Near Me (LAN) data: users homed on linked peer devices show up with the link's RTT."""
    a, b = await gws("A", peer=True), await gws("B", peer=True)
    alice, _ = await a.user("Alice")
    bob, _ = await b.user("Bob")
    await a.mesh.dial("127.0.0.1", b.broker.port)
    assert await until(lambda: bob in a.mesh.links[b.gid].users if b.gid in a.mesh.links else False)
    await a.mesh.ping_all()
    assert await until(lambda: a.mesh.links[b.gid].rtt_ms is not None)


async def test_live_channel_and_udp_voice_between_devices(gws):
    """Live channel: a control message crosses the mesh TCP link; voice frames cross UDP with seq/loss stats."""
    from app.live import LiveHub

    a, b = await gws("A", peer=True), await gws("B", peer=True)
    hubs = []
    for g in (a, b):
        h = LiveHub(g.mesh, 0)
        await h.start()
        g.mesh.live, g.mesh.live_udp = h, h.udp_port
        hubs.append(h)
    ha, hb = hubs
    alice, _ = await a.user("Alice")
    bob, _ = await b.user("Bob")
    await a.mesh.dial("127.0.0.1", b.broker.port)
    assert await until(lambda: b.gid in a.mesh.links and bob in a.mesh.links[b.gid].users)

    class FakeWS:
        def __init__(self):
            self.text, self.bin = [], []

        async def send_text(self, t):
            self.text.append(json.loads(t))

        async def send_bytes(self, b):
            self.bin.append(b)

    wb = FakeWS()
    hb.attach(bob, wb)
    n = await ha.send({"id": alice, "display_name": "Alice"}, bob, "call.offer", {"sdp": "x"})
    assert n == 1 and await until(lambda: wb.text and wb.text[0]["kind"] == "call.offer")
    import struct as _s
    for seq in (1, 2, 5):  # 3 and 4 "lost"
        await ha.voice_from_browser(alice, "*", _s.pack(">I", seq) + b"\x7f" * 160)
    assert await until(lambda: len(wb.bin) == 3)
    assert hb.stats[alice]["received"] == 3 and hb.stats[alice]["lost"] == 2
    for h in hubs:
        h.stop()
