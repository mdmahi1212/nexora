"""Internet path for a trusted peer that is not on the LAN:
signaling → STUN/NAT check → candidates → UDP hole punch → QUIC over the punched socket   (in parallel: direct TCP)
→ else relay (Worker or self-hosted, E2E encrypted) → else FAILED with the reason of every step.
Every step is recorded (transport, direct vs relayed, setup time, failure reasons) for the Network page."""
from __future__ import annotations

import asyncio
import base64
import logging
import secrets
import socket
import time

from ..diagnostics.classify import (NAT_TRAVERSAL_FAILED, PEER_OFFLINE, RELAY_UNAVAILABLE, SIGNALING_UNAVAILABLE, TIMEOUT, classify)
from ..p2p.peer_link import client_handshake, dial, server_handshake
from ..relay.base import link_over
from .candidates import gather
from .holepunch import punch
from .nat import classify as nat_classify
from .signaling import SignalChannel, pair_of

log = logging.getLogger("nexora.linkbridge.internet")


class Attempt:
    def __init__(self):
        self.steps: list[dict] = []
        self.t0 = time.perf_counter()

    def step(self, name: str, ok: bool, detail: str = "", **kw) -> None:
        self.steps.append({"step": name, "ok": ok, "detail": detail, "ms": round((time.perf_counter() - self.t0) * 1000), **kw})


class InternetConnector:
    def __init__(self, lb):
        self.lb = lb
        self.running: set[str] = set()
        self.last: dict[str, dict] = {}  # device_id -> last attempt report
        self.nat: dict | None = None

    async def attempt(self, peer: dict) -> bool:
        did = peer["device_id"]
        if did in self.running:
            return False
        self.running.add(did)
        rep = Attempt()
        st = self.lb.cm.get(did)
        sig = None
        try:
            st.set("NEGOTIATING", last_error=None)
            self.lb.emit("connection", device_id=did, **st.view())
            cfg = self.lb.cfg
            if cfg.signal_url:
                sig = SignalChannel(cfg.signal_url, self.lb.identity, did)
                try:
                    await sig.connect()
                    rep.step("signaling", True, "connected to the signaling Worker")
                except Exception as e:  # noqa: BLE001
                    rep.step("signaling", False, SIGNALING_UNAVAILABLE, error=classify(e))
                    sig = None
            if sig:
                try:
                    await asyncio.wait_for(sig.ready.wait(), cfg.peer_wait)
                    rep.step("peer", True, "peer is online and trusts us")
                except asyncio.TimeoutError:
                    rep.step("peer", False, PEER_OFFLINE)
                    return await self._fail(did, rep, PEER_OFFLINE)
                link = await self._direct(peer, sig, rep)
                if link:
                    return await self._done(did, link, rep)
            link = await self._relay(peer, sig, rep)
            if link:
                return await self._done(did, link, rep)
            return await self._fail(did, rep, next((s["detail"] for s in reversed(rep.steps) if not s["ok"]), NAT_TRAVERSAL_FAILED))
        finally:
            self.running.discard(did)
            if sig:
                await sig.close()
            self.last[did] = {"at": int(time.time() * 1000), "steps": rep.steps}

    async def _direct(self, peer: dict, sig: SignalChannel, rep: Attempt):
        cfg, did, me = self.lb.cfg, peer["device_id"], self.lb.me
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.setblocking(False)
        sock.bind(("0.0.0.0", 0))
        keep_sock = False
        try:
            nat = await nat_classify(sock) if cfg.stun else {"type": "SKIPPED", "srflx": None, "udp_ok": False, "mappings": [], "note": "STUN disabled"}
            self.nat = nat
            rep.step("stun", bool(nat.get("srflx")), nat["note"], nat=nat["type"], mapped=[m["mapped"] for m in nat.get("mappings", [])])
            token = secrets.token_hex(8)
            cands = gather(sock.getsockname()[1], nat.get("srflx"), loopback=cfg.loopback_candidates)
            await sig.send({"kind": "cands", "token": token, "cands": cands, "peer_port": self.lb.peer_port, "nat": nat["type"]})
            try:
                theirs = await sig.expect("cands", 10)
            except asyncio.TimeoutError:
                rep.step("candidates", False, TIMEOUT)
                return None
            rep.step("candidates", True, f"{len(theirs.get('cands', []))} candidate(s) from peer", peer_nat=theirs.get("nat"))
            session = "|".join(sorted([token, str(theirs.get("token"))]))
            st = self.lb.cm.get(did)
            st.set("CONNECTING")
            peer_pub = base64.b64decode(peer["pub_b64"])
            punch_t = asyncio.ensure_future(punch(sock, self.lb.identity, did, peer_pub, theirs.get("cands", []), session, drop_probes=cfg.drop_probes))
            tcp_t = asyncio.ensure_future(self._tcp_direct(theirs, rep))
            won = await punch_t
            try:
                from .quic_transport import quic_client, quic_server
            except ImportError:  # Android build: aioquic isn't available → direct TCP / relay only
                quic_client = quic_server = None
                if won:
                    rep.step("quic", False, "QUIC not available on this device")
                    won = None
            if won:
                rep.step("udp_hole_punch", True, f"PROBE_ACK from {won[0]}:{won[1]}")
                try:
                    if me < did:
                        link, _srv = await quic_server(sock, self.lb.identity)
                        await server_handshake(link, self.lb.identity, cfg.device_name, self.lb.store, self.lb.nonces)
                    else:
                        link = await quic_client(sock, won)
                        await client_handshake(link, self.lb.identity, cfg.device_name, self.lb.store, allow_untrusted=False, via="internet")
                    if link.peer_id != did or not link.trusted:
                        raise ConnectionError("unexpected peer on QUIC")
                    keep_sock = True
                    tcp_t.cancel()
                    link.path_label = "QUIC direct (UDP hole punch)"
                    rep.step("quic", True, f"TLS 1.3 QUIC, setup {round(link.setup_ms)} ms")
                    return link
                except Exception as e:  # noqa: BLE001
                    rep.step("quic", False, classify(e))
            else:
                rep.step("udp_hole_punch", False, NAT_TRAVERSAL_FAILED, nat=nat["type"])
            tcp_link = await tcp_t
            return tcp_link
        finally:
            if not keep_sock:
                sock.close()

    async def _tcp_direct(self, theirs: dict, rep: Attempt):
        port = int(theirs.get("peer_port") or 0)
        ips = list(dict.fromkeys(c["ip"] for c in theirs.get("cands", [])))
        if not port or not ips:
            rep.step("tcp_direct", False, "no candidates")
            return None
        tasks = [asyncio.ensure_future(dial(ip, port, self.lb.identity, self.lb.cfg.device_name, self.lb.store, timeout=3.0, via="internet")) for ip in ips]
        errors = []
        for fut in asyncio.as_completed(tasks):
            try:
                link = await fut
                for t in tasks:
                    t.cancel()
                link.path_label = "TLS/TCP direct (internet)"
                rep.step("tcp_direct", True, f"connected to {link.remote[0]}:{port}")
                return link
            except Exception as e:  # noqa: BLE001
                errors.append(classify(e))
        rep.step("tcp_direct", False, ",".join(sorted(set(errors))) or TIMEOUT)
        return None

    async def _relay(self, peer: dict, sig: SignalChannel | None, rep: Attempt):
        cfg, did = self.lb.cfg, peer["device_id"]
        pair = pair_of(self.lb.me, did)
        if cfg.relay_mode == "off":
            rep.step("relay", False, RELAY_UNAVAILABLE, why="relay disabled in settings")
            return None
        try:
            if cfg.relay_mode == "selfhosted":
                from ..relay.selfhosted_relay import open_selfhosted

                if not sig:
                    raise ConnectionError("self-hosted relay needs a ticket from signaling")
                t = await sig.relay_ticket()
                if t.get("error"):
                    raise ConnectionError(t["error"])
                rt = await open_selfhosted(cfg.relay_url or t.get("url") or "", t["ticket"])
                name = "self-hosted relay"
            else:
                from ..relay.worker_relay import open_worker_relay

                rt = await open_worker_relay(cfg.relay_base or cfg.signal_url, self.lb.identity, did, pair)
                name = "Cloudflare Worker relay"
            link = await link_over(rt, self.lb.identity, peer, pair, name)
            link.path_label = f"Relayed via {name} (end-to-end encrypted)"
            rep.step("relay", True, name)
            return link
        except Exception as e:  # noqa: BLE001
            rep.step("relay", False, RELAY_UNAVAILABLE, error=classify(e))
            return None

    async def _done(self, did: str, link, rep: Attempt) -> bool:
        await self.lb._register(link)
        st = self.lb.cm.get(did)
        st.setup_ms = round((time.perf_counter() - rep.t0) * 1000, 1)
        await self.lb.store.audit("connection.internet", did, transport=link.path_label, steps=[f"{s['step']}:{'ok' if s['ok'] else s['detail']}" for s in rep.steps])
        return True

    async def _fail(self, did: str, rep: Attempt, reason: str) -> bool:
        st = self.lb.cm.get(did)
        st.attempts += 1
        st.set("FAILED", last_error=reason)
        await self.lb.store.audit("connection.failed", did, reason=reason, steps=[f"{s['step']}:{'ok' if s['ok'] else s['detail']}" for s in rep.steps])
        self.lb.emit("connection", device_id=did, **st.view())
        return False
