"""Browser WebSocket ⇄ real TCP adapter.

Browsers can't open raw TCP sockets, so each browser session gets its own WebSocket here, and
this adapter opens a REAL TCP connection to the broker on its behalf. Every local chat message
is converted to a binary frame and goes over that socket.

Browser → adapter JSON:
  {type:"send", message:{id, conversation_id, content, content_type, client_timestamp, reply_to_id?, metadata?}}
  {type:"delivered"|"read", message_id}
  {type:"ping", t}
Adapter → browser JSON:
  {type:"ready", user, tcp:{local, broker}}   {type:"ack", id, status, duplicate?, message?, by?}
  {type:"message", message}   {type:"presence", user_id, online}   {type:"pong", t, tcp_rtt_ms}
  {type:"error", error, detail?, id?}
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging

from fastapi import WebSocket, WebSocketDisconnect

from .db import Database
from .diagnostics import EventLog
from .models import FrameType
from .tcp.client import TcpClient
from .tcp.framing import ConnectionClosed, FrameError

log = logging.getLogger("nexora.ws")


async def handle_local_ws(ws: WebSocket, db: Database, events: EventLog, broker_port: int) -> None:
    token = ws.query_params.get("token", "")
    user = await db.session_user(token)
    if not user:
        await ws.close(code=4401, reason="invalid session")
        return
    await ws.accept()

    client = TcpClient("127.0.0.1", broker_port)
    try:
        await client.connect()
        auth = await client.authenticate(token)
        if not auth.get("ok"):
            await ws.send_json({"type": "error", "error": "tcp_auth_failed"})
            await ws.close(code=4401)
            return
    except (OSError, asyncio.TimeoutError, FrameError) as e:
        events.add("ws", "error", f"adapter could not reach TCP broker: {type(e).__name__}")
        await ws.send_json({"type": "error", "error": "broker_unreachable"})
        await ws.close(code=1011)
        return

    events.add("ws", "open", f"browser session {user['display_name']} ⇄ TCP {client.local_addr}", user_id=user["id"])
    await ws.send_json(
        {"type": "ready", "user": user, "tcp": {"local": client.local_addr, "broker": f"127.0.0.1:{broker_port}"}}
    )
    pending_pings: dict[str, float] = {}

    pending_chunk: dict | None = None  # a file_chunk header waiting for its binary WS message

    async def browser_to_tcp() -> None:
        nonlocal pending_chunk
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                raise WebSocketDisconnect(msg.get("code", 1000))
            if msg.get("bytes") is not None:
                if not pending_chunk:
                    await ws.send_json({"type": "error", "error": "unexpected_binary"})
                    continue
                await client.send(FrameType.FILE_CHUNK, msg["bytes"], metadata=pending_chunk)
                pending_chunk = None
                continue
            try:
                ev = json.loads(msg.get("text") or "")
                kind = ev.get("type")
            except (json.JSONDecodeError, AttributeError):
                await ws.send_json({"type": "error", "error": "invalid_json"})
                continue
            if kind == "file_start":
                await client.send(FrameType.FILE_START, json.dumps(ev.get("meta") or {}).encode())
            elif kind == "file_chunk":
                pending_chunk = {"transfer_id": str(ev.get("transfer_id", "")), "index": int(ev.get("index", -1)), "sha256": str(ev.get("sha256", ""))}
            elif kind == "file_complete":
                await client.send(FrameType.FILE_COMPLETE, metadata={"transfer_id": str(ev.get("transfer_id", "")), "message_id": str(ev.get("message_id", ""))})
            elif kind == "file_cancel":
                await client.send(FrameType.FILE_CANCEL, metadata={"transfer_id": str(ev.get("transfer_id", ""))})
            elif kind == "send":
                msg = ev.get("message") or {}
                await client.send(
                    FrameType.CHAT_SEND,
                    json.dumps(msg).encode(),
                    conversation_id=str(msg.get("conversation_id", ""))[:64] or None,
                )
            elif kind in ("delivered", "read"):
                await client.send(
                    FrameType.CHAT_ACK,
                    metadata={"message_id": str(ev.get("message_id", "")), "status": "READ" if kind == "read" else "DELIVERED"},
                )
            elif kind == "ping":
                h = await client.send(FrameType.PING, metadata={"t": ev.get("t")})
                pending_pings[h.message_id] = asyncio.get_running_loop().time()
                if len(pending_pings) > 20:
                    pending_pings.pop(next(iter(pending_pings)))
            else:
                await ws.send_json({"type": "error", "error": "unknown_type", "detail": str(kind)[:32]})

    async def tcp_to_browser() -> None:
        while True:
            h, payload = await client.recv()
            t = h.type
            if t == FrameType.CHAT_DELIVER:
                await ws.send_json({"type": "message", "message": json.loads(payload)})
            elif t == FrameType.CHAT_ACK:
                out = {"type": "ack", "id": h.metadata.get("message_id"), "status": h.metadata.get("status")}
                if "duplicate" in h.metadata:
                    out["duplicate"] = h.metadata["duplicate"]
                if "by" in h.metadata:
                    out["by"] = h.metadata["by"]
                if payload:
                    out["message"] = json.loads(payload)
                await ws.send_json(out)
            elif t == FrameType.CHAT_ERROR:
                await ws.send_json(
                    {
                        "type": "error",
                        "error": h.metadata.get("error"),
                        "detail": h.metadata.get("detail"),
                        "id": h.metadata.get("message_id"),
                        "transfer_id": h.metadata.get("transfer_id"),
                        "index": h.metadata.get("index"),
                    }
                )
            elif t == FrameType.FILE_ACK:
                await ws.send_json({"type": "file_ack", **h.metadata})
            elif t == FrameType.FILE_COMPLETE:
                await ws.send_json({"type": "file_complete", **h.metadata, "message": json.loads(payload) if payload else None})
            elif t in (FrameType.DEVICE_JOIN, FrameType.DEVICE_LEAVE):
                await ws.send_json({"type": "presence", "user_id": h.sender_id, "online": t == FrameType.DEVICE_JOIN})
            elif t == FrameType.PONG:
                # PONG has its own message_id; match by echo of the browser's t value
                started = pending_pings.pop(next(iter(pending_pings)), None) if pending_pings else None
                rtt = (asyncio.get_running_loop().time() - started) * 1000 if started else None
                await ws.send_json({"type": "pong", "t": h.metadata.get("echo"), "tcp_rtt_ms": round(rtt, 2) if rtt else None})

    tasks = [asyncio.create_task(browser_to_tcp()), asyncio.create_task(tcp_to_browser())]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for t in done:
            exc = t.exception()
            if exc and not isinstance(exc, (WebSocketDisconnect, ConnectionClosed, OSError)):
                log.warning("adapter task ended: %r", exc)
    finally:
        for t in tasks:
            t.cancel()
        for t in tasks:
            with contextlib.suppress(BaseException):
                await t
        await client.close()
        with contextlib.suppress(Exception):
            await ws.close()
        events.add("ws", "close", f"browser session {user['display_name']} closed", user_id=user["id"])
