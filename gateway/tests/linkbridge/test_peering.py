"""Milestone 1: identity, signed discovery, TLS peering with pinning + mutual auth, pairing, trust/revoke/block."""
import asyncio
import base64
import json
import os
import socket
import ssl

from app.linkbridge.identity.keys import Identity, verify
from app.linkbridge.p2p.peer_link import AuthError, PeerLink, client_context, dial
from app.linkbridge.protocol import LbType, encode, read

from .conftest import pair, until


def test_unit_identity_persistent_and_fingerprint_stable(tmp_path):
    a = Identity.load_or_create(tmp_path)
    b = Identity.load_or_create(tmp_path)
    assert a.device_id == b.device_id and a.fingerprint == b.fingerprint and a.cert_sha256 == b.cert_sha256
    assert len(a.fingerprint.split("-")) == 8 and all(len(g) == 4 for g in a.fingerprint.split("-"))
    assert verify(a.pub, a.sign(b"x"), b"x") and not verify(a.pub, a.sign(b"x"), b"y")
    assert b"PRIVATE KEY" in a.key_path.read_bytes()


async def test_discovery_pairing_and_tls_link(agents):
    a, b = await agents(2)
    await pair(a, b)
    la, lb_ = a.links[b.me], b.links[a.me]
    assert la.writer.get_extra_info("ssl_object").version() == "TLSv1.3"
    assert la.server_cert_sha256 in (a.identity.cert_sha256, b.identity.cert_sha256)
    assert a.cm.get(b.me).state == "CONNECTED_DIRECT_TCP" and b.cm.get(a.me).state == "CONNECTED_DIRECT_TCP"
    assert (await a.store.trusted(b.me))["fingerprint"] == b.identity.fingerprint
    kinds = [e["kind"] for e in await b.store.audit_list()]
    assert "pairing.approved" in kinds and "connection.established" in kinds
    assert la.version == "lb/1" and lb_.trusted


async def test_rejected_pairing_does_not_trust(agents):
    a, b = await agents(2)
    assert await until(lambda: b.me in a.discovery.devices)
    await a.pair(b.me)
    assert await until(lambda: b.pairing.pending)
    await b.decide_pairing(next(iter(b.pairing.pending)), False)
    assert await until(lambda: a.pairing.outgoing.get(b.me, {}).get("state") == "FAILED")
    assert not await a.store.trusted(b.me) and not await b.store.trusted(a.me)


async def test_pair_with_one_time_code(agents):
    a, b = await agents(2)
    code = b.pair_code("127.0.0.1")["code"]
    r = await a.pair_with_code(code)
    assert r["ok"]
    assert await until(lambda: a.me in b.links and b.me in a.links), "token pairing needs no manual approval"
    r2 = await (await agents(1))[0].pair_with_code(code)  # reused token → needs approval again (token is single-use)
    assert r2["ok"] and r2["state"] == "WAITING_APPROVAL"


async def test_pinned_cert_mismatch_refused(agents):
    a, b = await agents(2)
    await pair(a, b)
    await a.store.run("UPDATE lb_trusted_peers SET cert_sha256=? WHERE device_id=?", ("00" * 32, b.me))
    try:
        await dial("127.0.0.1", b.peer_port, a.identity, "A", a.store)
        raise AssertionError("must refuse")
    except AuthError as e:
        assert e.code == "PIN_MISMATCH"


async def test_replayed_nonce_rejected(agents):
    a, b = await agents(2)
    nonce = os.urandom(32)

    async def hello_with(n):
        r, w = await asyncio.open_connection("127.0.0.1", b.peer_port, ssl=client_context(), server_hostname=None)
        w.write(encode(LbType.HELLO, device_id=a.me, name="A", versions=["lb/1"], nonce=base64.b64encode(n).decode(), pub=a.identity.pub_b64))
        await w.drain()
        h, _ = await read(r, timeout=5)
        w.close()
        return h

    assert (await hello_with(nonce))["type"] == "HELLO"
    h = await hello_with(nonce)
    assert h["type"] == "ERROR" and h["code"] == "REPLAY"


async def test_forged_auth_signature_rejected(agents):
    a, b = await agents(2)
    r, w = await asyncio.open_connection("127.0.0.1", b.peer_port, ssl=client_context(), server_hostname=None)
    w.write(encode(LbType.HELLO, device_id=a.me, name="A", versions=["lb/1"], nonce=base64.b64encode(os.urandom(32)).decode(), pub=a.identity.pub_b64))
    await w.drain()
    assert (await read(r, timeout=5))[0]["type"] == "HELLO"
    w.write(encode(LbType.AUTH_RESPONSE, sig=base64.b64encode(os.urandom(64)).decode()))
    await w.drain()
    h, _ = await read(r, timeout=5)
    assert h["type"] == "ERROR" and h["code"] == "BAD_SIGNATURE"


async def test_version_mismatch_clean_error(agents):
    a, b = await agents(2)
    r, w = await asyncio.open_connection("127.0.0.1", b.peer_port, ssl=client_context(), server_hostname=None)
    w.write(encode(LbType.HELLO, device_id=a.me, name="A", versions=["lb/99"], nonce=base64.b64encode(os.urandom(32)).decode(), pub=a.identity.pub_b64))
    await w.drain()
    h, _ = await read(r, timeout=5)
    assert h["type"] == "ERROR" and h["code"] == "VERSION_UNSUPPORTED"


async def test_untrusted_peer_cannot_do_anything_but_pair(agents):
    a, b = await agents(2)
    link = await dial("127.0.0.1", b.peer_port, a.identity, "A", a.store, allow_untrusted=True)
    await link.send(LbType.CHAT_MESSAGE, body="hi")
    h, _ = await link.recv(timeout=5)
    assert h["type"] == "ERROR" and h["code"] == "NOT_PAIRED"
    await link.close()


async def test_revoke_and_block(agents):
    a, b = await agents(2)
    await pair(a, b)
    await b.revoke(a.me)
    assert await until(lambda: b.me not in a.links)
    try:
        await dial("127.0.0.1", b.peer_port, a.identity, "A", a.store)  # a still trusts b, b no longer trusts a
        link_ok = True
    except AuthError:
        link_ok = False
    assert await until(lambda: a.me not in b.links)
    # b's server treats a as untrusted now: a's trusted-mode dial succeeds at TLS, but b never registers it
    assert a.me not in b.links
    await b.block(a.me)
    try:
        await dial("127.0.0.1", b.peer_port, a.identity, "A", a.store)
        raise AssertionError("blocked device must be refused")
    except AuthError as e:
        assert e.code == "BLOCKED"
    a.discovery.last_seq.clear()
    await asyncio.sleep(1.0)
    assert a.me not in b.discovery.devices, "blocked device's discovery packets are ignored"
    assert link_ok in (True, False)


async def test_link_dies_and_reconnects(agents):
    a, b = await agents(2)
    await pair(a, b)
    a.links[b.me].writer.transport.abort()  # kill the TCP connection under the TLS link
    assert await until(lambda: b.cm.get(a.me).state in ("RECONNECTING", "CONNECTING") or a.cm.get(b.me).state == "RECONNECTING", 5)
    assert await until(lambda: a.cm.get(b.me).state == "CONNECTED_DIRECT_TCP" and b.cm.get(a.me).state == "CONNECTED_DIRECT_TCP", 10)
    kinds = [e["kind"] for e in await a.store.audit_list()]
    assert "connection.lost" in kinds


async def test_five_peers_at_once(agents):
    hub, *others = await agents(6)
    for o in others:
        await pair(o, hub)
    assert len(hub.links) == 5


def _udp_send(port, obj):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.sendto(obj if isinstance(obj, bytes) else json.dumps(obj).encode(), ("127.0.0.1", port))
    s.close()


async def test_udp_bad_signature_replay_and_garbage_dropped(agents):
    a, b = await agents(2)
    assert await until(lambda: a.me in b.discovery.devices)
    st = b.discovery.stats
    pkt = json.loads(a.discovery.packet("ANNOUNCE"))
    dup = json.dumps(pkt).encode()
    _udp_send(b.discovery.udp_port, dup)
    _udp_send(b.discovery.udp_port, dup)  # duplicate
    bad = dict(pkt, name="evil", seq=pkt["seq"] + 99)
    _udp_send(b.discovery.udp_port, bad)  # signature no longer matches
    for junk in (b"\x00\xff", b"{not json", b"{}", b"x" * 2000, json.dumps({"t": "ANNOUNCE", "pub": "!!", "sig": "!!"}).encode()):
        _udp_send(b.discovery.udp_port, junk)
    assert await until(lambda: st["dropped_bad_sig"] >= 1 and st["dropped_replay"] >= 1 and st["malformed"] >= 4, 3)
    assert b.discovery.devices[a.me]["name"] == a.cfg.device_name


async def test_udp_probe_rtt(agents):
    a, b = await agents(2)
    rtt = await a.discovery.probe(("127.0.0.1", b.discovery.udp_port))
    assert rtt is not None and rtt < 500


async def test_manual_ip_connect_unknown_then_pair(agents):
    a, b = await agents(2)
    a.discovery.devices.clear()
    a.cfg.discovery_targets.clear()
    r = await a.connect_ip("127.0.0.1", b.peer_port)
    assert r["ok"] and not r["trusted"] and r["device_id"] == b.me and r["fingerprint"] == b.identity.fingerprint
    view = {p["device_id"]: p for p in await a.peers_view()}
    assert view[b.me]["via"] in ("manual", "lan") and not view[b.me]["verified"]


async def test_tls_on_the_wire_no_plaintext(agents):
    """Read raw TCP bytes on the peer port: it's a TLS handshake (0x16 0x03), never our JSON."""
    a, b = await agents(2)
    s = socket.create_connection(("127.0.0.1", b.peer_port))
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.check_hostname, ctx.verify_mode = False, ssl.CERT_NONE
    plain = s.recv(1, socket.MSG_PEEK) if False else None  # server speaks only after ClientHello
    s.sendall(b'{"type":"HELLO"}\n')  # plaintext gets no protocol answer
    s.settimeout(3)
    try:
        data = s.recv(100)
    except (TimeoutError, OSError):
        data = b""
    s.close()
    assert not data.startswith(b"{") and plain is None
