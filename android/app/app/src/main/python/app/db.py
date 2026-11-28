"""Gateway SQLite persistence (aiosqlite). Message ids are PRIMARY KEY → inserts are idempotent."""
from __future__ import annotations

import hashlib
import json
import secrets
import uuid
from pathlib import Path
from typing import Any

import aiosqlite

from .models import DELIVERY_ORDER, now_ms

SCHEMA = """
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  username TEXT,
  cloud_linked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_name TEXT,
  device_id TEXT REFERENCES devices(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  ip TEXT,
  paired_via TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER,
  revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS pairing_tokens (
  token_hash TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mesh_journal (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  origin TEXT NOT NULL,
  origin_seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (origin, origin_seq)
);
CREATE TABLE IF NOT EXISTS mesh_peers (
  gateway_id TEXT PRIMARY KEY,
  name TEXT,
  address TEXT,
  cursor INTEGER NOT NULL DEFAULT 0,
  last_seen INTEGER
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'DIRECT',
  title TEXT,
  cloud_linked INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id TEXT NOT NULL,
  content TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'TEXT',
  created_at INTEGER NOT NULL,
  client_timestamp INTEGER,
  transport TEXT NOT NULL DEFAULT 'LOCAL',
  delivery_status TEXT NOT NULL DEFAULT 'PERSISTED',
  sync_status TEXT NOT NULL DEFAULT 'NOT_REQUIRED',
  reply_to_id TEXT,
  metadata TEXT
);
CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_sync ON messages(sync_status);
"""

SESSION_TTL_MS = 30 * 24 * 3600 * 1000


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def direct_conversation_id(a: str, b: str) -> str:
    """Deterministic id for a local-only 1:1 conversation."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "nexora-direct:" + ":".join(sorted([a, b]))))


class Database:
    def __init__(self, path: str) -> None:
        self.path = path
        self.conn: aiosqlite.Connection | None = None

    async def open(self) -> None:
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self.conn = await aiosqlite.connect(self.path)
        self.conn.row_factory = aiosqlite.Row
        await self.conn.executescript(SCHEMA)
        try:  # added for the offline mesh (older databases)
            await self.conn.execute("ALTER TABLE users ADD COLUMN home_gateway TEXT")
        except Exception:  # noqa: BLE001 — column already exists
            pass
        await self.conn.commit()

    async def close(self) -> None:
        if self.conn:
            await self.conn.close()
            self.conn = None

    @property
    def c(self) -> aiosqlite.Connection:
        assert self.conn is not None, "database not open"
        return self.conn

    # ---------- users & sessions ----------
    async def upsert_user(self, user_id: str, display_name: str, username: str | None = None, cloud_linked: bool = False) -> dict:
        await self.c.execute(
            """INSERT INTO users (id, display_name, username, cloud_linked, created_at) VALUES (?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name,
                 username = COALESCE(excluded.username, users.username),
                 cloud_linked = MAX(users.cloud_linked, excluded.cloud_linked)""",
            (user_id, display_name, username, int(cloud_linked), now_ms()),
        )
        await self.c.commit()
        return await self.get_user(user_id)  # type: ignore[return-value]

    async def get_user(self, user_id: str) -> dict | None:
        cur = await self.c.execute("SELECT id, display_name, username, cloud_linked FROM users WHERE id = ?", (user_id,))
        row = await cur.fetchone()
        return dict(row) if row else None

    async def list_users(self) -> list[dict]:
        cur = await self.c.execute("SELECT id, display_name, username, cloud_linked, home_gateway FROM users ORDER BY display_name")
        return [dict(r) for r in await cur.fetchall()]

    async def create_session(self, user_id: str, device_name: str | None = None, device_id: str | None = None) -> str:
        token = secrets.token_urlsafe(32)
        now = now_ms()
        await self.c.execute(
            "INSERT INTO sessions (token_hash, user_id, device_name, device_id, created_at, expires_at) VALUES (?,?,?,?,?,?)",
            (hash_token(token), user_id, device_name, device_id, now, now + SESSION_TTL_MS),
        )
        await self.c.commit()
        return token

    async def revoke_session(self, token: str) -> None:
        await self.c.execute("UPDATE sessions SET revoked_at = ? WHERE token_hash = ?", (now_ms(), hash_token(token)))
        await self.c.commit()

    async def session_user(self, token: str) -> dict | None:
        if not token:
            return None
        cur = await self.c.execute(
            """SELECT u.id, u.display_name, u.username, u.cloud_linked, s.device_id FROM sessions s JOIN users u ON u.id = s.user_id
               LEFT JOIN devices d ON d.id = s.device_id
               WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND d.revoked_at IS NULL""",
            (hash_token(token), now_ms()),
        )
        row = await cur.fetchone()
        return dict(row) if row else None

    # ---------- conversations ----------
    async def ensure_conversation(
        self, conv_id: str, member_ids: list[str], kind: str = "DIRECT", title: str | None = None, cloud_linked: bool = False
    ) -> dict:
        await self.c.execute(
            """INSERT INTO conversations (id, kind, title, cloud_linked, created_at) VALUES (?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET cloud_linked = MAX(conversations.cloud_linked, excluded.cloud_linked)""",
            (conv_id, kind, title, int(cloud_linked), now_ms()),
        )
        await self.c.executemany(
            "INSERT INTO conversation_members (conversation_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING",
            [(conv_id, m) for m in member_ids],
        )
        await self.c.commit()
        return await self.get_conversation(conv_id)  # type: ignore[return-value]

    async def get_conversation(self, conv_id: str) -> dict | None:
        cur = await self.c.execute("SELECT * FROM conversations WHERE id = ?", (conv_id,))
        row = await cur.fetchone()
        if not row:
            return None
        conv = dict(row)
        conv["members"] = await self.conversation_members(conv_id)
        return conv

    async def conversation_members(self, conv_id: str) -> list[str]:
        cur = await self.c.execute("SELECT user_id FROM conversation_members WHERE conversation_id = ?", (conv_id,))
        return [r[0] for r in await cur.fetchall()]

    async def is_member(self, conv_id: str, user_id: str) -> bool:
        cur = await self.c.execute(
            "SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?", (conv_id, user_id)
        )
        return await cur.fetchone() is not None

    async def list_conversations(self, user_id: str) -> list[dict]:
        cur = await self.c.execute(
            """SELECT c.id FROM conversations c JOIN conversation_members m ON m.conversation_id = c.id
               WHERE m.user_id = ?
               ORDER BY COALESCE((SELECT MAX(created_at) FROM messages WHERE conversation_id = c.id), c.created_at) DESC""",
            (user_id,),
        )
        out = []
        for (cid,) in await cur.fetchall():
            conv = await self.get_conversation(cid)
            last = await self.messages(cid, limit=1)
            conv["last_message"] = last[-1] if last else None  # type: ignore[index]
            out.append(conv)
        return out

    # ---------- messages ----------
    @staticmethod
    def _row_to_message(row: aiosqlite.Row) -> dict:
        d = dict(row)
        d["metadata"] = json.loads(d["metadata"]) if d.get("metadata") else None
        return d

    async def insert_message(self, msg: dict[str, Any]) -> tuple[dict, bool]:
        """INSERT ... ON CONFLICT(id) DO NOTHING. Returns (stored row, inserted?)."""
        cur = await self.c.execute(
            """INSERT INTO messages (id, conversation_id, sender_id, content, content_type, created_at, client_timestamp,
                 transport, delivery_status, sync_status, reply_to_id, metadata)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING""",
            (
                msg["id"],
                msg["conversation_id"],
                msg["sender_id"],
                msg["content"],
                msg.get("content_type", "TEXT"),
                msg.get("created_at") or now_ms(),
                msg.get("client_timestamp"),
                msg.get("transport", "LOCAL"),
                msg.get("delivery_status", "PERSISTED"),
                msg.get("sync_status", "NOT_REQUIRED"),
                msg.get("reply_to_id"),
                json.dumps(msg["metadata"]) if msg.get("metadata") else None,
            ),
        )
        inserted = cur.rowcount > 0
        await self.c.commit()
        stored = await self.get_message(msg["id"])
        return stored, inserted  # type: ignore[return-value]

    async def get_message(self, message_id: str) -> dict | None:
        cur = await self.c.execute("SELECT * FROM messages WHERE id = ?", (message_id,))
        row = await cur.fetchone()
        return self._row_to_message(row) if row else None

    async def upgrade_delivery(self, message_id: str, status: str) -> dict | None:
        """Move delivery_status forward only (PERSISTED → DELIVERED → READ)."""
        msg = await self.get_message(message_id)
        if not msg or status not in DELIVERY_ORDER:
            return msg
        current = msg["delivery_status"]
        current_idx = DELIVERY_ORDER.index(current) if current in DELIVERY_ORDER else -1
        if DELIVERY_ORDER.index(status) > current_idx:
            await self.c.execute("UPDATE messages SET delivery_status = ? WHERE id = ?", (status, message_id))
            await self.c.commit()
            msg["delivery_status"] = status
        return msg

    async def messages(self, conv_id: str, before: int | None = None, limit: int = 50) -> list[dict]:
        cur = await self.c.execute(
            """SELECT * FROM messages WHERE conversation_id = ? AND created_at < ?
               ORDER BY created_at DESC, rowid DESC LIMIT ?""",
            (conv_id, before if before is not None else 2**62, limit),
        )
        rows = [self._row_to_message(r) for r in await cur.fetchall()]
        rows.reverse()
        return rows

    async def stats(self) -> dict:
        cur = await self.c.execute(
            "SELECT COUNT(*), SUM(sync_status = 'PENDING_SYNC'), (SELECT COUNT(*) FROM users), (SELECT COUNT(*) FROM conversations) FROM messages"
        )
        total, pending, users, convs = await cur.fetchone()
        return {"messages": total or 0, "pending_sync": pending or 0, "users": users or 0, "conversations": convs or 0}

    # ---------- devices & pairing ----------
    async def create_device(self, name: str, ip: str | None, paired_via: str) -> str:
        did = str(uuid.uuid4())
        await self.c.execute(
            "INSERT INTO devices (id, name, ip, paired_via, created_at, last_seen_at) VALUES (?,?,?,?,?,?)",
            (did, name[:64], ip, paired_via, now_ms(), now_ms()),
        )
        await self.c.commit()
        return did

    async def create_pairing(self, ttl_ms: int = 5 * 60_000) -> dict:
        """Single-use pairing secret: long token (QR) + short code (manual entry). Only hashes are stored."""
        token = secrets.token_urlsafe(32)
        alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        code = "".join(secrets.choice(alphabet) for _ in range(8))
        now = now_ms()
        await self.c.execute(
            "INSERT INTO pairing_tokens (token_hash, code_hash, created_at, expires_at) VALUES (?,?,?,?)",
            (hash_token(token), hash_token(code), now, now + ttl_ms),
        )
        await self.c.execute("DELETE FROM pairing_tokens WHERE expires_at < ?", (now - 3600_000,))
        await self.c.commit()
        return {"token": token, "code": code, "expires_at": now + ttl_ms}

    async def claim_pairing(self, secret: str) -> bool:
        """Atomically consume a pairing token or code. False if unknown, expired or already used."""
        h = hash_token(secret.strip() if len(secret.strip()) > 8 else secret.strip().upper())
        cur = await self.c.execute(
            """UPDATE pairing_tokens SET used_at = ?
               WHERE (token_hash = ? OR code_hash = ?) AND used_at IS NULL AND expires_at > ?""",
            (now_ms(), h, h, now_ms()),
        )
        await self.c.commit()
        return cur.rowcount == 1

    async def user_devices(self, user_id: str) -> list[dict]:
        cur = await self.c.execute(
            """SELECT d.id, d.name, d.ip, d.paired_via, d.created_at, d.last_seen_at, d.revoked_at,
                      COUNT(s.token_hash) AS sessions
               FROM devices d JOIN sessions s ON s.device_id = d.id
               WHERE s.user_id = ? GROUP BY d.id ORDER BY d.created_at DESC""",
            (user_id,),
        )
        return [dict(r) for r in await cur.fetchall()]

    async def revoke_device(self, user_id: str, device_id: str) -> list[str]:
        """Revoke a device the user owns a session on. Returns revoked session token hashes."""
        cur = await self.c.execute("SELECT token_hash FROM sessions WHERE device_id = ? AND user_id = ?", (device_id, user_id))
        hashes = [r[0] for r in await cur.fetchall()]
        if not hashes:
            return []
        now = now_ms()
        await self.c.execute("UPDATE devices SET revoked_at = ? WHERE id = ?", (now, device_id))
        await self.c.execute("UPDATE sessions SET revoked_at = ? WHERE device_id = ?", (now, device_id))
        await self.c.commit()
        return hashes

    async def touch_device(self, device_id: str | None) -> None:
        if device_id:
            await self.c.execute("UPDATE devices SET last_seen_at = ? WHERE id = ?", (now_ms(), device_id))
            await self.c.commit()

    # ---------- sync outbox ----------
    async def pending_sync(self, user_id: str, limit: int = 100) -> list[dict]:
        cur = await self.c.execute(
            """SELECT * FROM messages WHERE sender_id = ? AND sync_status IN ('PENDING_SYNC', 'SYNCING')
               ORDER BY created_at LIMIT ?""",
            (user_id, limit),
        )
        return [self._row_to_message(r) for r in await cur.fetchall()]

    async def count_pending_sync(self, user_id: str | None = None) -> int:
        q = "SELECT COUNT(*) FROM messages WHERE sync_status IN ('PENDING_SYNC', 'SYNCING')"
        args: tuple = ()
        if user_id:
            q += " AND sender_id = ?"
            args = (user_id,)
        cur = await self.c.execute(q, args)
        return (await cur.fetchone())[0]

    async def set_sync_status(self, ids: list[str], status: str) -> None:
        if ids:
            await self.c.executemany("UPDATE messages SET sync_status = ? WHERE id = ?", [(status, i) for i in ids])
            await self.c.commit()

    async def kv_get(self, k: str) -> str | None:
        cur = await self.c.execute("SELECT v FROM kv WHERE k = ?", (k,))
        r = await cur.fetchone()
        return r[0] if r else None

    async def kv_set(self, k: str, v: str) -> None:
        await self.c.execute("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", (k, v))
        await self.c.commit()

    # ---------- offline mesh journal ----------
    async def journal_append(self, origin: str, origin_seq: int | None, kind: str, payload: dict) -> int | None:
        """Append a record. Local records pass origin_seq=None (it becomes their own seq).
        Returns the local seq, or None if (origin, origin_seq) was already journaled (dedup)."""
        now = now_ms()
        if origin_seq is None:
            cur = await self.c.execute(
                "INSERT INTO mesh_journal (origin, origin_seq, kind, payload, created_at) VALUES (?, -1, ?, ?, ?)",
                (origin, kind, json.dumps(payload), now),
            )
            seq = cur.lastrowid
            await self.c.execute("UPDATE mesh_journal SET origin_seq = ? WHERE seq = ?", (seq, seq))
            await self.c.commit()
            return seq
        cur = await self.c.execute(
            "INSERT OR IGNORE INTO mesh_journal (origin, origin_seq, kind, payload, created_at) VALUES (?,?,?,?,?)",
            (origin, origin_seq, kind, json.dumps(payload), now),
        )
        await self.c.commit()
        return cur.lastrowid if cur.rowcount == 1 else None

    async def journal_since(self, since: int, limit: int = 200) -> list[dict]:
        cur = await self.c.execute("SELECT seq, origin, origin_seq, kind, payload FROM mesh_journal WHERE seq > ? ORDER BY seq LIMIT ?", (since, limit))
        return [{**dict(r), "payload": json.loads(r["payload"])} for r in await cur.fetchall()]

    async def journal_head(self) -> int:
        cur = await self.c.execute("SELECT COALESCE(MAX(seq), 0) FROM mesh_journal")
        return (await cur.fetchone())[0]

    async def peer_cursor(self, gid: str) -> int:
        cur = await self.c.execute("SELECT cursor FROM mesh_peers WHERE gateway_id = ?", (gid,))
        r = await cur.fetchone()
        return r[0] if r else 0

    async def set_peer(self, gid: str, name: str | None = None, address: str | None = None, cursor: int | None = None) -> None:
        await self.c.execute(
            """INSERT INTO mesh_peers (gateway_id, name, address, cursor, last_seen) VALUES (?,?,?,COALESCE(?,0),?)
               ON CONFLICT(gateway_id) DO UPDATE SET name = COALESCE(excluded.name, mesh_peers.name),
                 address = COALESCE(excluded.address, mesh_peers.address),
                 cursor = MAX(mesh_peers.cursor, COALESCE(?, mesh_peers.cursor)), last_seen = excluded.last_seen""",
            (gid, name, address, cursor, now_ms(), cursor),
        )
        await self.c.commit()

    async def set_home_gateway(self, user_id: str, gid: str) -> None:
        await self.c.execute("UPDATE users SET home_gateway = COALESCE(home_gateway, ?) WHERE id = ?", (gid, user_id))
        await self.c.commit()

    async def undelivered_for(self, user_id: str, since_ms: int, limit: int = 200) -> list[dict]:
        """Store-and-forward backlog: messages to this user that no device has acknowledged yet."""
        cur = await self.c.execute(
            """SELECT m.* FROM messages m JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
               WHERE m.sender_id <> ? AND m.delivery_status = 'PERSISTED' AND m.created_at > ? ORDER BY m.created_at LIMIT ?""",
            (user_id, user_id, since_ms, limit),
        )
        return [self._row_to_message(r) for r in await cur.fetchall()]
