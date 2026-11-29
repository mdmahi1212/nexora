"""Network Lab over REAL sockets: topology gossip (multi-hop map), message hops, speed duel (TCP + UDP), X-ray capture."""
import asyncio
import json
import uuid

from app.live import LiveHub
from app.models import FrameType
from app.netlab import HIDDEN, SpeedTests, capture
from app.tcp.client import TcpClient
from tests.test_app import client, session  # noqa: F401 — client is a fixture
from tests.test_mesh import chat, gws, until  # noqa: F401 — gws is a fixture


async def test_map_learns_two_hop_nodes_and_message_hops(gws):  # noqa: F811
    a, b, c = await gws("A"), await gws("B"), await gws("C")
    await a.mesh.dial("127.0.0.1", b.broker.port)
    await c.mesh.dial("127.0.0.1", b.broker.port)
    assert c.gid not in a.mesh.links
    for link in (*a.mesh.links.values(), *c.mesh.links.values()):
        assert "topo" in link.caps and "speed" in link.caps, "capabilities announced in HELLO"

    # C → B (B learns C's name), then B → A (A learns edge B–C via gossip)
    await c.mesh.ping_all(wait=0.3)
    await b.mesh.ping_all(wait=0.3)  # measures B–C RTT
    await b.mesh.ping_all(wait=0.3)  # …and gossips it to A
    topo = await a.mesh.topology()
    nodes = {n["id"]: n for n in topo["nodes"]}
    assert nodes[a.gid]["me"] and nodes[b.gid]["hops"] == 1
    assert c.gid in nodes and nodes[c.gid]["hops"] == 2 and nodes[c.gid]["name"] == "C"
    edge = next(e for e in topo["edges"] if {e["a"], e["b"]} == {b.gid, c.gid})
    assert not edge["direct"] and edge["rtt_ms"] is not None
    assert next(e for e in topo["edges"] if {e["a"], e["b"]} == {a.gid, b.gid})["direct"]

    # a message A → C shows up as hops A→B at A and B→C at B (kinds only, no content)
    alice, ta = await a.user("Alice")
    carol, _ = await c.user("Carol")
    assert await until(lambda: c.db.get_user(alice)) and await until(lambda: a.db.get_user(carol))
    cid = await a.conversation([alice, carol])
    ca = await a.client(ta)
    head = a.mesh._flow_seq
    await ca.send(FrameType.CHAT_SEND, chat(cid, "secret words"))
    await ca.recv_type(FrameType.CHAT_ACK)
    assert await until(lambda: any(f["kind"] == "message" and f["to"] == c.gid for f in b.mesh.flows))
    flows = (await a.mesh.topology(since_flow=head))["flows"]
    assert any(f["kind"] == "message" and f["from"] == a.gid and f["to"] == b.gid for f in flows)
    assert "secret" not in json.dumps(flows)
    await ca.close()


async def _hubs(*gs):
    out = []
    for g in gs:
        h = LiveHub(g.mesh, 0)
        await h.start()
        g.mesh.live, g.mesh.live_udp = h, h.udp_port
        s = SpeedTests(g.mesh)
        s.live = h
        g.mesh.speed = h.speed = s
        out.append((h, s))
    return out


async def test_speed_duel_tcp_and_udp(gws):  # noqa: F811
    a, b = await gws("A", peer=True), await gws("B", peer=True)
    (ha, sa), (hb, _) = await _hubs(a, b)
    await a.mesh.dial("127.0.0.1", b.broker.port)
    assert await until(lambda: b.gid in a.mesh.links)
    run = sa.start(b.gid, ["tcp", "udp"], 2 * 1024 * 1024, 500)
    assert await until(lambda: all(l["state"] != "running" for l in run["lanes"].values()), timeout=20), run
    tcp, udp = run["lanes"]["tcp"], run["lanes"]["udp"]
    assert tcp["state"] == "done", tcp
    assert tcp["result"]["bytes"] == 2 * 1024 * 1024 and tcp["result"]["mbps"] > 0 and tcp["result"]["loss_pct"] == 0
    assert udp["state"] == "done", udp
    r = udp["result"]
    assert r["sent_packets"] == 500 and 0 < r["received_packets"] <= 500
    assert abs(r["loss_pct"] - (1 - r["received_packets"] / 500) * 100) < 0.01
    # the link still carries normal traffic afterwards
    assert b.gid in a.mesh.links
    for h in (ha, hb):
        h.stop()


async def test_speed_refuses_unknown_or_old_peer(gws):  # noqa: F811
    a, b = await gws("A", peer=True), await gws("B", peer=True)
    ((_, sa),) = await _hubs(a)
    await a.mesh.dial("127.0.0.1", b.broker.port)
    assert await until(lambda: b.gid in a.mesh.links)
    try:
        sa.start("nobody", ["tcp"], 65536, 100)
        raise AssertionError("expected LookupError")
    except LookupError:
        pass
    a.mesh.links[b.gid].caps = []  # an older app version
    try:
        sa.start(b.gid, ["tcp"], 65536, 100)
        raise AssertionError("expected PermissionError")
    except PermissionError:
        pass


async def test_udp_speed_packets_from_strangers_are_ignored(gws):  # noqa: F811
    a, b = await gws("A", peer=True), await gws("B", peer=True)
    (_, _), (hb, sb) = await _hubs(a, b)
    tid = uuid.uuid4().hex
    from app.netlab import SPEED_MAGIC, _UdpRx

    sb._udp_rx[tid] = _UdpRx(tid, "10.9.9.9", 10)  # test announced by a device at 10.9.9.9
    assert sb.on_udp(SPEED_MAGIC + bytes.fromhex(tid) + (0).to_bytes(4, "big") + b"x" * 50, ("127.0.0.1", 5000))
    assert sb._udp_rx[tid].received == 0, "datagram from another address must not count"
    hb.stop()


async def test_xray_records_frames_and_hides_secrets(gws):  # noqa: F811
    a = await gws("A")
    uid, token = await a.user("Alice")
    capture.touch()
    head = capture.records[-1]["seq"] if capture.records else 0
    c = await TcpClient("127.0.0.1", a.broker.port).connect()
    assert (await c.authenticate(token))["ok"]
    await c.close()
    await asyncio.sleep(0.1)
    recs = capture.since(head)
    auth_in = [r for r in recs if r["type"] == "AUTH" and r["dir"] == "in"]
    assert auth_in, recs
    r = auth_in[0]
    assert r["proto"] == "TCP" and r["size"] >= r["header_size"] >= 6
    dumped = json.dumps(recs)
    assert token not in dumped, "session token must never reach the X-ray feed"
    assert r["fields"]["metadata"].get("token") == HIDDEN
    # hex starts with the 4-byte length prefix + 2-byte header length
    total = int("".join(r["hex"].split()[:4]), 16)
    assert total == r["fields"]["total_len"]


def test_xray_api_is_loopback_only_and_netmap_works(client):  # noqa: F811
    s = session(client, "Alice")
    h = {"Authorization": f"Bearer {s['token']}"}
    assert client.get("/api/local/xray", headers=h).status_code == 403  # TestClient isn't loopback
    m = client.get("/api/local/netmap", headers=h).json()
    assert m["nodes"][0]["me"] and m["ports"]["tcp"] > 0
    assert client.post("/api/local/speedtest", headers=h, json={"peer": "nobody"}).status_code == 404
    assert client.get("/api/local/netmap").status_code == 401
