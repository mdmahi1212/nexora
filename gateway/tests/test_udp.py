"""UDP discovery tests with REAL datagram sockets on loopback (different ports)."""
import asyncio
import json
import socket

from app.diagnostics import EventLog
from app.udp.discovery import Discovery


def free_udp_port() -> int:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def make(gid, port, peer_port, heartbeat=10.0, timeout=45.0):
    return Discovery(
        gateway_id=gid,
        gateway_name=f"GW-{gid}",
        http_port=8765,
        tcp_port=8766,
        udp_port=port,
        events=EventLog(),
        broadcast_addr="127.0.0.1",
        target_ports=[peer_port],
        heartbeat=heartbeat,
        timeout=timeout,
        bind_host="127.0.0.1",
    )


async def wait_for(cond, timeout=3.0):
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while loop.time() < end:
        if cond():
            return True
        await asyncio.sleep(0.02)
    return False


async def test_two_instances_discover_each_other():
    pa, pb = free_udp_port(), free_udp_port()
    a, b = make("A", pa, pb), make("B", pb, pa)
    await a.start()
    await b.start()  # B's DISCOVER reaches A, A replies with unicast ANNOUNCE
    try:
        assert await wait_for(lambda: "B" in a.peers and "A" in b.peers)
        assert a.peers["B"].udp_port == pb and b.peers["A"].udp_port == pa
        assert "A" not in a.peers  # own packets ignored
        probe = await a.probe(wait=0.5)
        assert any(r["gateway_id"] == "B" for r in probe["replies"])
    finally:
        await a.stop()
        await b.stop()


async def test_duplicate_packet_ignored():
    pa = free_udp_port()
    a = make("A", pa, free_udp_port())
    await a.start()
    try:
        pkt = json.dumps(
            {"protocol": "NEXORA_DISCOVERY", "version": 1, "type": "HEARTBEAT", "gateway_id": "X", "gateway_name": "X",
             "http_port": 1, "tcp_port": 2, "udp_port": 3, "timestamp": 12345}
        ).encode()
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.sendto(pkt, ("127.0.0.1", pa))
        s.sendto(pkt, ("127.0.0.1", pa))
        s.sendto(b"not json at all", ("127.0.0.1", pa))
        s.close()
        assert await wait_for(lambda: a.duplicates == 1)
        assert list(a.peers) == ["X"]
        assert any(e["kind"] == "invalid" for e in a.events.list())
    finally:
        await a.stop()


async def test_stale_peer_expires_and_goodbye_removes():
    pa, pb = free_udp_port(), free_udp_port()
    a = make("A", pa, pb, timeout=0.3)
    b = make("B", pb, pa, heartbeat=60)
    await a.start()
    await b.start()
    try:
        assert await wait_for(lambda: "B" in a.peers)
        await b.stop(goodbye=False)  # silent death: no GOODBYE, no heartbeats
        assert await wait_for(lambda: a.sweep() is not None and "B" not in a.peers, timeout=2)
        assert any(e["kind"] == "peer_expired" for e in a.events.list())

        c = make("C", pb, pa, heartbeat=60)
        await c.start()
        assert await wait_for(lambda: "C" in a.peers)
        await c.stop(goodbye=True)
        assert await wait_for(lambda: "C" not in a.peers)
    finally:
        await a.stop()
