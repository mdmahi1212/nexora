"""LinkBridge messaging: 1:1 and group conversations between trusted devices, stored only in local SQLite.

Groups = fan-out to each member peer with a per-recipient delivery row (queued → sent → delivered | failed).
The delivery table IS the persistent outbound queue: anything not delivered is retried whenever that peer's link comes up.
Works with no internet and no cloud — only the TLS peer links.
"""
from __future__ import annotations

import json
import time
import uuid

from ..protocol import LbType
from ..store import now_ms

MAX_BODY = 16_000


class Messaging:
    def __init__(self, lb):
        self.lb = lb
        self.store = lb.store
        lb.handlers[LbType.CHAT_MESSAGE.value] = self._on_message
        lb.handlers[LbType.CHAT_ACK.value] = self._on_ack
        lb.on_link_up.append(self.flush)

    # ---------------------------------------------------------------- conversations
    async def create_conversation(self, members: list[str], title: str | None = None) -> dict:
        me = self.lb.me
        members = sorted({*members, me})
        if len(members) == 2 and not title:  # 1:1 → stable id so both sides converge on the same conversation
            cid = "dm-" + uuid.uuid5(uuid.NAMESPACE_URL, "|".join(members)).hex[:20]
        else:
            cid = "grp-" + uuid.uuid4().hex[:20]
        await self._upsert_conv(cid, title, members)
        return await self.conversation(cid)

    async def _upsert_conv(self, cid: str, title: str | None, members: list[str]) -> None:
        t = now_ms()
        await self.store.run(
            "INSERT INTO lb_conversations(id,title,members,created_at,updated_at) VALUES (?,?,?,?,?) "
            "ON CONFLICT(id) DO UPDATE SET title=coalesce(excluded.title,title), members=excluded.members",
            (cid, (title or None) and title[:80], json.dumps(sorted(set(members))), t, t),
        )

    async def conversation(self, cid: str) -> dict | None:
        c = await self.store.one("SELECT * FROM lb_conversations WHERE id=?", (cid,))
        if c:
            c["members"] = json.loads(c["members"])
        return c

    async def conversations(self) -> list[dict]:
        rows = await self.store.all(
            """SELECT c.*, (SELECT body FROM lb_messages m WHERE m.conversation_id=c.id ORDER BY created_at DESC LIMIT 1) AS last_body
               FROM lb_conversations c ORDER BY updated_at DESC""")
        for r in rows:
            r["members"] = json.loads(r["members"])
        return rows

    async def messages(self, cid: str, limit: int = 200) -> list[dict]:
        rows = await self.store.all("SELECT * FROM lb_messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT ?", (cid, limit))
        rows.reverse()
        for r in rows:
            r["attachment"] = json.loads(r["attachment"]) if r["attachment"] else None
            r["deliveries"] = await self.store.all("SELECT peer_id,status,attempts,updated_at FROM lb_deliveries WHERE message_id=?", (r["id"],))
        return rows

    async def search(self, q: str, limit: int = 50) -> list[dict]:
        q = " ".join(f'"{w}"' for w in q.replace('"', " ").split() if w)
        if not q:
            return []
        return await self.store.all(
            """SELECT m.id, m.conversation_id, m.sender_id, m.body, m.created_at FROM lb_messages_fts f
               JOIN lb_messages m ON m.rowid = f.rowid WHERE lb_messages_fts MATCH ? ORDER BY m.created_at DESC LIMIT ?""", (q, limit))

    # ---------------------------------------------------------------- send
    async def send(self, cid: str, body: str, attachment: dict | None = None) -> dict:
        conv = await self.conversation(cid)
        if not conv:
            raise KeyError("conversation")
        body = body[:MAX_BODY]
        mid, t = str(uuid.uuid4()), now_ms()
        await self.store.run("INSERT INTO lb_messages(id,conversation_id,sender_id,body,attachment,created_at) VALUES (?,?,?,?,?,?)",
                             (mid, cid, self.lb.me, body, json.dumps(attachment) if attachment else None, t))
        await self.store.run("UPDATE lb_conversations SET updated_at=? WHERE id=?", (t, cid))
        for peer in conv["members"]:
            if peer != self.lb.me:
                await self.store.run("INSERT OR IGNORE INTO lb_deliveries(message_id,peer_id,status,updated_at) VALUES (?,?,?,?)", (mid, peer, "queued", t))
                await self._deliver(mid, peer)
        return {"id": mid, "conversation_id": cid, "created_at": t}

    async def _deliver(self, mid: str, peer: str) -> None:
        m = await self.store.one("SELECT * FROM lb_messages WHERE id=?", (mid,))
        conv = await self.conversation(m["conversation_id"])
        if not await self.store.trusted(peer):
            await self._set(mid, peer, "failed")  # not paired with that member (group member we don't know)
            return
        ok = await self.lb.send(peer, LbType.CHAT_MESSAGE, m["body"].encode(), message_id=mid,
                                conversation={"id": conv["id"], "title": conv["title"], "members": conv["members"]},
                                created_at=m["created_at"], attachment=json.loads(m["attachment"]) if m["attachment"] else None)
        await self.store.run("UPDATE lb_deliveries SET attempts=attempts+1 WHERE message_id=? AND peer_id=?", (mid, peer))
        await self._set(mid, peer, "sent" if ok else "queued")

    async def _set(self, mid: str, peer: str, status: str) -> None:
        await self.store.run("UPDATE lb_deliveries SET status=?, updated_at=? WHERE message_id=? AND peer_id=? AND status!='delivered'", (status, now_ms(), mid, peer))
        self.lb.emit("chat_delivery", message_id=mid, peer_id=peer, status=status)

    async def flush(self, peer: str) -> None:
        """Link to `peer` came up: (re)send everything not yet delivered to it, oldest first."""
        rows = await self.store.all(
            """SELECT d.message_id FROM lb_deliveries d JOIN lb_messages m ON m.id=d.message_id
               WHERE d.peer_id=? AND d.status IN ('queued','sent') ORDER BY m.created_at""", (peer,))
        for r in rows:
            await self._deliver(r["message_id"], peer)

    async def retry(self, mid: str) -> None:
        for d in await self.store.all("SELECT peer_id FROM lb_deliveries WHERE message_id=? AND status!='delivered'", (mid,)):
            await self.store.run("UPDATE lb_deliveries SET status='queued' WHERE message_id=? AND peer_id=?", (mid, d["peer_id"]))
            await self._deliver(mid, d["peer_id"])

    # ---------------------------------------------------------------- receive
    async def _on_message(self, link, h: dict, payload: bytes) -> None:
        conv = h.get("conversation") or {}
        members = [str(x) for x in conv.get("members") or []][:64]
        cid = str(conv.get("id", ""))[:64]
        if not cid or link.peer_id not in members or self.lb.me not in members:
            await link.send(LbType.ERROR, code="NOT_A_MEMBER", ref=h.get("message_id"))
            return
        mid = str(h.get("message_id"))
        await self._upsert_conv(cid, conv.get("title"), members)
        created = int(h.get("created_at") or now_ms())
        await self.store.run("INSERT OR IGNORE INTO lb_messages(id,conversation_id,sender_id,body,attachment,created_at) VALUES (?,?,?,?,?,?)",
                             (mid, cid, link.peer_id, payload.decode("utf-8", "replace")[:MAX_BODY], json.dumps(h["attachment"]) if h.get("attachment") else None, created))
        await self.store.run("UPDATE lb_conversations SET updated_at=max(updated_at, ?) WHERE id=?", (created, cid))
        await link.send(LbType.CHAT_ACK, ref=mid)
        self.lb.emit("chat_message", conversation_id=cid, message_id=mid, sender_id=link.peer_id)

    async def _on_ack(self, link, h: dict, payload: bytes) -> None:
        await self._set(str(h.get("ref")), link.peer_id, "delivered")
