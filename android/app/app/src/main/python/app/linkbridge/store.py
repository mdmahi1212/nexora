"""LinkBridge storage: its own SQLite file with lb_* tables."""
from __future__ import annotations

import json
import time
from pathlib import Path

import aiosqlite

MIGRATIONS = Path(__file__).parent / "migrations"


def now_ms() -> int:
    return int(time.time() * 1000)


class LbStore:
    def __init__(self, path: Path):
        self.path = path
        self.c: aiosqlite.Connection | None = None

    async def open(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.c = await aiosqlite.connect(self.path)
        self.c.row_factory = aiosqlite.Row
        await self.c.execute("PRAGMA journal_mode=WAL")
        files = sorted(MIGRATIONS.glob("*.sql"))
        if not files:
            raise RuntimeError(f"LinkBridge migrations missing in {MIGRATIONS}")
        for f in files:
            await self.c.executescript(f.read_text(encoding="utf-8"))
        await self.c.commit()

    async def close(self) -> None:
        if self.c:
            await self.c.close()
            self.c = None

    async def all(self, sql: str, args: tuple = ()) -> list[dict]:
        cur = await self.c.execute(sql, args)
        return [dict(r) for r in await cur.fetchall()]

    async def one(self, sql: str, args: tuple = ()) -> dict | None:
        cur = await self.c.execute(sql, args)
        r = await cur.fetchone()
        return dict(r) if r else None

    async def run(self, sql: str, args: tuple = ()) -> int:
        cur = await self.c.execute(sql, args)
        await self.c.commit()
        return cur.lastrowid

    # ---- trust list
    async def peer(self, device_id: str) -> dict | None:
        return await self.one("SELECT * FROM lb_trusted_peers WHERE device_id = ?", (device_id,))

    async def trusted(self, device_id: str) -> dict | None:
        p = await self.peer(device_id)
        return p if p and p["status"] == "trusted" else None

    async def peers(self) -> list[dict]:
        return await self.all("SELECT * FROM lb_trusted_peers ORDER BY name")

    async def trust(self, device_id: str, name: str, pub_b64: str, cert_sha256: str, fp: str, host: str | None = None, port: int | None = None) -> None:
        await self.run(
            """INSERT INTO lb_trusted_peers(device_id,name,pub_b64,cert_sha256,fingerprint,status,last_host,last_port,added_at)
               VALUES (?,?,?,?,?,'trusted',?,?,?)
               ON CONFLICT(device_id) DO UPDATE SET name=excluded.name, pub_b64=excluded.pub_b64, cert_sha256=excluded.cert_sha256,
                 fingerprint=excluded.fingerprint, status='trusted', last_host=coalesce(excluded.last_host,last_host), last_port=coalesce(excluded.last_port,last_port)""",
            (device_id, name[:64], pub_b64, cert_sha256, fp, host, port, now_ms()),
        )

    async def set_status(self, device_id: str, status: str, name: str = "unknown device") -> None:
        if await self.peer(device_id):
            await self.run("UPDATE lb_trusted_peers SET status=? WHERE device_id=?", (status, device_id))
        else:  # blocking a never-paired device: keep a row so its discovery packets are ignored
            await self.run("INSERT INTO lb_trusted_peers(device_id,name,pub_b64,cert_sha256,fingerprint,status,added_at) VALUES (?,?,?,?,?,?,?)", (device_id, name, "", "", "", status, now_ms()))

    async def forget(self, device_id: str) -> None:
        await self.run("DELETE FROM lb_trusted_peers WHERE device_id=?", (device_id,))

    async def seen(self, device_id: str, host: str, port: int) -> None:
        await self.run("UPDATE lb_trusted_peers SET last_host=?, last_port=?, last_seen=? WHERE device_id=?", (host, port, now_ms(), device_id))

    async def set_auto_accept(self, device_id: str, on: bool) -> None:
        await self.run("UPDATE lb_trusted_peers SET auto_accept=? WHERE device_id=?", (1 if on else 0, device_id))

    # ---- audit (never content or secrets)
    async def audit(self, kind: str, peer_id: str | None = None, **detail) -> None:
        await self.run("INSERT INTO lb_audit_events(ts,kind,peer_id,detail_json) VALUES (?,?,?,?)", (now_ms(), kind, peer_id, json.dumps(detail)))

    async def audit_list(self, kind: str | None = None, peer_id: str | None = None, limit: int = 200) -> list[dict]:
        sql, args = "SELECT * FROM lb_audit_events WHERE 1=1", []
        if kind:
            sql += " AND kind LIKE ?"
            args.append(kind + "%")
        if peer_id:
            sql += " AND peer_id = ?"
            args.append(peer_id)
        rows = await self.all(sql + " ORDER BY id DESC LIMIT ?", (*args, limit))
        for r in rows:
            r["detail"] = json.loads(r.pop("detail_json") or "{}")
        return rows
