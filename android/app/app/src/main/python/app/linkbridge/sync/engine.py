"""Folder sync between two trusted devices (two-way or send-only → receive-only).

Index exchange (SYNC_INDEX) → per-file version-vector comparison → SYNC_PULL / SYNC_PUSH (chunked, SHA-256 verified,
written to .nexora/tmp then atomically moved). Conflicts (concurrent edits with different content) keep BOTH copies:
the incoming one is saved as "name (conflict from <device> <yyyy-mm-dd hh-mm>).ext" and listed for the user.
Replaced/deleted files go to .nexora/versions first. Nothing is ever silently overwritten.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import time
import uuid
from pathlib import Path

from ..protocol import LbType
from ..store import now_ms
from ..transfers.folder_manifest import safe_rel_path, sha256_file, unique_path
from .conflicts import conflict_name, keep_version, versions
from .index import dominates, entries, merge, rescan
try:
    from .watcher import FolderWatcher
except ImportError:  # Android: no watchdog → poll every few seconds instead
    class FolderWatcher:  # type: ignore[no-redef]
        def __init__(self, debounce: float = 2.0):
            self.tasks: dict[str, asyncio.Task] = {}

        def watch(self, folder_id, root, on_change):
            async def poll():
                while True:
                    await asyncio.sleep(5)
                    await on_change(folder_id)
            self.tasks[folder_id] = asyncio.ensure_future(poll())

        def unwatch(self, folder_id):
            t = self.tasks.pop(folder_id, None)
            if t:
                t.cancel()

        def stop(self):
            for t in self.tasks.values():
                t.cancel()

log = logging.getLogger("nexora.linkbridge.sync")
PUSH_CHUNK = 256 * 1024
FULL_SCAN_EVERY = 300


class SyncEngine:
    def __init__(self, lb, debounce: float = 2.0):
        self.lb = lb
        self.store = lb.store
        self.watcher = FolderWatcher(debounce)
        self.locks: dict[str, asyncio.Lock] = {}
        self.pulls: dict[tuple[str, str], dict] = {}
        self.incoming: dict[tuple[str, str], dict] = {}
        for t, fn in ((LbType.SYNC_INDEX, self._on_index), (LbType.SYNC_PULL, self._on_pull), (LbType.SYNC_PUSH, self._on_push)):
            lb.handlers[t.value] = fn
        lb.on_link_up.append(self._link_up)
        self._task: asyncio.Task | None = None

    async def start(self) -> None:
        for f in await self.folders():
            if Path(f["path"]).is_dir():
                self.watcher.watch(f["id"], Path(f["path"]), self.changed)
        self._task = asyncio.ensure_future(self._periodic())

    def stop(self) -> None:
        if self._task:
            self._task.cancel()
        self.watcher.stop()

    def lock(self, fid: str) -> asyncio.Lock:
        return self.locks.setdefault(fid, asyncio.Lock())

    async def folders(self) -> list[dict]:
        rows = await self.store.all("SELECT * FROM lb_sync_folders ORDER BY created_at")
        for r in rows:
            r["conflicts"] = (await self.store.one("SELECT count(*) n FROM lb_sync_conflicts WHERE folder_id=? AND resolved=0", (r["id"],)))["n"]
            r["files"] = (await self.store.one("SELECT count(*) n FROM lb_sync_index WHERE folder_id=? AND deleted=0", (r["id"],)))["n"]
        return rows

    async def folder(self, fid: str) -> dict | None:
        return await self.store.one("SELECT * FROM lb_sync_folders WHERE id=?", (fid,))

    async def _status(self, fid: str, status: str) -> None:
        await self.store.run("UPDATE lb_sync_folders SET status=? WHERE id=?", (status, fid))
        self.lb.emit("sync", folder_id=fid, status=status)

    # ---------------------------------------------------------------- setup
    async def add_folder(self, path: Path, peer: str, mode: str = "two-way", fid: str | None = None) -> dict:
        if mode not in ("two-way", "send-only", "receive-only"):
            raise ValueError("mode")
        if not await self.store.trusted(peer):
            raise PermissionError("not a trusted device")
        path.mkdir(parents=True, exist_ok=True)
        fid = fid or uuid.uuid4().hex[:16]
        await self.store.run("INSERT INTO lb_sync_folders(id,path,peer_id,remote_folder_id,mode,created_at) VALUES (?,?,?,?,?,?)",
                             (fid, str(path.resolve()), peer, fid, mode, now_ms()))
        await self.store.audit("sync.folder_added", peer, folder=path.name, mode=mode)
        self.watcher.watch(fid, path, self.changed)
        await self.changed(fid, force=True)
        return await self.folder(fid)

    async def remove_folder(self, fid: str) -> None:
        self.watcher.unwatch(fid)
        await self.store.run("DELETE FROM lb_sync_index WHERE folder_id=?", (fid,))
        await self.store.run("DELETE FROM lb_sync_conflicts WHERE folder_id=?", (fid,))
        await self.store.run("DELETE FROM lb_sync_folders WHERE id=?", (fid,))

    async def set_paused(self, fid: str, paused: bool) -> None:
        await self.store.run("UPDATE lb_sync_folders SET paused=? WHERE id=?", (1 if paused else 0, fid))
        await self._status(fid, "paused" if paused else "idle")
        if not paused:
            await self.changed(fid, force=True)

    # ---------------------------------------------------------------- local changes → advertise
    async def changed(self, fid: str, force: bool = False) -> None:
        f = await self.folder(fid)
        if not f or f["paused"]:
            return
        async with self.lock(fid):
            await self._status(fid, "scanning")
            try:
                diff = await rescan(self.store, f, self.lb.me)
            except OSError as e:
                await self._status(fid, f"error: {e.strerror or e}")
                return
            await self._status(fid, "idle")
        if diff or force:
            await self.send_index(f)

    async def send_index(self, f: dict, reply: bool = False) -> bool:
        if f["mode"] == "receive-only" and not reply:
            return False
        name = Path(f["path"]).name
        body = {"folder_id": f["id"], "name": name, "mode": f["mode"], "entries": await entries(self.store, f["id"]), "reply": reply}
        return await self.lb.send(f["peer_id"], LbType.SYNC_INDEX, json.dumps(body).encode())

    async def _link_up(self, peer: str) -> None:
        for f in await self.store.all("SELECT * FROM lb_sync_folders WHERE peer_id=? AND paused=0", (peer,)):
            await self.changed(f["id"], force=True)

    async def _periodic(self) -> None:
        while True:
            await asyncio.sleep(FULL_SCAN_EVERY)  # catches events the watcher missed
            for f in await self.store.all("SELECT id FROM lb_sync_folders WHERE paused=0"):
                await self.changed(f["id"])

    # ---------------------------------------------------------------- remote index → decisions
    async def _on_index(self, link, h, payload) -> None:
        body = json.loads(payload or b"{}")
        fid = str(body.get("folder_id", ""))[:32]
        if not fid.isalnum():
            return
        f = await self.folder(fid)
        if not f:  # invitation: the other side shared a folder with us
            base = self.lb.cfg.received_dir.parent / "sync"
            target = unique_path(base / "".join(c for c in str(body.get("name", "shared")) if c.isalnum() or c in " -_.")[:80])
            mode = "receive-only" if body.get("mode") == "send-only" else "two-way"
            await self.store.run("INSERT INTO lb_sync_folders(id,path,peer_id,remote_folder_id,mode,created_at) VALUES (?,?,?,?,?,?)",
                                 (fid, str(target.resolve()), link.peer_id, fid, mode, now_ms()))
            target.mkdir(parents=True, exist_ok=True)
            self.watcher.watch(fid, target, self.changed)
            await self.store.audit("sync.folder_joined", link.peer_id, folder=target.name, mode=mode)
            f = await self.folder(fid)
        if f["peer_id"] != link.peer_id or f["paused"]:
            return
        root = Path(f["path"])
        ahead = False
        async with self.lock(fid):
            await rescan(self.store, f, self.lb.me)
            local = {e["rel_path"]: e for e in await entries(self.store, fid)}
            remote = {}
            for e in body.get("entries", []):
                try:
                    safe_rel_path(e["rel_path"])
                except (ValueError, KeyError):
                    continue
                remote[e["rel_path"]] = e
            accept_changes = f["mode"] != "send-only"
            for rel, e in remote.items():
                l = local.get(rel)
                rvv = {str(k): int(v) for k, v in (e.get("vv") or {}).items()}
                if l is None:
                    if not accept_changes:
                        continue
                    if e.get("deleted"):
                        await self._index(fid, rel, 0, 0, None, True, rvv)
                    else:
                        await self._pull(link, f, rel, rel, rvv)
                    continue
                if l["vv"] == rvv or dominates(l["vv"], rvv):
                    continue
                if f["mode"] == "receive-only":
                    # receive-only replica: the source always wins; our local edit goes to version history first
                    rvv = merge(rvv, l["vv"])
                if dominates(rvv, l["vv"]):
                    if not accept_changes:
                        continue
                    if e.get("deleted"):
                        if not l["deleted"]:
                            await asyncio.to_thread(keep_version, root, rel)
                            (root / rel).unlink(missing_ok=True)
                        await self._index(fid, rel, 0, 0, None, True, rvv)
                    elif not l["deleted"] and l["sha256"] == e.get("sha256"):
                        await self._index(fid, rel, None, None, l["sha256"], False, rvv)
                    else:
                        await self._pull(link, f, rel, rel, rvv)
                    continue
                # concurrent edits
                merged = merge(l["vv"], rvv)
                same = (e.get("deleted") and l["deleted"]) or (not e.get("deleted") and not l["deleted"] and l["sha256"] == e.get("sha256"))
                if same or not accept_changes:
                    if same:
                        await self._index(fid, rel, None, None, l["sha256"], bool(l["deleted"]), merged)
                    continue
                merged[self.lb.me] = merged.get(self.lb.me, 0) + 1
                if e.get("deleted"):  # they deleted, we edited → keep ours (it wins and syncs back)
                    await self._index(fid, rel, None, None, l["sha256"], False, merged)
                elif l["deleted"]:  # we deleted, they edited → take theirs (no data loss)
                    await self._pull(link, f, rel, rel, rvv)
                else:  # both edited → keep both
                    cname = conflict_name(rel, link.peer_name or link.peer_id[:8])
                    await self._index(fid, rel, None, None, l["sha256"], False, merged)
                    await self._pull(link, f, rel, cname, None, conflict=True)
            for rel, l in local.items():
                r = remote.get(rel)
                if r is None or dominates(l["vv"], {str(k): int(v) for k, v in (r.get("vv") or {}).items()}):
                    ahead = True
        if ahead and not body.get("reply") and f["mode"] != "receive-only":
            await self.send_index(await self.folder(fid), reply=True)

    async def _index(self, fid, rel, size, mtime, sha, deleted, vv) -> None:
        cur = await self.store.one("SELECT * FROM lb_sync_index WHERE folder_id=? AND rel_path=?", (fid, rel))
        await self.store.run(
            "INSERT OR REPLACE INTO lb_sync_index(folder_id,rel_path,size,mtime,sha256,deleted,vv) VALUES (?,?,?,?,?,?,?)",
            (fid, rel, size if size is not None else (cur["size"] if cur else 0), mtime if mtime is not None else (cur["mtime"] if cur else 0),
             sha, 1 if deleted else 0, json.dumps(vv)))

    async def _pull(self, link, f, rel, as_rel, vv, conflict: bool = False) -> None:
        self.pulls[(f["id"], rel if not conflict else as_rel)] = {"as_rel": as_rel, "vv": vv, "conflict": conflict, "from": link.peer_name}
        await self._status(f["id"], "syncing")
        await link.send(LbType.SYNC_PULL, folder_id=f["id"], rel=rel, as_rel=as_rel)

    # ---------------------------------------------------------------- file content
    async def _on_pull(self, link, h, payload) -> None:
        f = await self.folder(str(h.get("folder_id")))
        if not f or f["peer_id"] != link.peer_id:
            return
        rel, as_rel = str(h.get("rel")), str(h.get("as_rel"))
        try:
            safe_rel_path(rel)
            path = Path(f["path"]) / rel
            sha = await asyncio.to_thread(sha256_file, path)
            size = path.stat().st_size
        except (ValueError, OSError):
            await link.send(LbType.SYNC_PUSH, folder_id=f["id"], rel=rel, as_rel=as_rel, missing=True, last=True)
            return
        row = await self.store.one("SELECT vv FROM lb_sync_index WHERE folder_id=? AND rel_path=?", (f["id"], rel))
        vv = json.loads(row["vv"]) if row else {}
        with open(path, "rb") as fh:
            off = 0
            while True:
                data = fh.read(PUSH_CHUNK)
                last = off + len(data) >= size
                await link.send(LbType.SYNC_PUSH, data, folder_id=f["id"], rel=rel, as_rel=as_rel, sha256=sha, vv=vv, offset=off, size=size, last=last)
                off += len(data)
                if last:
                    break

    async def _on_push(self, link, h, data: bytes) -> None:
        fid, rel, as_rel = str(h.get("folder_id")), str(h.get("rel")), str(h.get("as_rel"))
        f = await self.folder(fid)
        if not f or f["peer_id"] != link.peer_id:
            return
        try:
            safe_rel_path(rel)
            safe_rel_path(as_rel)
        except ValueError:
            return
        key = (fid, as_rel if as_rel != rel else rel)
        req = self.pulls.get(key)
        if not req:
            return
        root = Path(f["path"])
        if h.get("missing"):
            self.pulls.pop(key, None)
            return
        st = self.incoming.get(key)
        if st is None:
            tmp = root / ".nexora" / "tmp" / uuid.uuid4().hex
            tmp.parent.mkdir(parents=True, exist_ok=True)
            st = self.incoming[key] = {"tmp": tmp, "h": hashlib.sha256()}
            tmp.write_bytes(b"")
        with open(st["tmp"], "ab") as fh:
            fh.write(data)
        st["h"].update(data)
        if not h.get("last"):
            return
        self.incoming.pop(key, None)
        self.pulls.pop(key, None)
        if st["h"].hexdigest() != h.get("sha256"):
            st["tmp"].unlink(missing_ok=True)
            await self.store.audit("sync.failed", link.peer_id, path=rel, reason="sha256 mismatch")
            return
        target = root / as_rel
        async with self.lock(fid):
            if target.exists() and not req["conflict"]:
                await asyncio.to_thread(keep_version, root, as_rel)
            if req["conflict"]:
                target = unique_path(target)
            target.parent.mkdir(parents=True, exist_ok=True)
            os.replace(st["tmp"], target)
            stt = target.stat()
            rel_final = target.relative_to(root).as_posix()
            if req["conflict"]:
                await self._index(fid, rel_final, stt.st_size, stt.st_mtime, h.get("sha256"), False, {self.lb.me: 1})
                await self.store.run("INSERT INTO lb_sync_conflicts(id,folder_id,rel_path,conflict_path,from_device,created_at) VALUES (?,?,?,?,?,?)",
                                     (uuid.uuid4().hex, fid, rel, rel_final, link.peer_id, now_ms()))
                await self.store.audit("sync.conflict", link.peer_id, path=rel, kept_as=rel_final)
                self.lb.emit("sync_conflict", folder_id=fid, path=rel, conflict_path=rel_final)
            else:
                await self._index(fid, rel_final, stt.st_size, stt.st_mtime, h.get("sha256"), False, req["vv"] or {})
        if not any(k[0] == fid for k in self.pulls):
            await self._status(fid, "idle")
        if req["conflict"]:  # the conflict copy is a new local file: share it so both sides end up with both versions
            await self.send_index(await self.folder(fid))

    # ---------------------------------------------------------------- conflicts UI
    async def conflicts(self, fid: str) -> list[dict]:
        return await self.store.all("SELECT * FROM lb_sync_conflicts WHERE folder_id=? AND resolved=0 ORDER BY created_at DESC", (fid,))

    async def resolve(self, cid: str, keep: str) -> None:
        """keep = 'mine' (delete the conflict copy) | 'theirs' (replace mine with it) | 'both' (just dismiss)."""
        c = await self.store.one("SELECT * FROM lb_sync_conflicts WHERE id=?", (cid,))
        if not c:
            return
        f = await self.folder(c["folder_id"])
        root = Path(f["path"])
        if keep == "theirs":
            await asyncio.to_thread(keep_version, root, c["rel_path"])
            os.replace(root / c["conflict_path"], root / c["rel_path"])
        elif keep == "mine":
            await asyncio.to_thread(keep_version, root, c["conflict_path"])
            (root / c["conflict_path"]).unlink(missing_ok=True)
        await self.store.run("UPDATE lb_sync_conflicts SET resolved=1 WHERE id=?", (cid,))
        await self.store.audit("sync.conflict_resolved", f["peer_id"], path=c["rel_path"], keep=keep)
        await self.changed(f["id"])

    def history(self, f: dict, rel: str) -> list[dict]:
        return versions(Path(f["path"]), rel)
