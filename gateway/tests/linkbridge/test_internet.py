"""Milestones 4–5: STUN, NAT check, UDP hole punching, QUIC over the punched socket, relay + E2E.
Everything here is SAME-HOST (two agents on one machine) — it proves protocol logic, not real NAT traversal."""
import asyncio
import base64
import hashlib
import hmac
import os
import socket
import struct
import sys
import time
from pathlib import Path

import pytest

from app.linkbridge.connectivity import stun
from app.linkbridge.connectivity.holepunch import punch
from app.linkbridge.connectivity.quic_transport import quic_client, quic_server
from app.linkbridge.connectivity.signaling import pair_of
from app.linkbridge.p2p.peer_link import client_handshake, server_handshake
from app.linkbridge.relay.base import link_over
from app.linkbridge.relay.e2e import E2EError, RecordTransport, handshake
from app.linkbridge.relay.selfhosted_relay import open_selfhosted

from .conftest import pair, until

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "relay"))
from config import RelayConfig  # noqa: E402
from server import Relay  # noqa: E402


def udp_sock():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setblocking(False)
    s.bind(("127.0.0.1", 0))
    return s


async def test_unit_stun_against_local_fake_server():
    """A real UDP socket talking to a local fake STUN server that answers with XOR-MAPPED-ADDRESS 203.0.113.7:40000."""
    srv = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    srv.bind(("127.0.0.1", 0))
    srv.setblocking(False)
    loop = asyncio.get_running_loop()

    async def answer():
        data, addr = await loop.sock_recvfrom(srv, 2048)
        tid = data[8:20]
        port = 40000 ^ (stun.MAGIC >> 16)
        ip = bytes(a ^ b for a, b in zip(socket.inet_aton("203.0.113.7"), struct.pack(">I", stun.MAGIC)))
        attr = struct.pack(">HHBBH", stun.XOR_MAPPED_ADDRESS, 8, 0, 1, port) + ip
        await loop.sock_sendto(srv, struct.pack(">HHI", stun.BINDING_SUCCESS, len(attr), stun.MAGIC) + tid + attr, addr)

    t = asyncio.ensure_future(answer())
    s = udp_sock()
    assert await stun.query(s, srv.getsockname(), timeout=2) == ("203.0.113.7", 40000)
    await t
    s.close()
    srv.close()


async def test_stun_real_server_integration():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setblocking(False)
    s.bind(("0.0.0.0", 0))
    m = await stun.query(s, ("stun.cloudflare.com", 3478), timeout=2)
    s.close()
    if m is None:
        pytest.skip("offline / UDP to STUN blocked")
    print(f"real STUN mapping: {m[0]}:{m[1]}")  # the true public mapping of this machine
    assert m[1] > 0


async def lan_off(*lbs):
    """Take two paired agents off the LAN so only the internet-path code can connect them."""
    for x in lbs:
        if x.discovery:
            await x.discovery.stop()
            x.discovery = None
        await x.store.run("UPDATE lb_trusted_peers SET last_host=NULL, last_port=NULL")
    for x in lbs:
        for link in list(x.links.values()):
            await link.close("lan off")
    assert await until(lambda: all(not x.links for x in lbs))


async def test_holepunch_quic_chat_and_file(agents, tmp_path):
    a, b = await agents(2)
    await pair(a, b)
    await lan_off(a, b)
    sa, sb = udp_sock(), udp_sock()
    ca = [{"ip": "127.0.0.1", "port": sa.getsockname()[1]}]
    cb = [{"ip": "127.0.0.1", "port": sb.getsockname()[1]}]
    session = "s1|s2"
    pa, pb = base64.b64decode(a.identity.pub_b64), base64.b64decode(b.identity.pub_b64)
    wa, wb = await asyncio.gather(punch(sa, a.identity, b.me, pb, cb, session), punch(sb, b.identity, a.me, pa, ca, session))
    assert wa and wb, "both sides got a PROBE_ACK"
    srv_lb, cli_lb, srv_sock, cli_sock, cli_target = (a, b, sa, sb, wb) if a.me < b.me else (b, a, sb, sa, wa)

    async def server_side():
        link, _ = await quic_server(srv_sock, srv_lb.identity)
        await server_handshake(link, srv_lb.identity, "srv", srv_lb.store, srv_lb.nonces)
        return link

    async def client_side():
        link = await quic_client(cli_sock, cli_target)
        await client_handshake(link, cli_lb.identity, "cli", cli_lb.store, allow_untrusted=False)
        return link

    ls, lc = await asyncio.gather(server_side(), client_side())
    assert ls.kind == lc.kind == "QUIC" and lc.server_cert_sha256 == srv_lb.identity.cert_sha256, "server cert pinned over QUIC"
    for lk, owner in ((ls, srv_lb), (lc, cli_lb)):
        lk.path_label = "QUIC direct (UDP hole punch)"
        await owner._register(lk)
    assert a.cm.get(b.me).state == b.cm.get(a.me).state == "CONNECTED_DIRECT_QUIC"
    conv = await a.messaging.create_conversation([b.me])
    m = await a.messaging.send(conv["id"], "over QUIC")
    assert await until(lambda: a.store.one("SELECT 1 FROM lb_deliveries WHERE message_id=? AND status='delivered'", (m["id"],)))
    await b.store.set_auto_accept(a.me, True)
    f = tmp_path / "q.bin"
    f.write_bytes(os.urandom(700_000))
    r = await a.transfers.offer(b.me, [f])
    assert await until(lambda: a.store.one("SELECT 1 FROM lb_transfers WHERE id=? AND state='completed'", (r["transfers"][0],)), 20)
    assert hashlib.sha256((b.cfg.received_dir / "q.bin").read_bytes()).hexdigest() == hashlib.sha256(f.read_bytes()).hexdigest()


async def test_punch_fails_when_probes_dropped():
    from app.linkbridge.identity.keys import Identity

    import tempfile

    ia, ib = Identity.load_or_create(Path(tempfile.mkdtemp())), Identity.load_or_create(Path(tempfile.mkdtemp()))
    sa, sb = udp_sock(), udp_sock()
    res = await asyncio.gather(
        punch(sa, ia, ib.device_id, ib.pub, [{"ip": "127.0.0.1", "port": sb.getsockname()[1]}], "x", timeout=1.0, drop_probes=True),
        punch(sb, ib, ia.device_id, ia.pub, [{"ip": "127.0.0.1", "port": sa.getsockname()[1]}], "x", timeout=1.0, drop_probes=True))
    assert res == [None, None]


class MemRecords(RecordTransport):
    def __init__(self, inq, outq):
        self.inq, self.outq = inq, outq

    async def send(self, data):
        await self.outq.put(data)

    async def recv(self):
        return await self.inq.get()

    async def close(self):
        pass


async def test_unit_e2e_rejects_tamper_replay_and_wrong_key(tmp_path):
    from app.linkbridge.identity.keys import Identity

    ia, ib, evil = (Identity.load_or_create(tmp_path / n) for n in ("a", "b", "evil"))
    q1, q2 = asyncio.Queue(), asyncio.Queue()
    ra, rb = MemRecords(q1, q2), MemRecords(q2, q1)
    pair = pair_of(ia.device_id, ib.device_id)
    ca, cb = await asyncio.gather(handshake(ra, ia, ib.device_id, ib.pub, pair), handshake(rb, ib, ia.device_id, ia.pub, pair))
    await ca.send(b"hello")
    rec = await q2.get()
    assert b"hello" not in rec
    await q2.put(rec)
    assert await cb.recv() == b"hello"
    await q2.put(rec)  # replay the same record
    with pytest.raises(E2EError, match="replayed"):
        await cb.recv()
    await ca.send(b"second")
    tampered = bytearray(await q2.get())
    tampered[-1] ^= 1
    await q2.put(bytes(tampered))
    with pytest.raises(E2EError, match="authentication"):
        await cb.recv()
    # a relay/MITM that substitutes its own key fails the signature check
    q3, q4 = asyncio.Queue(), asyncio.Queue()
    with pytest.raises(E2EError, match="signature"):
        await asyncio.gather(handshake(MemRecords(q3, q4), ia, ib.device_id, ib.pub, pair), handshake(MemRecords(q4, q3), evil, ia.device_id, ia.pub, pair))


SECRET = "relay-test-secret"


def ticket(pair, device):
    exp = int(time.time() * 1000) + 60_000
    body = f"{pair}|{device}|{exp}"
    return f"{body}|{hmac.new(SECRET.encode(), body.encode(), hashlib.sha256).hexdigest()}"


async def test_selfhosted_relay_e2e_only_ciphertext(agents, tmp_path):
    seen = bytearray()
    relay = Relay(RelayConfig(secret=SECRET, host="127.0.0.1", port=0), tap=seen.extend)
    port = await relay.start()
    a, b = await agents(2)
    await pair(a, b)
    await lan_off(a, b)
    pr = pair_of(a.me, b.me)
    try:
        ra, rb = await asyncio.gather(open_selfhosted(f"127.0.0.1:{port}", ticket(pr, a.me)), open_selfhosted(f"127.0.0.1:{port}", ticket(pr, b.me)))
        peer_b, peer_a = await a.store.trusted(b.me), await b.store.trusted(a.me)
        la, lb_ = await asyncio.gather(link_over(ra, a.identity, peer_b, pr, "self-hosted relay"), link_over(rb, b.identity, peer_a, pr, "self-hosted relay"))
        la.path_label = lb_.path_label = "Relayed via self-hosted relay (end-to-end encrypted)"
        await a._register(la)
        await b._register(lb_)
        assert a.cm.get(b.me).state == "CONNECTED_RELAY" and a.cm.get(b.me).view()["relayed"] and a.cm.get(b.me).direct is False
        conv = await a.messaging.create_conversation([b.me])
        marker = "TOP-SECRET-MARKER-" + os.urandom(4).hex()
        m = await a.messaging.send(conv["id"], marker)
        assert await until(lambda: a.store.one("SELECT 1 FROM lb_deliveries WHERE message_id=? AND status='delivered'", (m["id"],)))
        await b.store.set_auto_accept(a.me, True)
        f = tmp_path / "relay.bin"
        payload = (b"PLAINTEXT-FILE-PATTERN" * 50_000)[:1_000_000]
        f.write_bytes(payload)
        r = await a.transfers.offer(b.me, [f])
        assert await until(lambda: a.store.one("SELECT 1 FROM lb_transfers WHERE id=? AND state='completed'", (r["transfers"][0],)), 30)
        assert (b.cfg.received_dir / "relay.bin").read_bytes() == payload
        assert len(seen) > 1_000_000, "the traffic really went through the relay"
        assert marker.encode() not in seen and b"PLAINTEXT-FILE-PATTERN" not in seen and b"CHAT_MESSAGE" not in seen, "relay saw only ciphertext"
    finally:
        await relay.stop()


async def test_relay_down_gives_failed_with_reasons(agents):
    a, b = await agents(2)
    await pair(a, b)
    await lan_off(a, b)
    a.cfg.signal_url = "http://127.0.0.1:9"  # nothing listens: signaling and Worker relay both unavailable
    a.cfg.relay_base = "http://127.0.0.1:9"
    a.cfg.peer_wait = 1
    peer = await a.store.trusted(b.me)
    assert not await a.internet.attempt(peer)
    st = a.cm.get(b.me)
    assert st.state == "FAILED" and st.last_error == "RELAY_UNAVAILABLE"
    steps = {s["step"]: s for s in a.internet.last[b.me]["steps"]}
    assert steps["signaling"]["detail"] == "SIGNALING_UNAVAILABLE" and not steps["relay"]["ok"]


SIGNAL = os.environ.get("LB_TEST_SIGNAL_URL")  # e.g. http://127.0.0.1:8787 (wrangler dev)


@pytest.mark.skipif(not SIGNAL, reason="set LB_TEST_SIGNAL_URL to a running `wrangler dev` to run the signaling tests")
async def test_via_signaling_worker_quic_then_relay(agents, tmp_path):
    a, b = await agents(2)
    await pair(a, b)
    await lan_off(a, b)
    for x in (a, b):
        x.cfg.signal_url, x.cfg.loopback_candidates, x.cfg.stun = SIGNAL, True, False
    pa, pb = await a.store.trusted(b.me), await b.store.trusted(a.me)
    assert all(await asyncio.gather(a.internet.attempt(pa), b.internet.attempt(pb)))
    assert a.cm.get(b.me).state == "CONNECTED_DIRECT_QUIC", a.internet.last[b.me]
    conv = await a.messaging.create_conversation([b.me])
    m = await a.messaging.send(conv["id"], "via signaling + QUIC")
    assert await until(lambda: a.store.one("SELECT 1 FROM lb_deliveries WHERE message_id=? AND status='delivered'", (m["id"],)))
    # now block direct paths: probes dropped and no TCP → Worker relay
    await lan_off(a, b)
    for x in (a, b):
        x.cfg.drop_probes = True
    b.server.close()
    a.server.close()
    assert all(await asyncio.gather(a.internet.attempt(pa), b.internet.attempt(pb)))
    assert a.cm.get(b.me).state == "CONNECTED_RELAY", a.internet.last[b.me]
    m = await a.messaging.send(conv["id"], "via the Worker relay")
    assert await until(lambda: a.store.one("SELECT 1 FROM lb_deliveries WHERE message_id=? AND status='delivered'", (m["id"],)))
    await b.store.set_auto_accept(a.me, True)
    f = tmp_path / "w.bin"
    f.write_bytes(os.urandom(2_000_000))
    r = await a.transfers.offer(b.me, [f])
    assert await until(lambda: a.store.one("SELECT 1 FROM lb_transfers WHERE id=? AND state='completed'", (r["transfers"][0],)), 60)
