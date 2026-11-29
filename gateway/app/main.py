"""NEXORA gateway: FastAPI (HTTP+WS on 8765) + real TCP broker (8766) + real UDP discovery (8767).

Run:  python -m app.main     (from gateway/, venv active)
"""
from __future__ import annotations

import json
import logging
import re
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, WebSocket
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .config import get_settings
from .db import Database, direct_conversation_id
from .diagnostics import EventLog
from .models import FrameType, now_ms
from .netinfo import lan_ip
from .pairing import new_pairing, qr_terminal
from .files.transfer import CHUNK_SIZE, TransferManager
from .sync import run_sync
from .mesh.manager import MeshManager, fingerprint
from .tcp.broker import TcpBroker
from .tcp.client import TcpClient
from .udp.discovery import Discovery
from .ws_adapter import handle_local_ws

settings = get_settings()
from .linkbridge.config import enabled_from_env as _lb_enabled  # noqa: E402 (no heavy imports)

LINKBRIDGE_ENABLED = _lb_enabled()
logging.basicConfig(level=settings.log_level.upper(), format="%(asctime)s %(levelname)-5s %(name)s: %(message)s")
log = logging.getLogger("nexora.gateway")


class RedactSecrets(logging.Filter):
    """Session tokens travel in the /ws/local query string; never let them reach a log line."""

    _re = re.compile(r"(token|ticket|pair)=[^&\s\"']+")

    def filter(self, record: logging.LogRecord) -> bool:
        msg = record.getMessage()
        red = self._re.sub(lambda m: m.group(1) + "=REDACTED", msg)
        if red != msg:
            record.msg, record.args = red, ()
        return True


def install_redaction() -> None:
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access", ""):
        logging.getLogger(name).addFilter(RedactSecrets())
    for h in logging.getLogger().handlers + logging.getLogger("uvicorn").handlers + logging.getLogger("uvicorn.access").handlers:
        h.addFilter(RedactSecrets())


install_redaction()
for _noisy in ("aiosqlite", "asyncio", "httpx", "httpcore", "multipart", "websockets", "uvicorn.protocols"):
    logging.getLogger(_noisy).setLevel(logging.WARNING)


def load_gateway_id(data_dir: Path) -> str:
    data_dir.mkdir(parents=True, exist_ok=True)
    f = data_dir / "gateway_id"
    if f.exists():
        return f.read_text().strip()
    gid = str(uuid.uuid4())
    f.write_text(gid)
    return gid


@asynccontextmanager
async def lifespan(app: FastAPI):
    install_redaction()  # uvicorn configures its loggers after import; attach again
    events = EventLog()
    db = Database(settings.database_path)
    await db.open()
    gid = load_gateway_id(settings.data_dir)
    files = TransferManager(settings.data_dir / "files", settings.max_file_mb * 1024 * 1024)
    broker = TcpBroker(db, events, settings.host, settings.tcp_port, idle_timeout=settings.tcp_idle_timeout, files=files)
    await broker.start()
    discovery = Discovery(
        gid,
        settings.gateway_name,
        settings.http_port,
        broker.port,
        settings.udp_port,
        events,
        broadcast_addr=settings.udp_broadcast_addr,
        heartbeat=settings.heartbeat_interval,
        timeout=settings.device_timeout,
        mesh_fp=fingerprint(settings.effective_mesh_key) if settings.effective_mesh_key else None,
    )
    mesh = MeshManager(db, events, broker, gid, settings.gateway_name, settings.effective_mesh_key or None, settings.mesh_peers.split(",") if settings.mesh_peers else [], peer_mode=settings.peer_mode)
    broker.mesh = mesh
    from .live import LiveHub

    live = LiveHub(mesh, settings.live_udp_port)
    try:
        await live.start()
        mesh.live_udp = live.udp_port
    except OSError as e:
        log.error("live voice UDP port unavailable: %s", e)
    mesh.live = live
    app.state.live = live
    from .netlab import SpeedTests

    speed = SpeedTests(mesh)
    speed.live = live
    mesh.speed = live.speed = speed
    app.state.speed = speed
    discovery.on_peer = mesh.on_peer
    discovery.on_peer_gone = mesh.on_peer_gone
    try:
        await discovery.start()
    except OSError as e:
        events.add("udp", "error", f"UDP discovery failed to start: {e}")
        log.error("UDP discovery failed to start: %s", e)
    app.state.events, app.state.db, app.state.broker, app.state.discovery = events, db, broker, discovery
    app.state.files = files
    app.state.mesh = mesh
    await mesh.start()
    app.state.linkbridge = app.state.linkbridge_guard = None
    if LINKBRIDGE_ENABLED:
        # LinkBridge: separate P2P section (own ports 8768/8769, own tables, own API). Failure never stops NEXORA.
        from .linkbridge.config import LbConfig
        from .linkbridge.security import Guard, load_or_create_token
        from .linkbridge.service import LinkBridge

        origins = [f"http://localhost:{settings.http_port}", f"http://127.0.0.1:{settings.http_port}", *[o.strip() for o in settings.cors_origins.split(",") if o.strip()]]
        import socket as _socket

        # name devices after the computer ("Mahi-Laptop"), not the generic app name, so two PCs are easy to tell apart
        lb_name = settings.gateway_name if settings.gateway_name not in ("NEXORA", "NEXORA-Gateway") else (_socket.gethostname() or "NEXORA device")
        lbc = LbConfig.from_env(settings.data_dir, lb_name, origins, settings.cloud_api_url)
        try:
            lbs = LinkBridge(lbc)
            await lbs.start()
            app.state.linkbridge = lbs
            app.state.linkbridge_guard = Guard(load_or_create_token(lbc.data_dir), origins)
        except Exception as e:  # noqa: BLE001 — LinkBridge must never take NEXORA down with it
            app.state.linkbridge_error = f"LinkBridge failed to start: {e}"
            log.error("LinkBridge failed to start: %s", e)
    app.state.gateway_id, app.state.started = gid, time.time()
    ip = lan_ip()
    app.state.lan_url = f"http://{ip}:{settings.http_port}"
    log.info("NEXORA gateway %s ready — open %s (HTTP %d, TCP %d, UDP %d)", settings.gateway_name, app.state.lan_url, settings.http_port, broker.port, discovery.udp_port)
    if settings.require_pairing and settings.http_port and not settings.peer_mode:
        # Printed to the terminal (stdout), never to the log. Expires in 5 minutes; /pair makes new ones.
        p = await new_pairing(db, gid, app.state.lan_url)
        print(f"\nScan to pair a phone (expires in 5 min) — or open {app.state.lan_url} and enter code {p['code']}")
        print(qr_terminal(p["url"]), flush=True)
    try:
        yield
    finally:
        if app.state.linkbridge:
            await app.state.linkbridge.stop()
        await mesh.stop()
        live.stop()
        await discovery.stop()
        await broker.stop()
        await db.close()


app = FastAPI(title="NEXORA Gateway", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
    allow_methods=["*"],
    allow_headers=["Authorization", "Content-Type"],
)


# ---------- auth dependency ----------
async def local_user(request: Request, authorization: Annotated[str, Header()] = "") -> dict:
    token = authorization[7:] if authorization.startswith("Bearer ") else ""
    user = await request.app.state.db.session_user(token)
    if not user:
        raise HTTPException(401, "invalid local session")
    return user


LocalUser = Annotated[dict, Depends(local_user)]


def is_loopback(request: Request) -> bool:
    host = request.client.host if request.client else ""
    return host in ("127.0.0.1", "::1", "localhost")


async def optional_user(request: Request, authorization: Annotated[str, Header()] = "") -> dict | None:
    token = authorization[7:] if authorization.startswith("Bearer ") else ""
    return await request.app.state.db.session_user(token) if token else None


# ---------- health ----------
@app.get("/api/health")
async def health(request: Request):
    s = request.app.state
    return {
        "ok": True,
        "service": "nexora-gateway",
        "gateway_id": s.gateway_id,
        "gateway_name": settings.gateway_name,
        "lan_url": s.lan_url,
        "ports": {"http": settings.http_port, "tcp": s.broker.port, "udp": s.discovery.udp_port},
        "tcp_listening": s.broker.listening,
        "udp_running": s.discovery.running,
        "pairing_required": settings.require_pairing and not settings.peer_mode and not is_loopback(request),
        "mode": settings.mode,
        "cloud_sync_configured": bool(settings.cloud_api_url),
        "time": now_ms(),
    }


# ---------- local sessions ----------
class SessionIn(BaseModel):
    display_name: str = Field(min_length=1, max_length=64)
    device_name: str | None = Field(default=None, max_length=64)
    cloud_access_token: str | None = Field(default=None, max_length=2000)
    pairing_secret: str | None = Field(default=None, max_length=200)


@app.post("/api/local/session")
async def create_session(body: SessionIn, request: Request):
    db: Database = request.app.state.db
    if body.cloud_access_token:
        if not settings.cloud_api_url:
            raise HTTPException(400, "gateway has no NEXORA_CLOUD_API_URL configured")
        try:
            async with httpx.AsyncClient(timeout=5) as h:
                r = await h.get(
                    settings.cloud_api_url.rstrip("/") + "/api/auth/me",
                    headers={"Authorization": f"Bearer {body.cloud_access_token}"},
                )
        except httpx.HTTPError:
            raise HTTPException(502, "cloud unreachable — create a local-only profile instead") from None
        if r.status_code != 200:
            raise HTTPException(401, "cloud token rejected")
        cu = r.json()["user"]
        user = await db.upsert_user(cu["id"], cu["display_name"], cu["username"], cloud_linked=True)
    else:
        user = await db.upsert_user(str(uuid.uuid4()), body.display_name)
    ip = request.client.host if request.client else None
    device_name = (body.device_name or "Browser")[:64]
    if is_loopback(request):
        device_id = await db.create_device(device_name, ip, "host")
    elif settings.require_pairing:
        if not body.pairing_secret or not await db.claim_pairing(body.pairing_secret):
            request.app.state.events.add("http", "pairing_rejected", f"session refused for {ip}: invalid or expired pairing")
            raise HTTPException(403, "pairing_required")
        device_id = await db.create_device(device_name, ip, "pairing")
        request.app.state.events.add("http", "paired", f"device paired from {ip}")
    else:
        device_id = await db.create_device(device_name, ip, "open")
    token = await db.create_session(user["id"], device_name, device_id)
    await db.set_home_gateway(user["id"], request.app.state.gateway_id)
    await request.app.state.mesh.local("user", {**user, "home_gateway": request.app.state.gateway_id})
    request.app.state.events.add("http", "session", f"local session for {user['display_name']}", user_id=user["id"])
    return {"token": token, "user": user}


@app.get("/api/local/me")
async def me(user: LocalUser):
    return {"user": user}


@app.get("/api/local/users")
async def users(user: LocalUser, request: Request):
    online = request.app.state.broker.online_user_ids()
    return {"users": [{**u, "online": u["id"] in online} for u in await request.app.state.db.list_users() if u["id"] != user["id"]]}


# ---------- Network Lab: map, X-ray, speed duel ----------
@app.get("/api/local/netmap")
async def netmap(user: LocalUser, request: Request, since_flow: int = 0):
    """Live topology: this node, mesh links (measured RTT), nodes/edges learned by gossip (multi-hop), UDP-discovered
    devices not linked yet, and recent hops (kinds only — never contents)."""
    st = request.app.state
    topo = await st.mesh.topology(since_flow)
    known = {n["id"] for n in topo["nodes"]}
    seen = [{"id": p.gateway_id, "name": p.gateway_name, "address": f"{p.ip}:{p.tcp_port}", "age_s": round(time.monotonic() - p.last_seen, 1),
             "same_mesh": bool(p.mesh) and p.mesh == st.mesh.fp}
            for p in list(st.discovery.peers.values()) if p.gateway_id not in known]
    people = {}
    for link in list(st.mesh.links.values()):
        names = []
        for uid in list(link.users)[:8]:
            u = await st.db.get_user(uid)
            if u:
                names.append(u["display_name"])
        people[link.gid] = names
    me_users = [u["display_name"] for uid in list(st.broker.online_user_ids_local_only())[:8] if (u := await st.db.get_user(uid))]
    people[topo["me"]] = me_users
    return {**topo, "udp_seen": seen, "people": people, "device": settings.gateway_name, "lan_ip": lan_ip(),
            "ports": {"tcp": st.broker.port, "udp_discovery": st.discovery.udp_port, "udp_live": st.live.udp_port if st.live else None}}


@app.get("/api/local/xray")
async def xray(user: LocalUser, request: Request, since: int = 0):
    """Packet inspector feed. Only on the device running NEXORA (loopback): in gateway mode other people's traffic
    passes through this node, so phones on the LAN don't get it. Bodies/secrets are never recorded."""
    if not is_loopback(request):
        raise HTTPException(403, "X-ray is only available on the device running NEXORA")
    from .netlab import capture

    capture.touch()
    recs = capture.since(since)
    return {"records": recs, "head": recs[-1]["seq"] if recs else since, **capture.stats()}


class SpeedIn(BaseModel):
    peer: str = Field(min_length=1, max_length=64)
    lanes: list[str] = Field(default_factory=lambda: ["tcp", "udp"], max_length=2)
    tcp_bytes: int = Field(default=16 * 1024 * 1024, ge=64 * 1024, le=64 * 1024 * 1024)
    udp_packets: int = Field(default=4000, ge=50, le=20_000)


@app.post("/api/local/speedtest")
async def speedtest_start(body: SpeedIn, user: LocalUser, request: Request):
    lanes = [l for l in dict.fromkeys(body.lanes) if l in ("tcp", "udp")]
    if not lanes:
        raise HTTPException(400, "lanes must include tcp and/or udp")
    try:
        return request.app.state.speed.start(body.peer, lanes, body.tcp_bytes, body.udp_packets)
    except LookupError as e:
        raise HTTPException(404, str(e)) from None
    except PermissionError as e:
        raise HTTPException(409, str(e)) from None


@app.get("/api/local/speedtest/{rid}")
async def speedtest_get(rid: str, user: LocalUser, request: Request):
    run = request.app.state.speed.runs.get(rid)
    if not run:
        raise HTTPException(404, "unknown test")
    return run


@app.get("/api/local/nearby")
async def nearby_people(user: LocalUser, request: Request):
    """People Near Me (LAN): everyone reachable device-to-device right now.

    - devices linked over the mesh (UDP discovery + TCP link), with that link's measured round-trip time;
    - in gateway mode, other people connected to this same gateway.
    """
    st = request.app.state
    out: dict[str, dict] = {}
    for link in list(st.mesh.links.values()):
        for uid in list(link.users):
            if uid == user["id"]:
                continue
            u = await st.db.get_user(uid)
            if u:
                out[uid] = {"user": {k: u.get(k) for k in ("id", "display_name", "username", "cloud_linked")}, "device": link.name,
                            "rtt_ms": round(link.rtt_ms, 1) if link.rtt_ms is not None else None, "since": int(link.since * 1000), "via": "lan"}
    for uid in st.broker.local_user_ids():
        if uid != user["id"] and uid not in out and (u := await st.db.get_user(uid)):
            out[uid] = {"user": {k: u.get(k) for k in ("id", "display_name", "username", "cloud_linked")}, "device": settings.gateway_name,
                        "rtt_ms": None, "since": None, "via": "this-gateway"}
    return {"people": sorted(out.values(), key=lambda p: (p["rtt_ms"] is None, p["rtt_ms"] or 0)),
            "me": {"device": settings.gateway_name, "mode": settings.mode, "linked_devices": len(st.mesh.links)}}


class ConversationIn(BaseModel):
    member_ids: list[str] = Field(min_length=1, max_length=50)
    id: str | None = Field(default=None, max_length=64)
    title: str | None = Field(default=None, max_length=64)
    cloud_linked: bool = False


@app.post("/api/local/conversations")
async def create_conversation(body: ConversationIn, user: LocalUser, request: Request):
    db: Database = request.app.state.db
    members = sorted(set(body.member_ids) | {user["id"]})
    for m in members:
        if not await db.get_user(m):
            raise HTTPException(404, f"unknown user {m}")
    kind = "DIRECT" if len(members) == 2 and not body.title else "GROUP"
    conv_id = body.id or (direct_conversation_id(*members) if kind == "DIRECT" else str(uuid.uuid4()))
    existing = await db.get_conversation(conv_id)
    if existing and user["id"] not in existing["members"]:
        raise HTTPException(403, "not a member")
    conv = await db.ensure_conversation(conv_id, members, kind, body.title, body.cloud_linked)
    await request.app.state.mesh.local("conversation", {"id": conv["id"], "members": conv["members"], "kind": conv["kind"], "title": conv["title"], "cloud_linked": conv["cloud_linked"]})
    return {"conversation": conv}


@app.get("/api/local/conversations")
async def list_conversations(user: LocalUser, request: Request):
    return {"conversations": await request.app.state.db.list_conversations(user["id"])}


@app.get("/api/local/conversations/{conv_id}/messages")
async def conversation_messages(
    conv_id: str, user: LocalUser, request: Request, before: int | None = None, limit: int = Query(50, ge=1, le=200)
):
    db: Database = request.app.state.db
    if not await db.is_member(conv_id, user["id"]):
        raise HTTPException(403, "not a member")
    msgs = await db.messages(conv_id, before, limit)
    return {"messages": msgs, "has_more": len(msgs) == limit}


# ---------- pairing & devices ----------
@app.post("/api/local/pairing")
async def create_pairing(request: Request, user: Annotated[dict | None, Depends(optional_user)]):
    """A signed-in user (to add their phone) or this computer itself can mint a pairing QR."""
    if not user and not is_loopback(request):
        raise HTTPException(401, "sign in or use this computer to create a pairing code")
    s = request.app.state
    s.events.add("http", "pairing_created", "new pairing QR/code created (5 min)")
    return await new_pairing(s.db, s.gateway_id, s.lan_url)


@app.get("/pair", include_in_schema=False)
async def pair_page(request: Request):
    if not is_loopback(request):
        raise HTTPException(403, "open /pair on the gateway computer")
    return HTMLResponse(PAIR_PAGE)


@app.get("/api/local/devices")
async def list_devices(user: LocalUser, request: Request):
    devices = await request.app.state.db.user_devices(user["id"])
    return {"devices": [{**d, "current": d["id"] == user.get("device_id")} for d in devices]}


@app.delete("/api/local/devices/{device_id}")
async def revoke_device(device_id: str, user: LocalUser, request: Request):
    s = request.app.state
    hashes = await s.db.revoke_device(user["id"], device_id)
    if not hashes:
        raise HTTPException(404, "device not found")
    closed = s.broker.drop_sessions(hashes)
    s.events.add("http", "device_revoked", f"device {device_id[:8]} revoked, {closed} TCP connection(s) closed")
    return {"ok": True, "sessions_revoked": len(hashes), "connections_closed": closed}


# ---------- files ----------
@app.get("/api/local/files/{transfer_id}")
async def download_file(transfer_id: str, user: LocalUser, request: Request):
    s = request.app.state
    try:
        found = s.files.file_path(transfer_id)
    except Exception:  # noqa: BLE001 — invalid id format
        found = None
    if not found:
        raise HTTPException(404, "file not found")
    path, t = found
    if not await s.db.is_member(t.conversation_id, user["id"]):
        raise HTTPException(403, "not a member")
    return FileResponse(path, filename=t.name, media_type=t.mime, headers={"X-Content-SHA256": t.sha256, "Cache-Control": "private, no-store"})


@app.post("/diagnostics/test/file")
async def diag_test_file(request: Request):
    """1 MB loopback over a REAL TCP socket: FILE_START → 4×FILE_CHUNK (+ACK) → FILE_COMPLETE with SHA-256 check."""
    import hashlib
    import os

    s = request.app.state
    db: Database = s.db
    user = await db.upsert_user("00000000-0000-4000-8000-00000000d1a9", "Diagnostics")
    conv = await db.ensure_conversation("nexora-diagnostics-loopback", [user["id"]], "GROUP", "Diagnostics")
    token = await db.create_session(user["id"], "diagnostics")
    data = os.urandom(1024 * 1024)
    sha = hashlib.sha256(data).hexdigest()
    tid = "d1a9" + sha[:28]
    total = len(data) // CHUNK_SIZE
    c = TcpClient("127.0.0.1", s.broker.port)
    t0 = time.perf_counter()
    try:
        await c.connect()
        await c.authenticate(token)
        meta = {"transfer_id": tid, "conversation_id": conv["id"], "name": "diag-1MB.bin", "size": len(data), "sha256": sha, "total_chunks": total, "chunk_size": CHUNK_SIZE}
        await c.send(FrameType.FILE_START, json.dumps(meta).encode())
        h, _ = await c.recv_type(FrameType.FILE_ACK, FrameType.CHAT_ERROR)
        if h.type == FrameType.CHAT_ERROR:
            raise RuntimeError(h.metadata.get("error"))
        for i in range(total):
            chunk = data[i * CHUNK_SIZE : (i + 1) * CHUNK_SIZE]
            await c.send(FrameType.FILE_CHUNK, chunk, metadata={"transfer_id": tid, "index": i, "sha256": hashlib.sha256(chunk).hexdigest()})
            h, _ = await c.recv_type(FrameType.FILE_ACK, FrameType.CHAT_ERROR)
            if h.type == FrameType.CHAT_ERROR:
                raise RuntimeError(h.metadata.get("error"))
        await c.send(FrameType.FILE_COMPLETE, metadata={"transfer_id": tid, "diagnostic": True})
        h, _ = await c.recv_type(FrameType.FILE_COMPLETE, FrameType.CHAT_ERROR)
        if h.type == FrameType.CHAT_ERROR:
            raise RuntimeError(h.metadata.get("error"))
        ms = (time.perf_counter() - t0) * 1000
        path, t = s.files.file_path(tid)
        on_disk = hashlib.sha256(path.read_bytes()).hexdigest()
        return {"ok": True, "size": len(data), "chunks": total, "ms": round(ms, 1), "mbps": round(len(data) / 1048576 / (ms / 1000), 1), "sha256": sha, "sha256_match": on_disk == sha and h.metadata.get("sha256_match") is True}
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": f"{type(e).__name__}: {e}"}, status_code=502)
    finally:
        await c.close()
        s.files.cancel(user["id"], tid)
        await db.revoke_session(token)


# ---------- cloud sync ----------
class SyncIn(BaseModel):
    cloud_access_token: str = Field(min_length=10, max_length=2000)


@app.post("/api/local/sync")
async def sync_now(body: SyncIn, user: LocalUser, request: Request):
    s = request.app.state
    if not user["cloud_linked"]:
        return {"skipped": "local-only profile", "pending": 0}
    report = await run_sync(s.db, s.events, settings.cloud_api_url, body.cloud_access_token, user)
    report["pending"] = await s.db.count_pending_sync(user["id"])
    return report


@app.get("/api/local/sync/status")
async def sync_status(user: LocalUser, request: Request):
    return {"pending": await request.app.state.db.count_pending_sync(user["id"])}


if LINKBRIDGE_ENABLED:
    from .linkbridge.router import router as _lb_router

    app.include_router(_lb_router)


# ---------- WebSocket → TCP adapter ----------
class LiveIn(BaseModel):
    to: str = Field(min_length=1, max_length=64)
    kind: str = Field(min_length=1, max_length=40)
    data: dict | list | str | int | float | bool | None = None


@app.post("/api/local/live")
async def live_send(body: LiveIn, user: LocalUser, request: Request):
    """Live channel (not stored): call signalling, game moves, waves, location pings — to one person or '*' (everyone nearby)."""
    if len(json.dumps(body.data)) > 60_000:
        raise HTTPException(413, "payload too large")
    n = await request.app.state.live.send(user, body.to, body.kind, body.data)
    return {"delivered_to": n}


@app.get("/api/local/live/stats")
async def live_stats(user: LocalUser, request: Request):
    lv = request.app.state.live
    return {"udp_port": lv.udp_port, "sent_frames": lv.sent_frames, "voice_from": lv.stats}


@app.websocket("/ws/live")
async def ws_live(ws: WebSocket):
    """Browser side of the live channel: JSON events in/out, binary = walkie-talkie voice frames."""
    user = await ws.app.state.db.session_user(ws.query_params.get("token", ""))
    if not user:
        await ws.close(code=4401)
        return
    await ws.accept()
    live = ws.app.state.live
    live.attach(user["id"], ws)
    try:
        while True:
            m = await ws.receive()
            if m.get("type") == "websocket.disconnect":
                break
            if m.get("bytes"):
                b = m["bytes"]
                to = "*"
                if b[:1] == b"@" and len(b) > 37:  # "@" + 36-char user id = voice to one person
                    to, b = b[1:37].decode(), b[37:]
                await live.voice_from_browser(user["id"], to, b)
            elif m.get("text"):
                try:
                    j = json.loads(m["text"])
                except ValueError:
                    continue
                if j.get("type") == "ping":
                    await ws.send_text('{"type":"pong"}')
                elif j.get("to") and j.get("kind"):
                    await live.send(user, str(j["to"])[:64], str(j["kind"])[:40], j.get("data"))
    except Exception:  # noqa: BLE001
        pass
    finally:
        live.detach(user["id"], ws)


@app.websocket("/ws/local")
async def ws_local(ws: WebSocket):
    s = ws.app.state
    await handle_local_ws(ws, s.db, s.events, s.broker.port)


# ---------- diagnostics ----------
@app.get("/diagnostics/status")
async def diag_status(request: Request):
    s = request.app.state
    last_hb = s.events.last("udp", "received")
    return {
        "gateway_id": s.gateway_id,
        "gateway_name": settings.gateway_name,
        "lan_url": s.lan_url,
        "uptime_s": round(time.time() - s.started),
        "tcp": {
            "listening": s.broker.listening,
            "port": s.broker.port,
            "connections": len(s.broker.connections),
            "online_users": len(s.broker.online_user_ids()),
            "frames_in": s.broker.frames_in,
            "frames_out": s.broker.frames_out,
        },
        "udp": {**s.discovery.status(), "last_packet_received": last_hb["at"] if last_hb else None},
        "db": await s.db.stats(),
        "pairing_required": settings.require_pairing,
        "cloud_api_url": settings.cloud_api_url or None,
        "mesh": await s.mesh.status(),
        "files": {"active": len(s.files.active), "completed": s.files.completed, "max_mb": settings.max_file_mb},
    }


@app.get("/diagnostics/events")
async def diag_events(request: Request, since: int = 0, source: str | None = None):
    return {"events": request.app.state.events.list(since, source)}


@app.post("/diagnostics/test/tcp")
async def diag_test_tcp(request: Request):
    """Opens a NEW real TCP socket to the broker, does HELLO + PING/PONG, reports latency."""
    port = request.app.state.broker.port
    t0 = time.perf_counter()
    c = TcpClient("127.0.0.1", port)
    try:
        await c.connect(timeout=3)
        connect_ms = (time.perf_counter() - t0) * 1000
        await c.send(FrameType.HELLO)
        rtts = [round(await c.ping(timeout=3), 2) for _ in range(3)]
        return {"ok": True, "broker": f"127.0.0.1:{port}", "client": c.local_addr, "connect_ms": round(connect_ms, 2), "ping_rtt_ms": rtts}
    except Exception as e:  # noqa: BLE001
        return JSONResponse({"ok": False, "error": f"{type(e).__name__}: {e}"}, status_code=502)
    finally:
        await c.close()


@app.post("/diagnostics/test/mesh")
async def diag_test_mesh(request: Request):
    """PING every gateway-to-gateway TCP link and report the real round-trip times."""
    m: MeshManager = request.app.state.mesh
    if not m.enabled:
        return JSONResponse({"ok": False, "error": "mesh disabled — set NEXORA_MESH_KEY on every gateway"}, status_code=503)
    links = await m.ping_all(wait=1.0)
    return {"ok": True, "links": links, "note": None if links else "no linked gateways yet (same key + same LAN, or NEXORA_MESH_PEERS)"}


@app.post("/diagnostics/test/udp")
async def diag_test_udp(request: Request, wait: float = Query(2.0, ge=0.2, le=10)):
    """Broadcasts a real DISCOVER and collects ANNOUNCE replies from other gateways on the LAN."""
    d: Discovery = request.app.state.discovery
    if not d.running:
        return JSONResponse({"ok": False, "error": "UDP discovery is not running"}, status_code=503)
    result = await d.probe(wait)
    result["ok"] = True
    result["note"] = None if result["replies"] else "DISCOVER sent; no other NEXORA gateway replied within the wait window."
    return result


# ---------- frontend (same origin → no mixed-content issue on LAN) ----------
_dist = (Path(__file__).resolve().parent.parent / settings.frontend_dist).resolve()
if (_dist / "assets").is_dir():
    app.mount("/assets", StaticFiles(directory=_dist / "assets"), name="assets")


@app.get("/{path:path}", include_in_schema=False)
async def spa(path: str):
    if path.startswith(("api/", "ws/", "diagnostics/", "pair")):
        raise HTTPException(404)
    candidate = (_dist / path).resolve()
    if path and candidate.is_file() and _dist in candidate.parents:
        return FileResponse(candidate)
    index = _dist / "index.html"
    if index.exists():
        return FileResponse(index, headers={"Cache-Control": "no-cache"})
    return JSONResponse({"error": "frontend not built", "hint": "cd frontend; npm run build"}, status_code=503)


if __name__ == "__main__":
    import uvicorn

    uvicorn.run("app.main:app", host=settings.host, port=settings.http_port, log_level=settings.log_level.lower())


PAIR_PAGE = """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Pair a device · NEXORA</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#101216;color:#F5F6FA;font:15px system-ui,sans-serif}
.card{background:#191D24;border:1px solid #2a303c;border-radius:20px;padding:28px;max-width:380px;text-align:center}
.qr{background:#fff;border-radius:12px;padding:12px;margin:16px auto;width:260px}.qr svg{width:100%;height:auto;display:block}
.code{font:700 28px ui-monospace,monospace;letter-spacing:4px;color:#37C6B0}.muted{color:#9AA3B2;font-size:13px}
button{margin-top:14px;background:#6C63FF;color:#fff;border:0;border-radius:12px;height:44px;padding:0 18px;font-weight:600;cursor:pointer}
</style></head><body><div class="card"><h2 style="margin:0">Pair a device</h2>
<p class="muted">Scan with the phone's camera (same Wi-Fi), or open the URL below and enter the code.</p>
<div class="qr" id="qr">…</div><div class="code" id="code"></div><p class="muted" id="url"></p><p class="muted" id="exp"></p>
<button onclick="load()">New code</button></div><script>
let t;async function load(){const r=await fetch('/api/local/pairing',{method:'POST'});const p=await r.json();
document.getElementById('qr').innerHTML=p.qr_svg;document.getElementById('code').textContent=p.code;
document.getElementById('url').textContent=p.url.split('/#')[0];clearInterval(t);t=setInterval(()=>{const s=Math.max(0,Math.round((p.expires_at-Date.now())/1000));
document.getElementById('exp').textContent=s?('Expires in '+Math.floor(s/60)+':'+String(s%60).padStart(2,'0')+' · single use'):'Expired';},500)}load();</script></body></html>"""
