"""LinkBridge service: starts/stops every LinkBridge task (TLS peer server, signed discovery, connection manager)."""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any, Awaitable, Callable

from ..tcp.framing import FrameError
from .config import LbConfig
from .diagnostics.classify import classify
from .discovery.udp import LbDiscovery
from .identity.keys import Identity, fingerprint
from .p2p.connection_manager import CONNECTED, ConnectionManager, backoff
from .p2p.pairing import APPROVAL_TIMEOUT, PairingManager, decode_code, encode_code, sas
from .p2p.peer_link import AuthError, NonceCache, PeerLink, dial, server_context, server_handshake
from .protocol import LbType
from .store import LbStore

log = logging.getLogger("nexora.linkbridge")
Handler = Callable[[PeerLink, dict, bytes], Awaitable[None]]


class LinkBridge:
    def __init__(self, cfg: LbConfig):
        self.cfg = cfg
        self.store = LbStore(cfg.data_dir / "linkbridge.db")
        self.identity: Identity | None = None
        self.discovery: LbDiscovery | None = None
        self.server: asyncio.base_events.Server | None = None
        self.cm = ConnectionManager()
        self.pairing = PairingManager()
        self.links: dict[str, PeerLink] = {}
        self.manual: dict[str, dict] = {}  # device_id -> info for devices reached by manual IP (unverified until paired)
        self.handlers: dict[str, Handler] = {}
        self.on_link_up: list[Callable[[str], Any]] = []
        self.listeners: list[Callable[[dict], Any]] = []
        self.nonces = NonceCache()
        self.inbound: set[PeerLink] = set()  # accepted connections not (yet) registered — closed on stop
        self.tasks: set[asyncio.Task] = set()
        self.peer_port = cfg.peer_port
        self.started_at = 0.0
        self.running = False

    @property
    def me(self) -> str:
        return self.identity.device_id

    # ---------------------------------------------------------------- lifecycle
    async def start(self) -> None:
        from . import settings_store

        self.cfg.apply_overrides(settings_store.load(self.cfg.data_dir))
        await self.store.open()
        self.identity = Identity.load_or_create(self.cfg.data_dir / "identity")
        from .messaging.service import Messaging
        from .transfers.manager import Transfers

        self.messaging = Messaging(self)
        self.transfers = Transfers(self, self.cfg.roots, self.cfg.bandwidth_kbps * 1024)
        await self.transfers.recover()
        from .sync.engine import SyncEngine

        self.sync = SyncEngine(self, debounce=self.cfg.sync_debounce)
        await self.sync.start()
        from .connectivity.internet import InternetConnector

        self.internet = InternetConnector(self)
        from .diagnostics.probes import SpeedTest

        self.speed = SpeedTest(self)
        self.lan_seen: dict[str, int] = {}
        self.server = await asyncio.start_server(self._accept, self.cfg.host, self.cfg.peer_port, ssl=server_context(self.identity))
        self.peer_port = self.server.sockets[0].getsockname()[1]
        if self.cfg.discovery:
            self.discovery = LbDiscovery(
                self.identity, self.cfg.device_name, self.peer_port, self.cfg.udp_port, multicast=self.cfg.multicast,
                group=self.cfg.multicast_group, interval=self.cfg.announce_interval, timeout=self.cfg.peer_timeout,
                targets=self.cfg.discovery_targets, is_blocked=self._is_blocked, trusted_pub=self._trusted_pub,
            )
            await self.discovery.start()
            self.discovery.listeners.append(self._on_discovery)
        self.running, self.started_at = True, time.time()
        self._spawn(self._manager_loop())
        await self.store.audit("service.started", fingerprint=self.identity.fingerprint, peer_port=self.peer_port)
        log.info("LinkBridge %s (%s) on TCP %d / UDP %d", self.cfg.device_name, self.identity.fingerprint, self.peer_port, self.udp_port)

    async def stop(self) -> None:
        self.running = False
        if getattr(self, "sync", None):
            self.sync.stop()
        for rid in list(self.pairing.pending):
            self.pairing.decide(rid, False)
        for link in list(self.inbound):
            await link.close("shutdown")
        for t in list(self.tasks):
            t.cancel()
        for link in list(self.links.values()):
            await link.close("shutdown")
        if self.discovery:
            await self.discovery.stop()
        if self.server:
            self.server.close()
            await self.server.wait_closed()
        await self.store.close()

    @property
    def udp_port(self) -> int | None:
        return self.discovery.udp_port if self.discovery else None

    def _spawn(self, coro) -> asyncio.Task:
        t = asyncio.ensure_future(coro)
        self.tasks.add(t)
        t.add_done_callback(self.tasks.discard)
        return t

    def emit(self, kind: str, **data) -> None:
        ev = {"kind": kind, "ts": int(time.time() * 1000), **data}
        for cb in list(self.listeners):
            try:
                cb(ev)
            except Exception:  # noqa: BLE001
                log.exception("listener failed")

    async def _is_blocked(self, did: str) -> bool:
        p = await self.store.peer(did)
        return bool(p and p["status"] == "blocked")

    async def _trusted_pub(self, did: str) -> str | None:
        p = await self.store.trusted(did)
        return p["pub_b64"] if p else None

    async def _on_discovery(self, kind: str, info: dict) -> None:
        if await self.store.trusted(info["device_id"]):
            await self.store.seen(info["device_id"], info["host"], info["peer_port"])
        self.emit("discovery", event=kind, device_id=info["device_id"])

    # ---------------------------------------------------------------- inbound
    async def _accept(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        link = PeerLink(reader, writer, "in", self.identity.cert_sha256)
        self.inbound.add(link)
        try:
            await self._accept_inner(link)
        finally:
            self.inbound.discard(link)

    async def _accept_inner(self, link: PeerLink) -> None:
        try:
            await server_handshake(link, self.identity, self.cfg.device_name, self.store, self.nonces)
        except (AuthError, FrameError, asyncio.TimeoutError, OSError) as e:
            log.info("inbound handshake from %s refused: %s", link.remote[0], e)
            await self.store.audit("connection.refused", None, reason=classify(e), direction="in")
            await link.close()
            return
        if link.trusted:
            await self._register(link)
        else:
            await self._untrusted_session(link)

    async def _untrusted_session(self, link: PeerLink) -> None:
        """Key-proven but unknown device: the only thing it may do is ask to pair."""
        try:
            h, _ = await link.recv(timeout=30)
            if h["type"] != LbType.PAIR_REQUEST.value:
                await link.send(LbType.ERROR, code="NOT_PAIRED", message="pair first")
                await link.close()
                return
            info = {"device_id": link.peer_id, "name": link.peer_name, "fingerprint": fingerprint_of(link.peer_pub_b64),
                    "host": link.remote[0], "sas": sas(self.identity.fingerprint, fingerprint_of(link.peer_pub_b64))}
            if self.pairing.claim_token(h.get("pair_token")):
                approved = True
                await self.store.audit("pairing.token_used", link.peer_id, name=link.peer_name)
            else:
                rid, fut = self.pairing.add_request(info)
                self.emit("pair_request", request=self.pairing.public_requests()[-1])
                await self.store.audit("pairing.requested", link.peer_id, name=link.peer_name, direction="in")
                try:
                    approved = await asyncio.wait_for(asyncio.shield(fut), APPROVAL_TIMEOUT)
                except asyncio.TimeoutError:
                    self.pairing.pending.pop(rid, None)
                    approved = False
            if not approved:
                await link.send(LbType.PAIR_RESPONSE, ok=False, reason="rejected")
                await self.store.audit("pairing.rejected", link.peer_id)
                await link.close()
                return
            await self.store.trust(link.peer_id, link.peer_name, link.peer_pub_b64, str(h.get("cert_sha256", "")), info["fingerprint"],
                                   link.remote[0], int(h.get("peer_port") or 0) or None)
            await link.send(LbType.PAIR_RESPONSE, ok=True, name=self.cfg.device_name)
            await self.store.audit("pairing.approved", link.peer_id, name=link.peer_name, direction="in")
            link.trusted = True
            self.emit("paired", device_id=link.peer_id)
            await self._register(link)
        except (FrameError, asyncio.TimeoutError, OSError) as e:
            log.info("pairing session ended: %s", e)
            await link.close()

    # ---------------------------------------------------------------- links
    async def _register(self, link: PeerLink) -> None:
        did = link.peer_id
        old = self.links.get(did)
        if old and not old.closed:
            r_new, r_old = path_rank(link), path_rank(old)  # LAN TLS > QUIC direct > TCP direct (internet) > relay
            keep_dialer = min(self.me, did)  # same rank: both sides apply the same rule → exactly one link survives
            if r_new < r_old or (r_new == r_old and old.dialer_id == keep_dialer and link.dialer_id != keep_dialer):
                await link.close("duplicate link")
                return
            self.links.pop(did, None)
            await old.close("replaced by a better path" if r_new > r_old else "replaced by a newer link")
        self.links[did] = link
        if link.peer_name:  # keep the stored name current (e.g. the other PC was renamed)
            await self.store.run("UPDATE lb_trusted_peers SET name=? WHERE device_id=? AND name!=?", (link.peer_name, did, link.peer_name))
        st = self.cm.get(did)
        st.dialing = False
        label = getattr(link, "path_label", None) or "TLS/TCP (LAN)"
        link.path_label = label
        st.set(link.transport_label, transport=label, direct=link.kind != "RELAY", setup_ms=link.setup_ms, rtt_ms=None)
        if link.direction == "out" and st.endpoint:
            await self.store.seen(did, st.endpoint[0], st.endpoint[1])
        await self.store.audit("connection.established", did, transport=label, direction=link.direction, setup_ms=round(link.setup_ms, 1))
        self.emit("connection", device_id=did, **st.view())
        for cb in self.on_link_up:
            r = cb(did)
            if asyncio.iscoroutine(r):
                self._spawn(r)
        self._spawn(self._reader(link))

    async def _reader(self, link: PeerLink) -> None:
        did = link.peer_id
        reason = "closed"
        try:
            while not link.closed:
                h, p = await link.recv(timeout=self.cfg.heartbeat_interval * 3.5)
                t = h["type"]
                if t == LbType.HEARTBEAT.value:
                    if "ack" in h:
                        link.rtt_ms = (time.time() * 1000 - float(h["ack"]))
                        self.cm.get(did).rtt_ms = link.rtt_ms
                    else:
                        await link.send(LbType.HEARTBEAT, ack=h.get("ping"))
                elif t == LbType.DISCONNECT.value:
                    reason = h.get("reason", "peer disconnected")
                    break
                elif t == LbType.ERROR.value:
                    log.info("peer %s error: %s", did, h.get("code"))
                elif (fn := self.handlers.get(t)) is not None:
                    try:
                        await fn(link, h, p)
                    except Exception:  # noqa: BLE001 — one bad frame never kills the link
                        log.exception("handler %s failed", t)
                else:
                    await link.send(LbType.ERROR, code="UNSUPPORTED_TYPE", message=t)
        except asyncio.TimeoutError:
            reason = "heartbeat timeout (3 missed)"
        except (FrameError, OSError) as e:
            reason = classify(e)
        finally:
            await link.close()
            if self.links.get(did) is link:
                del self.links[did]
                st = self.cm.get(did)
                st.set("RECONNECTING", last_error=reason, next_try=time.time() + backoff(1), attempts=1)
                await self.store.audit("connection.lost", did, reason=reason)
                self.emit("connection", device_id=did, **st.view())

    async def send(self, did: str, t: LbType, payload: bytes = b"", **fields) -> bool:
        link = self.links.get(did)
        if not link or link.closed:
            return False
        try:
            await link.send(t, payload, **fields)
            return True
        except (FrameError, OSError):
            return False

    # ---------------------------------------------------------------- manager loop
    async def _manager_loop(self) -> None:
        last_hb = 0.0
        while self.running:
            now = time.time()
            if now - last_hb >= self.cfg.heartbeat_interval:
                last_hb = now
                for link in list(self.links.values()):
                    try:
                        await link.send(LbType.HEARTBEAT, ping=time.time() * 1000)
                    except (FrameError, OSError):
                        pass
            for p in await self.store.peers():
                if p["status"] != "trusted":
                    continue
                did = p["device_id"]
                st = self.cm.get(did)
                if did in self.links:
                    cur = self.links[did]
                    d = self.discovery.devices.get(did) if self.discovery else None
                    if cur.kind != "TCP" and d:  # back on the LAN: move off QUIC/relay after 2 consecutive sightings
                        self.lan_seen[did] = self.lan_seen.get(did, 0) + 1
                        if self.lan_seen[did] >= 2 and not st.dialing:
                            self.lan_seen[did] = 0
                            st.dialing = True
                            self._spawn(self._dial_peer(did, (d["host"], d["peer_port"]), upgrade=True))
                    else:
                        self.lan_seen.pop(did, None)
                    continue
                d = self.discovery.devices.get(did) if self.discovery else None
                ep = (d["host"], d["peer_port"]) if d else ((p["last_host"], p["last_port"]) if p["last_host"] and p["last_port"] else None)
                st.endpoint = ep
                if not d and self.cfg.signal_url and (not ep or st.attempts >= 2) and did not in self.internet.running and now >= st.next_try:
                    st.next_try = now + self.cfg.internet_retry
                    self._spawn(self.internet.attempt(p))  # not on this LAN → signaling / STUN / QUIC / relay
                    continue
                if not ep:
                    if did not in self.internet.running and st.state not in ("FAILED",):
                        st.set("OFFLINE" if st.was_connected else "DISCOVERING")
                    continue
                if st.dialing or now < st.next_try:
                    if st.state not in ("RECONNECTING", "FAILED", "CONNECTING") and d:
                        st.set("AVAILABLE")
                    continue
                st.dialing = True
                st.set("RECONNECTING" if st.was_connected else "CONNECTING")
                self._spawn(self._dial_peer(did, ep))
            await asyncio.sleep(1.0)

    async def _dial_peer(self, did: str, ep: tuple[str, int], upgrade: bool = False) -> None:
        st = self.cm.get(did)
        if upgrade:
            try:
                link = await dial(ep[0], ep[1], self.identity, self.cfg.device_name, self.store)
                await self._register(link)
            except Exception:  # noqa: BLE001
                pass
            finally:
                st.dialing = False
            return
        try:
            link = await dial(ep[0], ep[1], self.identity, self.cfg.device_name, self.store)
            if link.peer_id != did:
                await link.close("unexpected device")
                raise AuthError("WRONG_DEVICE")
            await self._register(link)
        except Exception as e:  # noqa: BLE001
            st.dialing = False
            st.attempts += 1
            st.next_try = time.time() + backoff(st.attempts)
            st.set("FAILED" if st.attempts >= 3 and not st.was_connected else "RECONNECTING", last_error=classify(e))
            self.emit("connection", device_id=did, **st.view())

    # ---------------------------------------------------------------- user actions
    async def connect_ip(self, host: str, port: int) -> dict:
        """Manual IP connect. Trusted → full link; unknown → recorded as an unverified device you can pair with."""
        try:
            link = await dial(host, port, self.identity, self.cfg.device_name, self.store, allow_untrusted=True)
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "error": classify(e)}
        info = {"device_id": link.peer_id, "name": link.peer_name, "fingerprint": fingerprint_of(link.peer_pub_b64), "host": host, "peer_port": port, "cert_sha256": link.server_cert_sha256}
        if link.trusted:
            await self.store.seen(link.peer_id, host, port)
            await self._register(link)
            return {"ok": True, "trusted": True, **info}
        self.manual[link.peer_id] = info
        await link.close()
        return {"ok": True, "trusted": False, **info}

    def _endpoint_for(self, did: str) -> tuple[str, int] | None:
        d = (self.discovery.devices.get(did) if self.discovery else None) or self.manual.get(did)
        return (d["host"], d["peer_port"]) if d else None

    async def pair(self, did: str, token: str | None = None, endpoint: tuple[str, int] | None = None) -> dict:
        ep = endpoint or self._endpoint_for(did)
        if not ep:
            return {"ok": False, "error": "PEER_OFFLINE"}
        try:
            link = await dial(ep[0], ep[1], self.identity, self.cfg.device_name, self.store, allow_untrusted=True)
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "error": classify(e)}
        if link.peer_id != did:
            await link.close()
            return {"ok": False, "error": "WRONG_DEVICE"}
        if link.trusted:
            await self._register(link)
            return {"ok": True, "already_trusted": True}
        code = sas(self.identity.fingerprint, fingerprint_of(link.peer_pub_b64))
        self.pairing.outgoing[did] = {"state": "WAITING_APPROVAL", "sas": code, "name": link.peer_name}
        self.emit("pairing", device_id=did, state="WAITING_APPROVAL", sas=code)
        self._spawn(self._await_pair(link, did, code, token, ep))
        return {"ok": True, "state": "WAITING_APPROVAL", "sas": code}

    async def _await_pair(self, link: PeerLink, did: str, code: str, token: str | None, ep: tuple[str, int]) -> None:
        try:
            await link.send(LbType.PAIR_REQUEST, name=self.cfg.device_name, fingerprint=self.identity.fingerprint, cert_sha256=self.identity.cert_sha256,
                            peer_port=self.peer_port, sas=code, **({"pair_token": token} if token else {}))
            await self.store.audit("pairing.requested", did, name=link.peer_name, direction="out")
            h, _ = await link.recv(timeout=APPROVAL_TIMEOUT + 5)
            if h["type"] != LbType.PAIR_RESPONSE.value or not h.get("ok"):
                raise AuthError("REJECTED", h.get("reason", ""))
            await self.store.trust(did, link.peer_name, link.peer_pub_b64, link.server_cert_sha256, fingerprint_of(link.peer_pub_b64), ep[0], ep[1])
            await self.store.audit("pairing.approved", did, name=link.peer_name, direction="out")
            self.pairing.outgoing[did] = {"state": "PAIRED", "sas": code, "name": link.peer_name}
            self.manual.pop(did, None)
            link.trusted = True
            self.emit("paired", device_id=did)
            await self._register(link)
        except Exception as e:  # noqa: BLE001
            self.pairing.outgoing[did] = {"state": "FAILED", "sas": code, "error": classify(e)}
            self.emit("pairing", device_id=did, state="FAILED", error=classify(e))
            await link.close()

    async def decide_pairing(self, rid: str, approve: bool) -> bool:
        return self.pairing.decide(rid, approve)

    def pair_code(self, host: str) -> dict:
        payload = {"device_id": self.me, "fingerprint": self.identity.fingerprint, "ip": host, "peer_port": self.peer_port, "pair_token": self.pairing.new_token()}
        return {"code": encode_code(payload), "payload": payload}

    async def pair_with_code(self, code: str) -> dict:
        try:
            d = decode_code(code)
            did, host, port, tok, fp = d["device_id"], d["ip"], int(d["peer_port"]), d["pair_token"], d["fingerprint"]
        except Exception:  # noqa: BLE001
            return {"ok": False, "error": "BAD_CODE"}
        r = await self.pair(did, token=tok, endpoint=(host, port))
        if r.get("ok") and fp != fingerprint_of_device(did, fp):
            return {"ok": False, "error": "FINGERPRINT_MISMATCH"}
        return r

    async def revoke(self, did: str) -> None:
        await self.store.forget(did)
        if (link := self.links.pop(did, None)) is not None:
            await link.close("trust revoked")
        self.cm.drop(did)
        await self.store.audit("trust.revoked", did)
        self.emit("trust", device_id=did, state="revoked")

    async def block(self, did: str, blocked: bool = True) -> None:
        name = (self.discovery.devices.get(did, {}).get("name") if self.discovery else None) or self.manual.get(did, {}).get("name") or "unknown device"
        if blocked:
            await self.store.set_status(did, "blocked", name)
            if (link := self.links.pop(did, None)) is not None:
                await link.close("blocked")
            if self.discovery:
                self.discovery.devices.pop(did, None)
            self.cm.drop(did)
        else:
            p = await self.store.peer(did)
            if p and p["pub_b64"]:
                await self.store.set_status(did, "trusted")
            else:
                await self.store.forget(did)
        await self.store.audit("trust.blocked" if blocked else "trust.unblocked", did)
        self.emit("trust", device_id=did, state="blocked" if blocked else "unblocked")

    # ---------------------------------------------------------------- settings
    async def update_settings(self, patch: dict) -> dict:
        from . import settings_store

        vals = settings_store.clean(patch)
        merged = {**settings_store.load(self.cfg.data_dir), **vals}
        settings_store.save(self.cfg.data_dir, merged)
        self.cfg.apply_overrides(vals)
        if "device_name" in vals and self.discovery:
            self.discovery.name = self.cfg.device_name
        if "bandwidth_kbps" in vals:
            from .transfers.ratelimit import TokenBucket

            self.transfers.bucket = TokenBucket(self.cfg.bandwidth_kbps * 1024)
        await self.store.audit("settings.changed", None, keys=sorted(vals))
        return {"restart_required": sorted(set(vals) & settings_store.RESTART)}

    def settings_view(self) -> dict:
        from .settings_store import EDITABLE

        v = {k: getattr(self.cfg, k) for k in EDITABLE if hasattr(self.cfg, k)}
        v["transfer_dir"] = str(self.cfg.received_dir)
        return v

    async def regenerate_identity(self) -> dict:
        """New keypair + cert. Every pairing becomes invalid (peers would see a different key), so trust is cleared."""
        for did, link in list(self.links.items()):
            await link.close("identity regenerated")
        self.links.clear()
        for p in await self.store.peers():
            await self.store.forget(p["device_id"])
        self.cm.peers.clear()
        self.identity = Identity.regenerate(self.cfg.data_dir / "identity")
        if self.server:
            self.server.close()
        self.server = await asyncio.start_server(self._accept, self.cfg.host, self.peer_port, ssl=server_context(self.identity))
        if self.discovery:
            self.discovery.id = self.identity
        await self.store.audit("identity.regenerated", None, fingerprint=self.identity.fingerprint)
        return {"fingerprint": self.identity.fingerprint, "device_id": self.me}

    # ---------------------------------------------------------------- views
    async def peers_view(self) -> list[dict]:
        out: dict[str, dict] = {}
        for p in await self.store.peers():
            did = p["device_id"]
            out[did] = {"device_id": did, "name": p["name"], "fingerprint": p["fingerprint"], "trusted": p["status"] == "trusted",
                        "blocked": p["status"] == "blocked", "auto_accept": bool(p["auto_accept"]), "last_seen": p["last_seen"],
                        "host": p["last_host"], "discovered": False, "verified": p["status"] == "trusted"}
        for src, devs in (("lan", self.discovery.devices if self.discovery else {}), ("manual", self.manual)):
            for did, d in devs.items():
                e = out.setdefault(did, {"device_id": did, "name": d["name"], "fingerprint": d["fingerprint"], "trusted": False, "blocked": False,
                                         "auto_accept": False, "verified": False, "host": d["host"]})
                e["discovered"] = True
                e["via"] = src
                e["host"] = d["host"]
                if "last_seen" in d:
                    e["last_seen"] = int(d["last_seen"] * 1000)
        for did, e in out.items():
            st = self.cm.peers.get(did)
            e["connection"] = st.view() if st and e["trusted"] else {"state": "BLOCKED" if e["blocked"] else ("AVAILABLE" if e.get("discovered") else "OFFLINE")}
            e["online"] = did in self.links or bool(e.get("discovered"))
            if did in self.pairing.outgoing:
                e["pairing"] = self.pairing.outgoing[did]
        return sorted(out.values(), key=lambda e: (not e["trusted"], e["name"].lower()))

    async def status(self) -> dict:
        peers = await self.peers_view()
        return {
            "running": self.running, "device": {"id": self.me, "name": self.cfg.device_name, "fingerprint": self.identity.fingerprint},
            "ports": {"peer_tcp": self.peer_port, "udp": self.udp_port}, "uptime_s": int(time.time() - self.started_at),
            "counts": {"discovered": sum(1 for p in peers if p.get("discovered")), "trusted": sum(1 for p in peers if p["trusted"]),
                       "connected": sum(1 for st in self.cm.peers.values() if st.state in CONNECTED), "pending_pair_requests": len(self.pairing.pending)},
            "discovery": {"enabled": bool(self.discovery), "multicast": self.cfg.multicast, "interfaces": self.discovery.interfaces if self.discovery else [],
                          "stats": self.discovery.stats if self.discovery else {}},
        }


def path_rank(link) -> int:
    if link.kind == "TCP":
        return 2 if "(internet)" in (getattr(link, "path_label", None) or "") else 4
    return {"QUIC": 3, "RELAY": 1}.get(link.kind, 0)


def fingerprint_of(pub_b64: str) -> str:
    import base64

    return fingerprint(base64.b64decode(pub_b64))


def fingerprint_of_device(did: str, fp: str) -> str:
    return fp if fp.replace("-", "").lower() == did else ""
