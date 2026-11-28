"""/api/linkbridge/* — mounted on the gateway's HTTP server. Every route: loopback + Host + Origin + token."""
from __future__ import annotations

import asyncio
import contextlib
import json

from fastapi import APIRouter, Request, WebSocket

from ..pairing import qr_svg
from ..netinfo import lan_ip

router = APIRouter(prefix="/api/linkbridge")


def lb(request) -> "object":
    return request.app.state.linkbridge


def guard(request, require_token: bool = True, token: str | None = None):
    from fastapi import HTTPException

    g = getattr(request.app.state, "linkbridge_guard", None)
    if g is None:
        raise HTTPException(503, getattr(request.app.state, "linkbridge_error", "LinkBridge is not running"))
    g.check(request, require_token, token)
    return request.app.state.linkbridge


@router.get("/session")
async def session(request: Request):
    """Hands the control token to the UI served from this computer (Origin/Host/loopback checked)."""
    s = guard(request, require_token=False)
    return {"token": request.app.state.linkbridge_guard.token, "device": (await s.status())["device"]}


@router.get("/status")
async def status(request: Request):
    return await guard(request).status()


@router.get("/peers")
async def peers(request: Request):
    return {"peers": await guard(request).peers_view()}


@router.get("/peers/{device_id}/connection")
async def connection(device_id: str, request: Request):
    s = guard(request)
    st = s.cm.peers.get(device_id)
    link = s.links.get(device_id)
    return {"device_id": device_id, **(st.view() if st else {"state": "UNKNOWN"}),
            "endpoint": f"{link.remote[0]}:{link.remote[1]}" if link else None, "tls": link.writer.get_extra_info("ssl_object").version() if link else None,
            "version": link.version if link else None, "bytes_in": link.bytes_in if link else 0, "bytes_out": link.bytes_out if link else 0}


async def _body(request: Request) -> dict:
    try:
        d = await request.json()
        return d if isinstance(d, dict) else {}
    except ValueError:
        return {}


@router.post("/peers/connect")
async def connect(request: Request):
    s = guard(request)
    b = await _body(request)
    host, port = str(b.get("host", "")).strip(), int(b.get("port") or s.cfg.peer_port)
    if not host:
        return {"ok": False, "error": "host required"}
    return await s.connect_ip(host, port)


@router.post("/peers/{device_id}/pair")
async def pair(device_id: str, request: Request):
    return await guard(request).pair(device_id)


@router.post("/peers/{device_id}/revoke")
async def revoke(device_id: str, request: Request):
    await guard(request).revoke(device_id)
    return {"ok": True}


@router.post("/peers/{device_id}/block")
async def block(device_id: str, request: Request):
    await guard(request).block(device_id, True)
    return {"ok": True}


@router.post("/peers/{device_id}/unblock")
async def unblock(device_id: str, request: Request):
    await guard(request).block(device_id, False)
    return {"ok": True}


@router.post("/peers/{device_id}/auto-accept")
async def auto_accept(device_id: str, request: Request):
    s = guard(request)
    on = bool((await _body(request)).get("on"))
    await s.store.set_auto_accept(device_id, on)
    await s.store.audit("settings.auto_accept", device_id, on=on)
    return {"ok": True}


@router.get("/pairing/requests")
async def pairing_requests(request: Request):
    return {"requests": guard(request).pairing.public_requests()}


@router.post("/pairing/requests/{rid}/{decision}")
async def pairing_decide(rid: str, decision: str, request: Request):
    s = guard(request)
    return {"ok": await s.decide_pairing(rid, decision == "approve")}


@router.post("/pairing/code")
async def pairing_code(request: Request):
    s = guard(request)
    c = s.pair_code(lan_ip())
    return {**c, "qr_svg": qr_svg(c["code"]), "expires_in_s": 600}


@router.post("/pairing/use-code")
async def use_code(request: Request):
    s = guard(request)
    return await s.pair_with_code(str((await _body(request)).get("code", "")))


@router.get("/audit")
async def audit(request: Request, kind: str = "", peer: str = "", limit: int = 200):
    return {"events": await guard(request).store.audit_list(kind or None, peer or None, max(1, min(limit, 1000)))}


@router.websocket("/ws")
async def ws(websocket: WebSocket):
    """Live state pushes to the LinkBridge UI (token in the query string: browsers can't set WS headers)."""
    try:
        s = guard(websocket, token=websocket.query_params.get("token", ""))
    except Exception:  # noqa: BLE001
        await websocket.close(code=4403)
        return
    await websocket.accept()
    q: asyncio.Queue = asyncio.Queue(maxsize=500)

    def push(ev: dict) -> None:
        with contextlib.suppress(asyncio.QueueFull):
            q.put_nowait(ev)

    s.listeners.append(push)
    try:
        await websocket.send_text(json.dumps({"kind": "hello", "status": await s.status()}))
        while True:
            ev = await q.get()
            await websocket.send_text(json.dumps(ev, default=str))
    except Exception:  # noqa: BLE001 — client went away
        pass
    finally:
        with contextlib.suppress(ValueError):
            s.listeners.remove(push)


# ---------------------------------------------------------------- messaging (LinkBridge → Messages; never NEXORA Messages)
@router.get("/conversations")
async def conversations(request: Request):
    return {"conversations": await guard(request).messaging.conversations()}


@router.post("/conversations")
async def create_conversation(request: Request):
    s = guard(request)
    b = await _body(request)
    members = [str(m) for m in b.get("members") or []][:32]
    for m in members:
        if not await s.store.trusted(m):
            from fastapi import HTTPException

            raise HTTPException(400, f"{m[:8]} is not a trusted device")
    if not members:
        return {"ok": False, "error": "pick at least one device"}
    return {"ok": True, "conversation": await s.messaging.create_conversation(members, b.get("title") or None)}


@router.get("/conversations/{cid}/messages")
async def messages(cid: str, request: Request):
    return {"messages": await guard(request).messaging.messages(cid)}


@router.post("/conversations/{cid}/messages")
async def send_message(cid: str, request: Request):
    s = guard(request)
    b = await _body(request)
    body = str(b.get("body", "")).strip()
    attachment = None
    if b.get("staged"):  # attachment: offer the staged files to every member through the transfer manager
        conv = await s.messaging.conversation(cid)
        files = _staged(s, str(b["staged"]))
        batches = {}
        for m in conv["members"] if conv else []:
            if m != s.me and await s.store.trusted(m):
                batches[m] = (await s.transfers.offer(m, files))["batch_id"]
        attachment = {"names": [f.name for f in files], "batches": batches}
    if not body and not attachment:
        return {"ok": False, "error": "empty message"}
    return {"ok": True, "message": await s.messaging.send(cid, body, attachment)}


@router.post("/messages/{mid}/retry")
async def retry_message(mid: str, request: Request):
    await guard(request).messaging.retry(mid)
    return {"ok": True}


@router.get("/search")
async def search(request: Request, q: str = ""):
    return {"results": await guard(request).messaging.search(q)}


# ---------------------------------------------------------------- transfers
def _staged(s, batch: str) -> list:
    from fastapi import HTTPException

    if not batch.isalnum():
        raise HTTPException(400, "bad batch")
    d = s.cfg.staging_dir / batch
    if not d.is_dir():
        raise HTTPException(404, "nothing staged")
    return sorted(d.iterdir())


@router.post("/stage/{batch}")
async def stage(batch: str, request: Request, path: str = ""):
    """Browser drag-and-drop / file picker → streamed to the gateway's staging folder (relative paths kept for folders)."""
    from fastapi import HTTPException

    from .transfers.folder_manifest import safe_rel_path

    s = guard(request)
    if not batch.isalnum() or len(batch) > 40:
        raise HTTPException(400, "bad batch")
    try:
        rel = safe_rel_path(path)
    except ValueError:
        raise HTTPException(400, "unsafe path") from None
    target = s.cfg.staging_dir / batch / rel.as_posix()
    target.parent.mkdir(parents=True, exist_ok=True)
    n = 0
    with open(target, "wb") as f:
        async for chunk in request.stream():
            f.write(chunk)
            n += len(chunk)
    return {"ok": True, "bytes": n}


@router.get("/transfers")
async def transfers(request: Request):
    return {"transfers": await guard(request).transfers.view()}


@router.post("/transfers")
async def send_files(request: Request):
    """Send staged uploads (`staged`) or paths on this computer (`paths`, confined to the allowed folders)."""
    from fastapi import HTTPException

    from .security import confine

    s = guard(request)
    b = await _body(request)
    peer = str(b.get("peer_id", ""))
    files = _staged(s, str(b["staged"])) if b.get("staged") else [confine(p, s.cfg.roots) for p in b.get("paths") or []]
    try:
        return {"ok": True, **await s.transfers.offer(peer, files)}
    except PermissionError as e:
        raise HTTPException(403, str(e)) from None
    except FileNotFoundError as e:
        raise HTTPException(404, str(e)) from None


@router.post("/transfers/accept")
async def accept(request: Request):
    from .security import confine

    s = guard(request)
    b = await _body(request)
    dest = confine(b["dest"], s.cfg.roots) if b.get("dest") else None
    return await s.transfers.accept([str(i) for i in b.get("ids") or []], dest)


@router.post("/transfers/reject")
async def reject(request: Request):
    s = guard(request)
    await s.transfers.reject([str(i) for i in (await _body(request)).get("ids") or []])
    return {"ok": True}


@router.post("/transfers/{tid}/{action}")
async def transfer_action(tid: str, action: str, request: Request):
    from fastapi import HTTPException

    s = guard(request)
    fn = {"pause": s.transfers.pause, "resume": s.transfers.resume, "retry": s.transfers.resume, "cancel": s.transfers.cancel}.get(action)
    if not fn:
        raise HTTPException(404, "unknown action")
    await fn(tid)
    return {"ok": True}


@router.get("/roots")
async def roots(request: Request):
    s = guard(request)
    return {"received": str(s.cfg.received_dir), "roots": [str(r) for r in s.cfg.roots]}


# ---------------------------------------------------------------- folder sync
@router.get("/sync/folders")
async def sync_folders(request: Request):
    return {"folders": await guard(request).sync.folders()}


@router.post("/sync/folders")
async def sync_add(request: Request):
    from fastapi import HTTPException

    from .security import confine

    s = guard(request)
    b = await _body(request)
    path = confine(str(b.get("path", "")), s.cfg.roots)
    try:
        return {"ok": True, "folder": await s.sync.add_folder(path, str(b.get("peer_id", "")), str(b.get("mode", "two-way")))}
    except PermissionError as e:
        raise HTTPException(403, str(e)) from None
    except ValueError:
        raise HTTPException(400, "mode must be two-way or send-only") from None


@router.post("/sync/folders/{fid}/{action}")
async def sync_action(fid: str, action: str, request: Request):
    from fastapi import HTTPException

    s = guard(request)
    if action == "pause":
        await s.sync.set_paused(fid, True)
    elif action == "resume":
        await s.sync.set_paused(fid, False)
    elif action == "sync-now":
        await s.sync.changed(fid, force=True)
    elif action == "remove":
        await s.sync.remove_folder(fid)
    else:
        raise HTTPException(404, "unknown action")
    return {"ok": True}


@router.get("/sync/folders/{fid}/conflicts")
async def sync_conflicts(fid: str, request: Request):
    return {"conflicts": await guard(request).sync.conflicts(fid)}


@router.post("/sync/conflicts/{cid}/resolve")
async def sync_resolve(cid: str, request: Request):
    s = guard(request)
    keep = str((await _body(request)).get("keep", "both"))
    await s.sync.resolve(cid, keep if keep in ("mine", "theirs", "both") else "both")
    return {"ok": True}


@router.get("/sync/folders/{fid}/history")
async def sync_history(fid: str, request: Request, path: str = ""):
    s = guard(request)
    f = await s.sync.folder(fid)
    return {"versions": s.sync.history(f, path) if f and path else []}
