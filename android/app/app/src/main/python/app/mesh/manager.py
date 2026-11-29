"""Offline gateway mesh: UDP-discovered peers, authenticated TCP links, journal replication with
store-and-forward and multi-hop relay. Design + rationale: docs/OFFLINE_MESH.md.

Wire format = the normal NEXORA frames (app/tcp/framing.py):
  HELLO/AUTH (role=gateway)  mutual HMAC challenge-response with the shared mesh key
  SYNC_REQUEST {since}       "send me your journal after seq N" (catch-up after any outage)
  SYNC_RESPONSE [records]    journal records (live push or catch-up batch)
  DEVICE_JOIN/LEAVE          cross-gateway presence (relayed with a `via` loop guard)
  PING/PONG                  keepalive + RTT + topology gossip (edges this node knows, for the Network map)
  SPEED_*                    Network Lab speed duel (only to nodes announcing the "speed" capability)
"""
from __future__ import annotations

import asyncio
import contextlib
import hashlib
import hmac
import json
import logging
import secrets
import time
from dataclasses import dataclass, field
from typing import Any

from ..db import Database
from ..diagnostics import EventLog
from ..models import FrameType, now_ms
from ..netlab import CAPS
from ..tcp.client import TcpClient

log = logging.getLogger("nexora.mesh")
BATCH = 200
TOPO_TTL_S = 60.0  # gossiped edges older than this are dropped from the map
STORE_DAYS = 7


def fingerprint(key: str) -> str:
    return hashlib.sha256(("nexora-mesh:" + key).encode()).hexdigest()[:16]


def _mac(key: str, *parts: str) -> str:
    return hmac.new(key.encode(), "|".join(parts).encode(), hashlib.sha256).hexdigest()


@dataclass
class Link:
    gid: str
    name: str
    sender: Any  # Connection (inbound) or TcpClient (outbound): both have async send(type_, payload, **fields)
    direction: str
    addr: str
    since: float = field(default_factory=time.time)
    records_in: int = 0
    records_out: int = 0
    rtt_ms: float | None = None
    ping_sent: float | None = None
    close: Any = None
    users: set = field(default_factory=set)  # user ids whose home is that node
    live_udp: int | None = None  # that node's live-voice UDP port
    caps: list = field(default_factory=list)  # features that node understands ("topo", "speed")

    def public(self) -> dict:
        return {
            "gateway_id": self.gid,
            "name": self.name,
            "direction": self.direction,
            "address": self.addr,
            "up_s": round(time.time() - self.since),
            "records_in": self.records_in,
            "records_out": self.records_out,
            "rtt_ms": self.rtt_ms,
            "caps": list(self.caps),
        }


class MeshManager:
    def __init__(
        self,
        db: Database,
        events: EventLog,
        broker: Any,
        gateway_id: str,
        name: str,
        key: str | None,
        static_peers: list[str] | None = None,
        dial_interval: float = 3.0,
        ping_interval: float = 15.0,
        peer_mode: bool = False,
    ) -> None:
        # peer mode: every device is a node; records go ONLY to nodes hosting a conversation member,
        # and nothing is relayed through third parties (privacy). Gateway mode floods (multi-hop).
        self.peer_mode = peer_mode
        self.live = None  # LiveHub (set by main) — receives FrameType.LIVE
        self.live_udp: int | None = None
        self.db, self.events, self.broker = db, events, broker
        self.me, self.name, self.key = gateway_id, name, key or ""
        self.enabled = bool(key)
        self.fp = fingerprint(self.key) if self.enabled else None
        self.static_peers = [p.strip() for p in (static_peers or []) if p.strip()]
        self.dial_interval, self.ping_interval = dial_interval, ping_interval
        self.links: dict[str, Link] = {}
        self.candidates: dict[str, tuple[str, int]] = {}
        self.remote_online: dict[str, set[str]] = {}
        self._inbound: dict[int, dict] = {}
        self._dialing: set[str] = set()
        self._backoff: dict[str, tuple[float, float]] = {}
        self._tasks: list[asyncio.Task] = []
        self.rejected = 0
        self.speed = None  # netlab.SpeedTests (set by main)
        # Network map: edges learned from neighbours' PING/PONG ((a, b) sorted → {rtt_ms, seen}), node names/user counts,
        # and recent hops (who sent what kind of frame to whom — never contents)
        self.topo: dict[tuple[str, str], dict] = {}
        self.nodes: dict[str, dict] = {}
        self.flows: list[dict] = []
        self._flow_seq = 0
        self._last_ping = 0.0

    # ------------------------------------------------------------------ lifecycle
    async def start(self) -> None:
        if not self.enabled:
            self.events.add("mesh", "disabled", "offline mesh off (no NEXORA_MESH_KEY)")
            return
        self.events.add("mesh", "started", f"offline mesh on (fingerprint {self.fp})", fingerprint=self.fp)
        self._tasks = [asyncio.create_task(self._dial_loop()), asyncio.create_task(self._ping_loop())]

    async def stop(self) -> None:
        for t in self._tasks:
            t.cancel()
        for t in self._tasks:
            with contextlib.suppress(BaseException):
                await t
        for link in list(self.links.values()):
            with contextlib.suppress(Exception):
                await link.close()
        self.links.clear()

    # ------------------------------------------------------------------ discovery hooks (UDP)
    def on_peer(self, peer: Any) -> None:
        if self.enabled and getattr(peer, "mesh", None) == self.fp and peer.gateway_id != self.me:
            self.candidates[peer.gateway_id] = (peer.ip, peer.tcp_port)

    def on_peer_gone(self, gid: str) -> None:
        self.candidates.pop(gid, None)

    # ------------------------------------------------------------------ dialing (smaller gateway_id dials → one link per pair)
    def _may_dial(self, key: str) -> bool:
        until, _ = self._backoff.get(key, (0.0, 0.0))
        return time.monotonic() >= until and key not in self._dialing

    def _fail(self, key: str) -> None:
        _, delay = self._backoff.get(key, (0.0, 0.5))
        delay = min(30.0, max(1.0, delay * 2))
        self._backoff[key] = (time.monotonic() + delay, delay)

    async def _dial_loop(self) -> None:
        while True:
            for gid, (host, port) in list(self.candidates.items()):
                if gid not in self.links and self.me < gid and self._may_dial(gid):
                    asyncio.create_task(self._dial(host, port, gid))
            for addr in self.static_peers:
                if not any(l.addr == addr for l in self.links.values()) and self._may_dial(addr):
                    host, _, port = addr.rpartition(":")
                    asyncio.create_task(self._dial(host, int(port), None, addr))
            await asyncio.sleep(self.dial_interval)

    async def dial(self, host: str, port: int) -> bool:
        """Public: connect to a gateway now (used by tests and the static-peer list)."""
        return await self._dial(host, port, None, f"{host}:{port}")

    async def _dial(self, host: str, port: int, expect: str | None, key: str | None = None) -> bool:
        key = key or expect or f"{host}:{port}"
        self._dialing.add(key)
        client = TcpClient(host, port)
        try:
            await client.connect(timeout=3)
            nonce_c = secrets.token_hex(16)
            await client.send(FrameType.HELLO, metadata={"role": "gateway", "gateway_id": self.me, "name": self.name, "nonce": nonce_c, "users": await self._home_users(), "live_udp": self.live_udp, "caps": CAPS})
            h, _ = await client.recv_type(FrameType.HELLO, FrameType.CHAT_ERROR, timeout=5)
            md = h.metadata
            gid = str(md.get("gateway_id", ""))
            if h.type == FrameType.CHAT_ERROR or md.get("role") != "gateway" or not hmac.compare_digest(str(md.get("mac", "")), _mac(self.key, "srv", nonce_c, gid)):
                raise PermissionError("peer failed mesh authentication (different mesh key?)")
            if gid == self.me or gid in self.links or (expect and gid != expect):
                await client.close()
                return False
            await client.send(FrameType.AUTH, metadata={"gateway_id": self.me, "mac": _mac(self.key, "cli", str(md.get("nonce", "")), self.me)})
            a, _ = await client.recv_type(FrameType.AUTH, FrameType.CHAT_ERROR, timeout=5)
            if a.type != FrameType.AUTH or not a.metadata.get("ok"):
                raise PermissionError("rejected by peer")
            link = Link(gid, str(md.get("name", "?"))[:64], client, "out", f"{host}:{port}", close=client.close, users=set(md.get("users") or []))
            link.live_udp = md.get("live_udp")
            link.caps = [str(c) for c in (md.get("caps") or [])][:10]
            if not await self._link_up(link):
                await client.close()
                return False
            self._backoff.pop(key, None)
            asyncio.create_task(self._read_outbound(link, client))
            return True
        except Exception as e:  # noqa: BLE001
            self._fail(key)
            if isinstance(e, PermissionError):
                self.rejected += 1
                self.events.add("mesh", "auth_failed", f"link to {host}:{port} refused: {e}")
            await client.close()
            return False
        finally:
            self._dialing.discard(key)

    async def _read_outbound(self, link: Link, client: TcpClient) -> None:
        try:
            while True:
                h, p = await client.recv(timeout=self.ping_interval * 4)
                await self.handle_frame(link, h, p)
        except Exception:  # noqa: BLE001 — EOF, timeout, reset
            pass
        finally:
            await client.close()
            await self._link_down(link)

    # ------------------------------------------------------------------ inbound (called by the TCP broker)
    async def handle_inbound(self, conn: Any, h: Any, payload: bytes) -> None:
        st = self._inbound.get(conn.id)
        if h.type == FrameType.HELLO and st is None:
            conn.kind = "gateway"
            if not self.enabled:
                await conn.send(FrameType.CHAT_ERROR, metadata={"error": "mesh_disabled"})
                return
            nonce_s = secrets.token_hex(16)
            peer = str(h.metadata.get("gateway_id", ""))[:64]
            self._inbound[conn.id] = {"nonce": nonce_s, "gid": peer, "name": str(h.metadata.get("name", "?"))[:64], "link": None, "users": set(h.metadata.get("users") or []), "live_udp": h.metadata.get("live_udp"), "caps": [str(c) for c in (h.metadata.get("caps") or [])][:10]}
            await conn.send(
                FrameType.HELLO,
                metadata={"role": "gateway", "gateway_id": self.me, "name": self.name, "nonce": nonce_s, "mac": _mac(self.key, "srv", str(h.metadata.get("nonce", "")), self.me), "users": await self._home_users(), "live_udp": self.live_udp, "caps": CAPS},
            )
            return
        if st is None:
            await conn.send(FrameType.CHAT_ERROR, metadata={"error": "unauthenticated"})
            return
        if st["link"] is None:
            if h.type != FrameType.AUTH:
                await conn.send(FrameType.CHAT_ERROR, metadata={"error": "unauthenticated"})
                return
            if str(h.metadata.get("gateway_id")) != st["gid"] or not hmac.compare_digest(str(h.metadata.get("mac", "")), _mac(self.key, "cli", st["nonce"], st["gid"])):
                self.rejected += 1
                self.events.add("mesh", "auth_failed", f"gateway at {conn.peer} failed mesh authentication")
                await conn.send(FrameType.CHAT_ERROR, metadata={"error": "mesh_auth_failed"})
                conn.writer.close()
                return
            link = Link(st["gid"], st["name"], conn, "in", conn.peer, close=self._closer(conn), users=st["users"])
            link.live_udp = st.get("live_udp")
            link.caps = st.get("caps") or []
            if not await self._link_up(link):
                await conn.send(FrameType.AUTH, metadata={"ok": False, "error": "duplicate_link"})
                conn.writer.close()
                return
            st["link"] = link
            await conn.send(FrameType.AUTH, metadata={"ok": True, "gateway_id": self.me})
            await self._after_up(link)
            return
        await self.handle_frame(st["link"], h, payload)

    @staticmethod
    def _closer(conn: Any):
        async def close() -> None:
            conn.writer.close()

        return close

    async def on_conn_closed(self, conn: Any) -> None:
        st = self._inbound.pop(conn.id, None)
        if st and st["link"]:
            await self._link_down(st["link"])

    # ------------------------------------------------------------------ link state
    async def _link_up(self, link: Link) -> bool:
        if link.gid in self.links or link.gid == self.me:
            return False
        self.links[link.gid] = link
        await self.db.set_peer(link.gid, link.name, link.addr)
        self.events.add("mesh", "link_up", f"TCP mesh link {link.direction} ⇄ {link.name} ({link.addr})", gateway_id=link.gid)
        log.info("mesh link up: %s %s", link.name, link.addr)
        if link.direction == "out":
            await self._after_up(link)
        return True

    async def _after_up(self, link: Link) -> None:
        await self._send(link, FrameType.SYNC_REQUEST, metadata={"since": await self.db.peer_cursor(link.gid)})
        for uid in self.broker.local_user_ids():
            await self._send(link, FrameType.DEVICE_JOIN, metadata={"user_id": uid, "origin": self.me, "online": True, "via": [self.me]})

    async def _link_down(self, link: Link) -> None:
        if self.links.get(link.gid) is not link:
            return
        del self.links[link.gid]
        self.events.add("mesh", "link_down", f"mesh link to {link.name} closed — messages for it are kept and resent on reconnect", gateway_id=link.gid)
        for uid, gws in list(self.remote_online.items()):
            gws.discard(link.gid)
            if not gws:
                del self.remote_online[uid]
                await self.broker.presence_changed(uid, False)

    async def _send(self, link: Link, type_: FrameType, payload: bytes = b"", **fields: Any) -> bool:
        try:
            await link.sender.send(type_, payload, **fields)
            return True
        except Exception:  # noqa: BLE001
            return False

    # ------------------------------------------------------------------ frames on an authenticated link
    async def handle_frame(self, link: Link, h: Any, p: bytes) -> None:
        t = h.type
        if t == FrameType.SYNC_REQUEST:
            since = int(h.metadata.get("since", 0) or 0)
            while True:
                rows = await self.db.journal_since(since, BATCH)
                if not rows:
                    break
                since = rows[-1]["seq"]
                if self.peer_mode:
                    rows = [r for r in rows if await self._relevant(r, link)]
                if rows:
                    await self._send(link, FrameType.SYNC_RESPONSE, json.dumps({"records": rows}).encode())
                    link.records_out += len(rows)
            self.events.add("mesh", "catch_up", f"sent journal to {link.name} up to seq {since}")
        elif t == FrameType.SYNC_RESPONSE:
            records = json.loads(p or b"{}").get("records", [])
            top = 0
            for r in records:
                await self._ingest(r, link)
                top = max(top, int(r.get("seq", 0)))
            if top:
                await self.db.set_peer(link.gid, cursor=top)
        elif t in (FrameType.DEVICE_JOIN, FrameType.DEVICE_LEAVE):
            await self._presence(h.metadata, link)
        elif t == FrameType.PING:
            self._learn(link, h.metadata)
            await self._send(link, FrameType.PONG, metadata={"echo": h.metadata.get("t"), **self._gossip(link)})
        elif t in (FrameType.SPEED_START, FrameType.SPEED_DATA, FrameType.SPEED_END, FrameType.SPEED_DONE):
            if self.speed:
                await self.speed.on_frame(link, h, p)
        elif t == FrameType.LIVE:
            self.flow(link.gid, self.me, "live")
            if self.live:
                await self.live.on_mesh_frame(link, p)
        elif t == FrameType.PONG:
            if link.ping_sent:
                link.rtt_ms = round((time.perf_counter() - link.ping_sent) * 1000, 2)
                link.ping_sent = None
            self._learn(link, h.metadata)

    async def _ingest(self, r: dict, from_link: Link) -> None:
        if r.get("origin") == self.me:
            return  # our own record came back around the mesh
        seq = await self.db.journal_append(str(r["origin"]), int(r["origin_seq"]), str(r["kind"]), r["payload"])
        if seq is None:
            return  # already seen via another path → stop the flood here
        from_link.records_in += 1
        self.flow(from_link.gid, self.me, str(r.get("kind")), origin=str(r.get("origin")))
        try:
            await self._apply(r["kind"], r["payload"])
        except Exception as e:  # noqa: BLE001
            self.events.add("mesh", "apply_error", f"{r['kind']} from {from_link.name}: {type(e).__name__}: {e}")
        if r["kind"] == "user" and r["payload"].get("home_gateway") == from_link.gid:
            from_link.users.add(r["payload"]["id"])
        if not self.peer_mode:  # gateway mode relays (multi-hop); peer mode never forwards others' records
            await self._push({"seq": seq, "origin": r["origin"], "origin_seq": r["origin_seq"], "kind": r["kind"], "payload": r["payload"]}, exclude=from_link)

    async def _push(self, rec: dict, exclude: Link | None) -> None:
        body = json.dumps({"records": [rec]}).encode()
        for link in list(self.links.values()):
            if link is exclude or (self.peer_mode and not await self._relevant(rec, link)):
                continue
            if await self._send(link, FrameType.SYNC_RESPONSE, body):
                link.records_out += 1
                self.flow(self.me, link.gid, str(rec.get("kind")), origin=str(rec.get("origin")))

    async def _home_users(self) -> list[str]:
        cur = await self.db.c.execute("SELECT id FROM users WHERE home_gateway = ?", (self.me,))
        return [r[0] for r in await cur.fetchall()]

    async def _relevant(self, rec: dict, link: Link) -> bool:
        """Peer mode: does this record concern a person whose device is on the other end of the link?"""
        kind, p = rec["kind"], rec["payload"]
        if kind == "user":
            return True  # directory of nearby names (no message content)
        if not link.users:
            return False
        if kind == "conversation":
            return bool(link.users & set(p.get("members", [])))
        cid = p.get("conversation_id")
        if kind == "receipt":
            m = await self.db.get_message(p.get("message_id", ""))
            cid = m["conversation_id"] if m else None
        if not cid:
            return False
        return bool(link.users & set(await self.db.conversation_members(cid)))

    async def _ensure_user(self, uid: str) -> None:
        if not await self.db.get_user(uid):
            await self.db.upsert_user(uid, "Unknown")

    async def _apply(self, kind: str, p: dict) -> None:
        db = self.db
        if kind == "user":
            await db.upsert_user(p["id"], p["display_name"], p.get("username"), bool(p.get("cloud_linked")))
            if p.get("home_gateway"):
                await db.set_home_gateway(p["id"], p["home_gateway"])
        elif kind == "conversation":
            for m in p["members"]:
                await self._ensure_user(m)
            await db.ensure_conversation(p["id"], p["members"], p.get("kind", "DIRECT"), p.get("title"), bool(p.get("cloud_linked")))
        elif kind == "message":
            if not await db.get_conversation(p["conversation_id"]):
                await self._ensure_user(p["sender_id"])
                await db.ensure_conversation(p["conversation_id"], [p["sender_id"]], "DIRECT")
            stored, inserted = await db.insert_message({**p, "sync_status": "NOT_REQUIRED", "delivery_status": "PERSISTED"})
            if inserted:
                self.events.add("mesh", "relay", f"message {stored['id'][:8]} arrived over the mesh → local delivery", message_id=stored["id"])
                await self.broker.deliver_local(stored)
        elif kind == "receipt":
            msg = await db.upgrade_delivery(p["message_id"], p["status"])
            if msg:
                await self.broker.notify_receipt(msg, p.get("by"))

    # ------------------------------------------------------------------ local events → journal → mesh
    async def local(self, kind: str, payload: dict) -> None:
        seq = await self.db.journal_append(self.me, None, kind, payload)
        if self.enabled and seq:
            await self._push({"seq": seq, "origin": self.me, "origin_seq": seq, "kind": kind, "payload": payload}, exclude=None)

    async def local_presence(self, user_id: str, online: bool) -> None:
        md = {"user_id": user_id, "origin": self.me, "online": online, "via": [self.me]}
        for link in list(self.links.values()):
            await self._send(link, FrameType.DEVICE_JOIN if online else FrameType.DEVICE_LEAVE, metadata=md)

    async def _presence(self, md: dict, from_link: Link) -> None:
        uid, origin, via = str(md.get("user_id", "")), str(md.get("origin", "")), list(md.get("via", []))
        if not uid or self.me in via or origin == self.me:
            return
        online = bool(md.get("online"))
        gws = self.remote_online.setdefault(uid, set())
        was = bool(gws)
        (gws.add if online else gws.discard)(origin)
        if not gws:
            self.remote_online.pop(uid, None)
        if was != bool(gws):
            await self.broker.presence_changed(uid, bool(gws))
        if self.peer_mode:
            return  # presence is only meaningful for directly linked devices
        fwd = {**md, "via": via + [self.me]}
        for link in list(self.links.values()):
            if link is not from_link and link.gid not in via:
                await self._send(link, FrameType.DEVICE_JOIN if online else FrameType.DEVICE_LEAVE, metadata=fwd)

    # ------------------------------------------------------------------ Network map (topology gossip + hops)
    def flow(self, src: str, dst: str, kind: str, origin: str | None = None) -> None:
        """Remember that a frame of `kind` hopped src → dst (for the map's moving dots). Never stores contents."""
        self._flow_seq += 1
        self.flows.append({"id": self._flow_seq, "from": src, "to": dst, "kind": kind[:20], "origin": origin, "at": now_ms()})
        if len(self.flows) > 120:
            del self.flows[:20]

    def _local_users(self) -> int:
        try:
            return len(self.broker.online_user_ids_local_only())
        except Exception:  # noqa: BLE001
            return 0

    def _gossip(self, to: Link) -> dict:
        if "topo" not in (to.caps or []):
            return {}
        now = time.time()
        edges = [[self.me, l.gid, l.rtt_ms, 0] for l in self.links.values()]
        for (a, b), e in self.topo.items():
            age = now - e["seen"]
            if age < TOPO_TTL_S and to.gid not in (a, b):
                edges.append([a, b, e["rtt_ms"], int(age * 1000)])
        nodes = {self.me: [self.name, self._local_users(), 0]}
        for gid, n in self.nodes.items():
            age = now - n["seen"]
            if age < TOPO_TTL_S and gid != to.gid:
                nodes[gid] = [n["name"], n["users"], int(age * 1000)]
        return {"topo": edges[:120], "nodes": dict(list(nodes.items())[:60])}

    def _learn(self, link: Link, md: dict) -> None:
        now = time.time()
        for e in (md.get("topo") or [])[:120]:
            try:
                a, b, rtt, age = str(e[0])[:64], str(e[1])[:64], e[2], max(0, int(e[3]))
            except (TypeError, ValueError, IndexError):
                continue
            if self.me in (a, b) or a == b:
                continue  # our own links are measured directly
            key = (a, b) if a < b else (b, a)
            seen = now - age / 1000
            if key not in self.topo or self.topo[key]["seen"] < seen:
                self.topo[key] = {"rtt_ms": float(rtt) if isinstance(rtt, (int, float)) else None, "seen": seen, "via": link.gid}
        for gid, n in list((md.get("nodes") or {}).items())[:60]:
            try:
                name, users, age = str(n[0])[:64], int(n[1]), max(0, int(n[2]))
            except (TypeError, ValueError, IndexError):
                continue
            if gid == self.me:
                continue
            seen = now - age / 1000
            if gid not in self.nodes or self.nodes[gid]["seen"] < seen:
                self.nodes[str(gid)[:64]] = {"name": name, "users": max(0, users), "seen": seen}

    async def topology(self, since_flow: int = 0) -> dict:
        """Everything the Network map draws. Refreshes RTTs (and gossip) at most every 3 s."""
        if self.enabled and self.links and time.monotonic() - self._last_ping > 3:
            await self.ping_all()
        now = time.time()
        for k in [k for k, e in self.topo.items() if now - e["seen"] > TOPO_TTL_S]:
            del self.topo[k]
        for g in [g for g, n in self.nodes.items() if now - n["seen"] > TOPO_TTL_S and g not in self.links]:
            del self.nodes[g]
        nodes = {self.me: {"id": self.me, "name": self.name, "users": self._local_users(), "hops": 0, "me": True}}
        edges = []
        for l in self.links.values():
            nodes[l.gid] = {"id": l.gid, "name": l.name, "users": self.nodes.get(l.gid, {}).get("users", len(l.users)), "hops": 1,
                            "address": l.addr, "direction": l.direction, "caps": list(l.caps)}
            edges.append({"a": self.me, "b": l.gid, "rtt_ms": l.rtt_ms, "age_ms": 0, "direct": True, "records_in": l.records_in, "records_out": l.records_out})
        for (a, b), e in self.topo.items():
            edges.append({"a": a, "b": b, "rtt_ms": e["rtt_ms"], "age_ms": int((now - e["seen"]) * 1000), "direct": False})
            for g in (a, b):
                if g not in nodes:
                    n = self.nodes.get(g, {})
                    nodes[g] = {"id": g, "name": n.get("name", g[:8]), "users": n.get("users", 0), "hops": 2}
        # hop count by BFS from me over all known edges
        adj: dict[str, set] = {}
        for e in edges:
            adj.setdefault(e["a"], set()).add(e["b"])
            adj.setdefault(e["b"], set()).add(e["a"])
        dist, frontier = {self.me: 0}, [self.me]
        while frontier:
            nxt = []
            for n in frontier:
                for m in adj.get(n, ()):
                    if m not in dist:
                        dist[m] = dist[n] + 1
                        nxt.append(m)
            frontier = nxt
        for g, n in nodes.items():
            n["hops"] = dist.get(g, n["hops"])
        return {"me": self.me, "enabled": self.enabled, "mode": "peer" if self.peer_mode else "gateway",
                "nodes": list(nodes.values()), "edges": edges, "flows": [f for f in self.flows if f["id"] > since_flow][-60:],
                "flow_head": self._flow_seq}

    def remote_online_ids(self) -> set[str]:
        return set(self.remote_online)

    # ------------------------------------------------------------------ keepalive + diagnostics
    async def _ping_loop(self) -> None:
        while True:
            await asyncio.sleep(self.ping_interval)
            await self.ping_all()

    async def ping_all(self, wait: float = 0.0) -> list[dict]:
        self._last_ping = time.monotonic()
        for link in list(self.links.values()):
            link.ping_sent = time.perf_counter()
            await self._send(link, FrameType.PING, metadata={"t": now_ms(), **self._gossip(link)})
        if wait:
            await asyncio.sleep(wait)
        return [l.public() for l in self.links.values()]

    async def status(self) -> dict:
        return {
            "enabled": self.enabled,
            "mode": "peer" if self.peer_mode else "gateway",
            "fingerprint": self.fp,
            "links": [l.public() for l in self.links.values()],
            "candidates": [{"gateway_id": g, "address": f"{h}:{p}"} for g, (h, p) in self.candidates.items()],
            "static_peers": self.static_peers,
            "journal_head": await self.db.journal_head(),
            "remote_online_users": len(self.remote_online),
            "auth_rejected": self.rejected,
        }
