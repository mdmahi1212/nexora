"""Real TCP message broker (asyncio.start_server).

Every local chat message travels: browser —WS→ adapter —TCP (this broker)→ SQLite → recipients.

Protocol per connection:
  HELLO            → HELLO (server info)
  AUTH {token}     → AUTH {ok, user_id}    binds the connection to a gateway session user
  PING             → PONG
  CHAT_SEND        → CHAT_ACK {PERSISTED} to sender, CHAT_DELIVER to every other member connection
  CHAT_ACK {DELIVERED|READ} from a recipient → stored, forwarded to the sender's connections
"""
from __future__ import annotations

import asyncio
import contextlib
import itertools
import json
import logging
import uuid
from typing import Any

from pydantic import ValidationError

from ..netlab import capture
from ..db import Database, hash_token
from ..files.transfer import TransferError, TransferManager
from ..diagnostics import EventLog
from ..models import FrameHeader, FrameType, OutgoingMessage, now_ms
from .framing import (
    DEFAULT_MAX_FRAME,
    ConnectionClosed,
    FrameDecodeError,
    FrameTooLarge,
    encode_frame,
    read_frame,
)

log = logging.getLogger("nexora.tcp")


class Connection:
    _ids = itertools.count(1)

    def __init__(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self.id = next(self._ids)
        self.reader = reader
        self.writer = writer
        peer = writer.get_extra_info("peername")
        self.peer = f"{peer[0]}:{peer[1]}" if peer else "?"
        sock = writer.get_extra_info("sockname")
        self.local = f"{sock[0]}:{sock[1]}" if sock else "?"
        self.user_id: str | None = None
        self.display_name: str | None = None
        self.session_hash: str | None = None
        self.kind = "client"  # or "gateway" (offline mesh link)
        self._lock = asyncio.Lock()

    async def send(self, type_: FrameType, payload: bytes = b"", **fields: Any) -> None:
        header = FrameHeader(type=type_, **fields)
        data = encode_frame(header, payload)
        capture.tcp("out", self.local, self.peer, header, len(payload), channel="mesh" if self.kind == "gateway" else "device")
        async with self._lock:
            self.writer.write(data)
            await self.writer.drain()  # backpressure
        log.debug("TCP → %s id=%s len=%d conn=%d", type_.value, header.message_id, len(data), self.id)


class TcpBroker:
    def __init__(
        self,
        db: Database,
        events: EventLog,
        host: str = "0.0.0.0",
        port: int = 8766,
        max_frame: int = DEFAULT_MAX_FRAME,
        idle_timeout: float | None = 120.0,
        files: TransferManager | None = None,
        mesh: Any = None,
    ) -> None:
        self.files = files
        self.mesh = mesh  # MeshManager (offline gateway mesh), attached by main
        self.db = db
        self.events = events
        self.host = host
        self.port = port
        self.max_frame = max_frame
        self.idle_timeout = idle_timeout
        self.server: asyncio.base_events.Server | None = None
        self.connections: dict[int, Connection] = {}
        self.frames_in = 0
        self.frames_out = 0

    # ---------- lifecycle ----------
    async def start(self) -> None:
        self.server = await asyncio.start_server(self._handle, self.host, self.port)
        self.port = self.server.sockets[0].getsockname()[1]
        self.events.add("tcp", "listening", f"TCP broker listening on {self.host}:{self.port}", port=self.port)
        log.info("TCP broker listening on %s:%d", self.host, self.port)

    async def stop(self) -> None:
        if self.server:
            self.server.close()
            for conn in list(self.connections.values()):
                conn.writer.close()
            with contextlib.suppress(Exception):
                await asyncio.wait_for(self.server.wait_closed(), 2)
            self.server = None

    @property
    def listening(self) -> bool:
        return self.server is not None and self.server.is_serving()

    def drop_sessions(self, session_hashes: list[str]) -> int:
        """Close TCP connections authenticated with revoked sessions."""
        n = 0
        for c in list(self.connections.values()):
            if c.session_hash in session_hashes:
                c.writer.close()
                n += 1
                self.events.add("tcp", "revoked", f"#{c.id} closed: device revoked", conn=c.id)
        return n

    def local_user_ids(self) -> set[str]:
        return {c.user_id for c in self.connections.values() if c.user_id}

    def online_user_ids(self) -> set[str]:
        """Online on this gateway OR on any gateway reachable over the mesh."""
        return self.local_user_ids() | (self.mesh.remote_online_ids() if self.mesh else set())

    # ---------- offline mesh hooks ----------
    async def deliver_local(self, stored: dict) -> None:
        """A message that arrived over the mesh: push it to every member device connected here."""
        members = await self.db.conversation_members(stored["conversation_id"])
        body = json.dumps(stored).encode()
        for member in members:
            for target in self._conns_for(member):
                await self._send(target, FrameType.CHAT_DELIVER, body, sender_id=stored["sender_id"], recipient_id=member,
                                 conversation_id=stored["conversation_id"], metadata={"message_id": stored["id"], "via": "mesh"})

    async def notify_receipt(self, msg: dict, by: str | None) -> None:
        for target in self._conns_for(msg["sender_id"]):
            await self._send(target, FrameType.CHAT_ACK, sender_id=by, conversation_id=msg["conversation_id"],
                             metadata={"message_id": msg["id"], "status": msg["delivery_status"], "by": by})

    async def presence_changed(self, user_id: str, online: bool) -> None:
        if self._conns_for(user_id):
            return  # locally connected → local presence wins
        await self._broadcast(FrameType.DEVICE_JOIN if online else FrameType.DEVICE_LEAVE, exclude=None, sender_id=user_id, metadata={"via": "mesh"})

    async def _deliver_backlog(self, conn: Connection) -> None:
        """Store-and-forward: messages that waited while this person had no device online."""
        rows = await self.db.undelivered_for(conn.user_id or "", now_ms() - 7 * 86_400_000)
        for m in rows:
            await self._send(conn, FrameType.CHAT_DELIVER, json.dumps(m).encode(), sender_id=m["sender_id"], recipient_id=conn.user_id,
                             conversation_id=m["conversation_id"], metadata={"message_id": m["id"], "backlog": True})
        if rows:
            self.events.add("tcp", "backlog", f"#{conn.id}: delivered {len(rows)} stored message(s) after reconnect", conn=conn.id)

    def online_user_ids_local_only(self) -> set[str]:
        return self.local_user_ids()

    def _conns_for(self, user_id: str) -> list[Connection]:
        return [c for c in self.connections.values() if c.user_id == user_id]

    # ---------- per-connection loop ----------
    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        conn = Connection(reader, writer)
        self.connections[conn.id] = conn
        self.events.add("tcp", "connect", f"TCP connection #{conn.id} from {conn.peer}", conn=conn.id, peer=conn.peer)
        try:
            while True:
                try:
                    header, payload = await read_frame(reader, self.max_frame, self.idle_timeout)
                except ConnectionClosed:
                    break
                except FrameTooLarge as e:
                    self.events.add("tcp", "rejected", f"#{conn.id} frame too large: {e}", conn=conn.id)
                    with contextlib.suppress(Exception):
                        await conn.send(FrameType.CHAT_ERROR, metadata={"error": "frame_too_large", "detail": str(e)})
                    break  # stream can no longer be trusted
                except FrameDecodeError as e:
                    self.events.add("tcp", "rejected", f"#{conn.id} bad frame: {e}", conn=conn.id)
                    await conn.send(FrameType.CHAT_ERROR, metadata={"error": "bad_frame", "detail": str(e)})
                    continue  # length prefix was valid → stream still aligned
                except asyncio.TimeoutError:
                    self.events.add("tcp", "timeout", f"#{conn.id} idle timeout", conn=conn.id)
                    break
                self.frames_in += 1
                capture.tcp("in", conn.local, conn.peer, header, len(payload), channel="mesh" if conn.kind == "gateway" or header.type == FrameType.HELLO and header.metadata.get("role") == "gateway" else "device")
                log.debug("TCP ← %s id=%s len=%d conn=%d", header.type.value, header.message_id, header.payload_length, conn.id)
                await self._dispatch(conn, header, payload)
        except (ConnectionResetError, BrokenPipeError, OSError) as e:
            self.events.add("tcp", "error", f"#{conn.id} socket error: {type(e).__name__}", conn=conn.id)
        finally:
            self.connections.pop(conn.id, None)
            writer.close()
            with contextlib.suppress(Exception):
                await writer.wait_closed()
            self.events.add("tcp", "disconnect", f"TCP connection #{conn.id} closed", conn=conn.id, user_id=conn.user_id)
            if conn.kind == "gateway" and self.mesh:
                await self.mesh.on_conn_closed(conn)
            if conn.user_id and not self._conns_for(conn.user_id):
                await self._broadcast(FrameType.DEVICE_LEAVE, sender_id=conn.user_id, exclude=None)
                if self.mesh:
                    await self.mesh.local_presence(conn.user_id, False)

    async def _send(self, conn: Connection, type_: FrameType, payload: bytes = b"", **fields: Any) -> None:
        try:
            await conn.send(type_, payload, **fields)
            self.frames_out += 1
        except (ConnectionResetError, BrokenPipeError, OSError, RuntimeError):
            pass  # peer gone; cleanup happens in its own handler

    async def _broadcast(self, type_: FrameType, exclude: Connection | None, **fields: Any) -> None:
        for c in list(self.connections.values()):
            if c is not exclude and c.user_id:
                await self._send(c, type_, **fields)

    # ---------- dispatch ----------
    async def _dispatch(self, conn: Connection, h: FrameHeader, payload: bytes) -> None:
        t = h.type
        if self.mesh and (conn.kind == "gateway" or (t == FrameType.HELLO and h.metadata.get("role") == "gateway")):
            await self.mesh.handle_inbound(conn, h, payload)
            return
        if t == FrameType.PING:
            await self._send(conn, FrameType.PONG, metadata={"echo": h.metadata.get("t"), "server_ts": now_ms()})
            return
        if t == FrameType.HELLO:
            await self._send(
                conn,
                FrameType.HELLO,
                metadata={"server": "nexora-broker", "protocol_version": 1, "conn": conn.id},
            )
            return
        if t == FrameType.AUTH:
            await self._auth(conn, h)
            return
        if not conn.user_id:
            await self._send(conn, FrameType.CHAT_ERROR, metadata={"error": "unauthenticated", "ref": h.message_id})
            return
        if t == FrameType.CHAT_SEND:
            await self._chat_send(conn, h, payload)
        elif t == FrameType.CHAT_ACK:
            await self._chat_ack(conn, h)
        elif t in (FrameType.FILE_START, FrameType.FILE_CHUNK, FrameType.FILE_COMPLETE, FrameType.FILE_CANCEL):
            await self._file(conn, h, payload)
        else:
            await self._send(conn, FrameType.CHAT_ERROR, metadata={"error": "unsupported_type", "type": t.value})

    async def _auth(self, conn: Connection, h: FrameHeader) -> None:
        user = await self.db.session_user(str(h.metadata.get("token", "")))
        if not user:
            self.events.add("tcp", "auth_failed", f"#{conn.id} AUTH rejected", conn=conn.id)
            await self._send(conn, FrameType.AUTH, metadata={"ok": False, "error": "invalid_session"})
            return
        first = not self._conns_for(user["id"])
        conn.user_id, conn.display_name = user["id"], user["display_name"]
        conn.session_hash = hash_token(str(h.metadata.get("token", "")))
        self.events.add("tcp", "auth", f"#{conn.id} authenticated as {user['display_name']}", conn=conn.id, user_id=user["id"])
        await self._send(conn, FrameType.AUTH, metadata={"ok": True, "user_id": user["id"], "display_name": user["display_name"]})
        if first:
            await self._broadcast(
                FrameType.DEVICE_JOIN, exclude=conn, sender_id=user["id"], metadata={"display_name": user["display_name"]}
            )
            if self.mesh:
                await self.mesh.local_presence(user["id"], True)
        await self._deliver_backlog(conn)

    async def _chat_send(self, conn: Connection, h: FrameHeader, payload: bytes) -> None:
        try:
            out = OutgoingMessage.model_validate_json(payload)
        except ValidationError as e:
            await self._send(conn, FrameType.CHAT_ERROR, metadata={"error": "invalid_message", "detail": e.errors()[0]["msg"], "ref": h.message_id})
            return
        conv = await self.db.get_conversation(out.conversation_id)
        if not conv or conn.user_id not in conv["members"]:
            await self._send(conn, FrameType.CHAT_ERROR, metadata={"error": "forbidden", "message_id": str(out.id)})
            return
        await self._persist_and_fanout(conn, {**out.model_dump(mode="json"), "id": str(out.id)}, conv)

    async def _persist_and_fanout(self, conn: Connection, fields: dict[str, Any], conv: dict) -> dict | None:
        """Store in SQLite (idempotent), ACK the sender, deliver to every other member connection."""
        stored, inserted = await self.db.insert_message(
            {
                **fields,
                "sender_id": conn.user_id,  # bound to the authenticated connection, never from the client
                "transport": "LOCAL",
                "delivery_status": "PERSISTED",
                "sync_status": "PENDING_SYNC" if conv["cloud_linked"] else "NOT_REQUIRED",
                "created_at": now_ms(),
            }
        )
        out_conv = fields["conversation_id"]
        if stored["sender_id"] != conn.user_id or stored["conversation_id"] != out_conv:
            await self._send(conn, FrameType.CHAT_ERROR, metadata={"error": "id_conflict", "message_id": stored["id"]})
            return None
        self.events.add(
            "tcp",
            "chat",
            f"{fields.get('content_type', 'TEXT')} {stored['id'][:8]} from #{conn.id} → SQLite ({'new' if inserted else 'duplicate'})",
            message_id=stored["id"],
        )
        body = json.dumps(stored).encode()
        await self._send(
            conn,
            FrameType.CHAT_ACK,
            body,
            conversation_id=out_conv,
            metadata={"message_id": stored["id"], "status": "PERSISTED", "duplicate": not inserted},
        )
        if not inserted:
            return stored
        if self.mesh:
            await self.mesh.local("message", stored)
        for member in conv["members"]:
            for target in self._conns_for(member):
                if target is conn:
                    continue
                await self._send(
                    target,
                    FrameType.CHAT_DELIVER,
                    body,
                    sender_id=conn.user_id,
                    recipient_id=member,
                    conversation_id=out_conv,
                    metadata={"message_id": stored["id"]},
                )
        return stored

    # ---------- file transfer ----------
    async def _file(self, conn: Connection, h: FrameHeader, payload: bytes) -> None:
        if self.files is None:
            await self._send(conn, FrameType.CHAT_ERROR, metadata={"error": "files_disabled"})
            return
        tid = str(h.metadata.get("transfer_id", ""))
        try:
            if h.type == FrameType.FILE_START:
                meta = json.loads(payload or b"{}")
                tid = str(meta.get("transfer_id", ""))
                conv = await self.db.get_conversation(str(meta.get("conversation_id", "")))
                if not conv or conn.user_id not in conv["members"]:
                    raise TransferError("forbidden")
                t = self.files.start(conn.user_id or "", meta)
                self.events.add("tcp", "file_start", f"FILE_START {t.name} ({t.size} B, {t.total_chunks} chunks), resume from {len(t.received)}", transfer_id=tid)
                await self._send(conn, FrameType.FILE_ACK, metadata={"transfer_id": tid, "status": "ready", "received": sorted(t.received), "total_chunks": t.total_chunks})
            elif h.type == FrameType.FILE_CHUNK:
                index = int(h.metadata.get("index", -1))
                t = self.files.chunk(conn.user_id or "", tid, index, payload, str(h.metadata.get("sha256", "")))
                await self._send(conn, FrameType.FILE_ACK, metadata={"transfer_id": tid, "index": index, "ok": True, "received_count": len(t.received)})
            elif h.type == FrameType.FILE_COMPLETE:
                t = self.files.complete(conn.user_id or "", tid)
                self.events.add("tcp", "file_complete", f"FILE_COMPLETE {t.name}: SHA-256 verified ({t.sha256[:12]}…)", transfer_id=tid)
                message = None
                if not h.metadata.get("diagnostic"):
                    conv = await self.db.get_conversation(t.conversation_id)
                    if not conv or conn.user_id not in conv["members"]:
                        raise TransferError("forbidden")
                    mid = str(uuid.UUID(str(h.metadata.get("message_id"))))
                    message = await self._persist_and_fanout(
                        conn,
                        {
                            "id": mid,
                            "conversation_id": t.conversation_id,
                            "content": t.name,
                            "content_type": "FILE",
                            "client_timestamp": now_ms(),
                            "metadata": {"source": "LOCAL", "transfer_id": tid, "name": t.name, "size": t.size, "sha256": t.sha256, "mime": t.mime},
                        },
                        conv,
                    )
                await self._send(
                    conn,
                    FrameType.FILE_COMPLETE,
                    json.dumps(message).encode() if message else b"",
                    metadata={"transfer_id": tid, "ok": True, "sha256_match": True, "sha256": t.sha256},
                )
            elif h.type == FrameType.FILE_CANCEL:
                self.files.cancel(conn.user_id or "", tid)
                self.events.add("tcp", "file_cancel", f"FILE_CANCEL {tid[:8]}", transfer_id=tid)
                await self._send(conn, FrameType.FILE_ACK, metadata={"transfer_id": tid, "status": "cancelled"})
        except TransferError as e:
            self.events.add("tcp", "file_error", f"{h.type.value} {tid[:8]} rejected: {e.code} {e.detail}".strip(), transfer_id=tid)
            await self._send(conn, FrameType.CHAT_ERROR, metadata={"error": e.code, "detail": e.detail, "transfer_id": tid, "index": h.metadata.get("index")})
        except (ValueError, TypeError, json.JSONDecodeError) as e:
            await self._send(conn, FrameType.CHAT_ERROR, metadata={"error": "invalid_file_frame", "detail": str(e)[:100], "transfer_id": tid})

    async def _chat_ack(self, conn: Connection, h: FrameHeader) -> None:
        mid = str(h.metadata.get("message_id", ""))
        status = h.metadata.get("status")
        if status not in ("DELIVERED", "READ"):
            await self._send(conn, FrameType.CHAT_ERROR, metadata={"error": "invalid_ack"})
            return
        msg = await self.db.get_message(mid)
        if not msg or msg["sender_id"] == conn.user_id or not await self.db.is_member(msg["conversation_id"], conn.user_id or ""):
            return
        msg = await self.db.upgrade_delivery(mid, status)
        if self.mesh:
            await self.mesh.local("receipt", {"message_id": mid, "status": status, "by": conn.user_id})
        for target in self._conns_for(msg["sender_id"]):  # type: ignore[index]
            await self._send(
                target,
                FrameType.CHAT_ACK,
                sender_id=conn.user_id,
                conversation_id=msg["conversation_id"],  # type: ignore[index]
                metadata={"message_id": mid, "status": msg["delivery_status"], "by": conn.user_id},  # type: ignore[index]
            )
