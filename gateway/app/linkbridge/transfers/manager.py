"""LinkBridge transfer manager — files, multi-file and folders between trusted computers.

FILE_OFFER → (approval / auto-accept / destination) → FILE_ACCEPT{ids, have} → FILE_START + FILE_CHUNK… → FILE_COMPLETE.
* Per-chunk SHA-256 (bad chunk → FILE_ACK ok=false → resent, max 3 times) + whole-file SHA-256 before COMPLETE.
* Resume: the receiver reports its chunk set ("have"); the sender skips those. Survives restarts (lb_transfers + lb_transfer_chunks).
* Max 3 concurrent outgoing transfers per peer; pause / resume / cancel / retry; *.part + rename; duplicate names; token bucket.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import time
import uuid
from collections import deque
from pathlib import Path

from ..protocol import LbType
from ..store import now_ms
from .folder_manifest import manifest, safe_rel_path, sha256_file, unique_path
from .ratelimit import TokenBucket

log = logging.getLogger("nexora.linkbridge.transfers")
CHUNK = 256 * 1024
MAX_CONCURRENT_PER_PEER = 3
MAX_CHUNK_RETRIES = 3
ACTIVE = ("queued", "active")


class Speed:
    def __init__(self):
        self.win: deque[tuple[float, int]] = deque()

    def add(self, n: int) -> None:
        now = time.monotonic()
        self.win.append((now, n))
        while self.win and now - self.win[0][0] > 5:
            self.win.popleft()

    def bps(self) -> float:
        if len(self.win) < 2:
            return 0.0
        span = max(0.25, self.win[-1][0] - self.win[0][0])
        return sum(n for _, n in self.win) / span


class Transfers:
    def __init__(self, lb, roots: list[Path], bandwidth_bps: int = 0):
        self.lb = lb
        self.store = lb.store
        self.roots = roots  # destination / source folders the UI may use
        self.bucket = TokenBucket(bandwidth_bps)
        self.running: dict[str, asyncio.Task] = {}  # outgoing transfer id → sender task
        self.peer_of: dict[str, str] = {}
        self.speed: dict[str, Speed] = {}
        self.chunk_retries: dict[tuple[str, int], int] = {}
        self.resend: dict[str, set[int]] = {}
        self._last_emit: dict[str, float] = {}
        self.fail_hook = None  # tests: corrupt chunks on purpose
        for t, fn in ((LbType.FILE_OFFER, self._on_offer), (LbType.FILE_ACCEPT, self._on_accept), (LbType.FILE_REJECT, self._on_reject),
                      (LbType.FILE_START, self._on_start), (LbType.FILE_CHUNK, self._on_chunk), (LbType.FILE_ACK, self._on_ack),
                      (LbType.FILE_COMPLETE, self._on_complete), (LbType.FILE_CANCEL, self._on_cancel), (LbType.FILE_PAUSE, self._on_pause),
                      (LbType.FILE_RESUME, self._on_resume)):
            lb.handlers[t.value] = fn
        lb.on_link_up.append(self._link_up)

    async def recover(self) -> None:
        """After a restart, anything that was moving is 'interrupted' and resumes when the peer is back."""
        await self.store.run("UPDATE lb_transfers SET state='interrupted' WHERE state IN ('queued','active')")

    # ---------------------------------------------------------------- helpers
    async def row(self, tid: str) -> dict | None:
        return await self.store.one("SELECT * FROM lb_transfers WHERE id=?", (tid,))

    async def _state(self, tid: str, state: str, error: str | None = None) -> None:
        await self.store.run("UPDATE lb_transfers SET state=?, error=?, updated_at=? WHERE id=?", (state, error, now_ms(), tid))
        r = await self.row(tid)
        if state in ("completed", "failed", "cancelled", "rejected"):
            await self.store.audit(f"transfer.{state}", r["peer_id"] if r else None, name=r["name"] if r else "", size=r["size"] if r else 0, direction=r["direction"] if r else "", error=error)
        self.lb.emit("transfer", id=tid, state=state, error=error)

    async def _have(self, tid: str) -> list[int]:
        return [r["idx"] for r in await self.store.all("SELECT idx FROM lb_transfer_chunks WHERE transfer_id=?", (tid,))]

    def _progress(self, tid: str, done: int, size: int) -> None:
        now = time.monotonic()
        if now - self._last_emit.get(tid, 0) < 0.25 and done < size:  # ≤ 4 updates/s
            return
        self._last_emit[tid] = now
        sp = self.speed.get(tid)
        bps = sp.bps() if sp else 0.0
        self.lb.emit("transfer_progress", id=tid, bytes_done=done, size=size, speed_bps=round(bps), eta_s=round((size - done) / bps, 1) if bps > 0 else None)

    async def view(self) -> list[dict]:
        rows = await self.store.all("SELECT * FROM lb_transfers ORDER BY created_at DESC LIMIT 500")
        for r in rows:
            sp = self.speed.get(r["id"])
            bps = sp.bps() if sp and r["state"] == "active" else 0.0
            r["speed_bps"] = round(bps)
            r["eta_s"] = round((r["size"] - r["bytes_done"]) / bps, 1) if bps > 0 else None
            r.pop("src_path", None)
        return rows

    # ---------------------------------------------------------------- sending
    async def offer(self, peer_id: str, paths: list[Path]) -> dict:
        if not await self.store.trusted(peer_id):
            raise PermissionError("not a trusted device")
        files = manifest(paths)
        if not files:
            raise FileNotFoundError("nothing to send")
        batch = uuid.uuid4().hex[:16]
        items = []
        t = now_ms()
        for f in files:
            sha = await asyncio.to_thread(sha256_file, f["src"])
            chunks = (f["size"] + CHUNK - 1) // CHUNK
            tid = uuid.uuid4().hex
            await self.store.run(
                """INSERT INTO lb_transfers(id,direction,peer_id,name,rel_path,batch_id,size,sha256,chunk_size,chunks,src_path,state,created_at,updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (tid, "out", peer_id, f["name"], f["rel_path"], batch, f["size"], sha, CHUNK, chunks, str(f["src"]), "offered", t, t))
            items.append({"id": tid, "name": f["name"], "rel_path": f["rel_path"], "size": f["size"], "sha256": sha, "chunk_size": CHUNK, "chunks": chunks})
        await self.lb.send(peer_id, LbType.FILE_OFFER, json.dumps({"batch_id": batch, "files": items}).encode(), batch_id=batch)
        await self.store.audit("transfer.offered", peer_id, files=len(items), bytes=sum(i["size"] for i in items))
        self.lb.emit("transfer", batch_id=batch, state="offered")
        return {"batch_id": batch, "transfers": [i["id"] for i in items]}

    async def _on_accept(self, link, h, payload) -> None:
        body = json.loads(payload or b"{}")
        for tid in body.get("ids", []):
            r = await self.row(tid)
            if not r or r["direction"] != "out" or r["peer_id"] != link.peer_id or r["state"] in ("completed", "cancelled", "rejected", "failed"):
                continue  # failed stays failed until the user presses retry (which re-queues it first)
            missing = set(range(r["chunks"])) - set(body.get("have", {}).get(tid, []))
            task = self.running.get(tid)
            if task and not task.done():  # already streaming: just make sure the missing chunks get (re)sent
                self.resend.setdefault(tid + ":again", set()).update(missing)
                continue
            self.resend[tid] = missing
            await self._state(tid, "queued")
        self._schedule(link.peer_id)

    def _schedule(self, peer_id: str) -> None:
        asyncio.ensure_future(self._schedule_async(peer_id))

    async def _schedule_async(self, peer_id: str) -> None:
        busy = sum(1 for tid, t in self.running.items() if not t.done() and self.peer_of.get(tid) == peer_id)
        if busy >= MAX_CONCURRENT_PER_PEER:
            return
        rows = await self.store.all("SELECT id FROM lb_transfers WHERE direction='out' AND peer_id=? AND state='queued' ORDER BY created_at", (peer_id,))
        for r in rows[: MAX_CONCURRENT_PER_PEER - busy]:
            if r["id"] not in self.running or self.running[r["id"]].done():
                self.peer_of[r["id"]] = peer_id
                self.running[r["id"]] = asyncio.ensure_future(self._send_file(r["id"]))

    async def _send_file(self, tid: str) -> None:
        r = await self.row(tid)
        peer = r["peer_id"]
        if r["state"] != "queued":
            return  # failed / cancelled / paused between scheduling and start
        try:
            await self._state(tid, "active")
            self.speed[tid] = Speed()
            await self.lb.send(peer, LbType.FILE_START, id=tid)
            todo = sorted(self.resend.get(tid, set(range(r["chunks"]))))
            with open(r["src_path"], "rb") as f:
                while todo:
                    cur = await self.row(tid)
                    if cur["state"] != "active":
                        return  # paused / cancelled
                    idx = todo.pop(0)
                    f.seek(idx * r["chunk_size"])
                    data = f.read(r["chunk_size"])
                    sha = hashlib.sha256(data).hexdigest()
                    if self.fail_hook:
                        data = self.fail_hook(tid, idx, data)
                    await self.bucket.take(len(data))
                    if not await self.lb.send(peer, LbType.FILE_CHUNK, data, id=tid, idx=idx, sha256=sha):
                        if (await self.row(tid))["state"] == "active":
                            await self._state(tid, "interrupted", "link lost")
                        return
                    self.speed[tid].add(len(data))
                    todo.extend(sorted(self.resend.get(tid + ":again", set())))
                    self.resend.pop(tid + ":again", None)
            self.resend.pop(tid, None)
            await self.lb.send(peer, LbType.FILE_COMPLETE, id=tid, sha256=r["sha256"])
        except FileNotFoundError:
            await self._state(tid, "failed", "source file no longer exists")
        except PermissionError:
            await self._state(tid, "failed", "permission denied reading the source file")
        finally:
            again = self.resend.pop(tid + ":again", None)
            if again:  # NACKs / resume requests that arrived after the loop's last check
                self.resend[tid] = again
                await self.store.run("UPDATE lb_transfers SET state='queued' WHERE id=? AND state='active'", (tid,))
            self._schedule(peer)

    async def _on_ack(self, link, h, payload) -> None:
        tid = str(h.get("id"))
        r = await self.row(tid)
        if not r or r["direction"] != "out" or r["peer_id"] != link.peer_id:
            return
        if "complete" in h:
            if r["state"] in ("completed", "cancelled"):
                return
            if h["complete"]:
                await self.store.run("UPDATE lb_transfers SET bytes_done=size WHERE id=?", (tid,))
                await self._state(tid, "completed")
            else:
                await self._state(tid, "failed", h.get("error") or "receiver rejected the file")
            return
        idx = int(h.get("idx", -1))
        if h.get("ok"):
            await self.store.run("UPDATE lb_transfers SET bytes_done=min(size, bytes_done+?) WHERE id=?", (r["chunk_size"], tid))
            self._progress(tid, min(r["size"], (r["bytes_done"] or 0) + r["chunk_size"]), r["size"])
            return
        n = self.chunk_retries[(tid, idx)] = self.chunk_retries.get((tid, idx), 0) + 1
        if n > MAX_CHUNK_RETRIES:
            await self.lb.send(link.peer_id, LbType.FILE_CANCEL, id=tid, reason="chunk failed integrity check 3 times")
            await self._state(tid, "failed", f"chunk {idx} failed its SHA-256 check {MAX_CHUNK_RETRIES} times")
            return
        task = self.running.get(tid)
        if task and not task.done():
            self.resend.setdefault(tid + ":again", set()).add(idx)
        else:  # sender loop already finished: resend just that chunk
            self.resend[tid] = {idx}
            await self.store.run("UPDATE lb_transfers SET state='queued' WHERE id=?", (tid,))
            self._schedule(link.peer_id)

    async def _on_reject(self, link, h, payload) -> None:
        for tid in json.loads(payload or b"{}").get("ids", []):
            r = await self.row(tid)
            if r and r["peer_id"] == link.peer_id and r["direction"] == "out":
                await self._state(tid, "rejected", h.get("reason"))

    # ---------------------------------------------------------------- receiving
    async def _on_offer(self, link, h, payload) -> None:
        body = json.loads(payload or b"{}")
        t = now_ms()
        ids = []
        for f in body.get("files", [])[:10_000]:
            try:
                safe_rel_path(str(f["rel_path"]))
            except ValueError:
                await link.send(LbType.FILE_REJECT, json.dumps({"ids": [f.get("id")]}).encode(), reason="unsafe path")
                continue
            await self.store.run(
                """INSERT OR IGNORE INTO lb_transfers(id,direction,peer_id,name,rel_path,batch_id,size,sha256,chunk_size,chunks,state,created_at,updated_at)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (str(f["id"]), "in", link.peer_id, str(f["name"])[:255], str(f["rel_path"]), str(body.get("batch_id")), int(f["size"]), str(f["sha256"]),
                 int(f["chunk_size"]), int(f["chunks"]), "offered", t, t))
            ids.append(str(f["id"]))
        await self.store.audit("transfer.incoming_offer", link.peer_id, files=len(ids))
        self.lb.emit("transfer_offer", batch_id=body.get("batch_id"), peer_id=link.peer_id, files=len(ids))
        peer = await self.store.trusted(link.peer_id)
        if peer and peer["auto_accept"]:
            await self.accept(ids, None)

    async def accept(self, ids: list[str], dest_dir: Path | None) -> dict:
        dest_root = dest_dir or self.lb.cfg.received_dir
        by_peer: dict[str, list[str]] = {}
        errors = {}
        for tid in ids:
            r = await self.row(tid)
            if not r or r["direction"] != "in" or r["state"] not in ("offered", "interrupted", "paused", "failed"):
                continue
            if not r["dest_path"]:
                try:
                    target = unique_path(dest_root / Path(*safe_rel_path(r["rel_path"]).parts))
                    target.parent.mkdir(parents=True, exist_ok=True)
                    part = target.with_name(target.name + ".part")
                    with open(part, "ab"):
                        pass
                except PermissionError:
                    errors[tid] = f"permission denied writing to {dest_root}"
                    await self._state(tid, "failed", errors[tid])
                    await self.lb.send(r["peer_id"], LbType.FILE_REJECT, json.dumps({"ids": [tid]}).encode(), reason="destination not writable")
                    continue
                except (OSError, ValueError) as e:
                    errors[tid] = str(e)
                    await self._state(tid, "failed", errors[tid])
                    continue
                await self.store.run("UPDATE lb_transfers SET dest_path=? WHERE id=?", (str(target), tid))
            await self._state(tid, "active")
            by_peer.setdefault(r["peer_id"], []).append(tid)
        for peer, tids in by_peer.items():
            have = {tid: await self._have(tid) for tid in tids}
            if not await self.lb.send(peer, LbType.FILE_ACCEPT, json.dumps({"ids": tids, "have": have}).encode()):
                for tid in tids:
                    await self._state(tid, "interrupted", "peer offline — resumes when it reconnects")
            for tid in tids:
                r = await self.row(tid)
                if r["chunks"] == 0:  # empty file: nothing to stream
                    pass
        return {"accepted": sum(len(v) for v in by_peer.values()), "errors": errors}

    async def reject(self, ids: list[str]) -> None:
        by_peer: dict[str, list[str]] = {}
        for tid in ids:
            r = await self.row(tid)
            if r and r["direction"] == "in" and r["state"] == "offered":
                await self._state(tid, "rejected")
                by_peer.setdefault(r["peer_id"], []).append(tid)
        for peer, tids in by_peer.items():
            await self.lb.send(peer, LbType.FILE_REJECT, json.dumps({"ids": tids}).encode(), reason="declined")

    async def _on_start(self, link, h, payload) -> None:
        tid = str(h.get("id"))
        r = await self.row(tid)
        if r and r["direction"] == "in" and r["peer_id"] == link.peer_id:
            self.speed[tid] = Speed()

    async def _on_chunk(self, link, h, data: bytes) -> None:
        tid, idx = str(h.get("id")), int(h.get("idx", -1))
        r = await self.row(tid)
        if not r or r["direction"] != "in" or r["peer_id"] != link.peer_id or r["state"] not in ("active",) or not r["dest_path"]:
            return
        if not 0 <= idx < r["chunks"] or len(data) > r["chunk_size"] or hashlib.sha256(data).hexdigest() != h.get("sha256"):
            await link.send(LbType.FILE_ACK, id=tid, idx=idx, ok=False)
            return
        part = Path(r["dest_path"] + ".part")
        try:
            await asyncio.to_thread(_write_at, part, idx * r["chunk_size"], data)
        except OSError as e:
            await self._state(tid, "failed", f"write failed: {e.strerror or e}")
            await link.send(LbType.FILE_CANCEL, id=tid, reason="receiver write failed")
            return
        await self.store.c.execute("INSERT OR IGNORE INTO lb_transfer_chunks(transfer_id,idx) VALUES (?,?)", (tid, idx))
        await self.store.c.execute("UPDATE lb_transfers SET bytes_done=min(size, bytes_done+?) WHERE id=?", (len(data), tid))
        await self.store.c.commit()
        self.speed.setdefault(tid, Speed()).add(len(data))
        self._progress(tid, min(r["size"], r["bytes_done"] + len(data)), r["size"])
        await link.send(LbType.FILE_ACK, id=tid, idx=idx, ok=True)

    async def _on_complete(self, link, h, payload) -> None:
        tid = str(h.get("id"))
        r = await self.row(tid)
        if not r or r["direction"] != "in" or r["peer_id"] != link.peer_id or not r["dest_path"] or r["state"] != "active":
            return  # duplicate COMPLETE after success, or a paused/cancelled transfer
        have = set(await self._have(tid))
        missing = sorted(set(range(r["chunks"])) - have)
        if missing:  # e.g. chunks lost during an earlier interruption: ask for exactly those
            await link.send(LbType.FILE_ACCEPT, json.dumps({"ids": [tid], "have": {tid: sorted(have)}}).encode())
            return
        part, final = Path(r["dest_path"] + ".part"), Path(r["dest_path"])
        if not part.exists():
            part.touch()
        got = await asyncio.to_thread(sha256_file, part)
        if got != r["sha256"] or got != h.get("sha256"):
            await self._state(tid, "failed", "whole-file SHA-256 mismatch")
            await link.send(LbType.FILE_ACK, id=tid, complete=False, error="whole-file SHA-256 mismatch")
            return
        if final.exists():
            final = unique_path(final)
            await self.store.run("UPDATE lb_transfers SET dest_path=? WHERE id=?", (str(final), tid))
        os.replace(part, final)
        await self.store.run("UPDATE lb_transfers SET bytes_done=size WHERE id=?", (tid,))
        await self._state(tid, "completed")
        await link.send(LbType.FILE_ACK, id=tid, complete=True)

    # ---------------------------------------------------------------- control (both sides)
    async def pause(self, tid: str) -> None:
        r = await self.row(tid)
        if r and r["state"] in ("active", "queued"):
            await self._state(tid, "paused")
            await self.lb.send(r["peer_id"], LbType.FILE_PAUSE, id=tid)

    async def resume(self, tid: str) -> None:
        r = await self.row(tid)
        if not r or r["state"] not in ("paused", "interrupted", "failed"):
            return
        await self.store.run("UPDATE lb_transfers SET error=NULL WHERE id=?", (tid,))
        if r["direction"] == "in":
            await self.accept([tid], None)
        else:
            for k in [k for k in self.chunk_retries if k[0] == tid]:
                del self.chunk_retries[k]
            await self._state(tid, "queued")
            if not await self.lb.send(r["peer_id"], LbType.FILE_RESUME, id=tid):
                await self._state(tid, "interrupted", "peer offline — resumes when it reconnects")

    async def cancel(self, tid: str) -> None:
        r = await self.row(tid)
        if not r or r["state"] in ("completed", "cancelled"):
            return
        await self._state(tid, "cancelled")
        await self.lb.send(r["peer_id"], LbType.FILE_CANCEL, id=tid, reason="cancelled by user")
        if r["direction"] == "in" and r["dest_path"]:
            Path(r["dest_path"] + ".part").unlink(missing_ok=True)

    async def _on_pause(self, link, h, payload) -> None:
        r = await self.row(str(h.get("id")))
        if r and r["peer_id"] == link.peer_id and r["state"] in ("active", "queued"):
            await self._state(r["id"], "paused", "paused by peer")

    async def _on_resume(self, link, h, payload) -> None:
        """Sender asks to resume → receiver answers with FILE_ACCEPT + its chunk set."""
        r = await self.row(str(h.get("id")))
        if r and r["peer_id"] == link.peer_id and r["direction"] == "in" and r["state"] == "paused" and r["error"] != "paused by peer":
            await link.send(LbType.FILE_PAUSE, id=r["id"])  # paused by the user here: that wins over an automatic resume
            return
        if r and r["peer_id"] == link.peer_id and r["direction"] == "in" and r["state"] in ("paused", "interrupted", "failed", "active"):
            await self.store.run("UPDATE lb_transfers SET state='paused' WHERE id=?", (r["id"],))
            await self.accept([r["id"]], None)

    async def _on_cancel(self, link, h, payload) -> None:
        r = await self.row(str(h.get("id")))
        if r and r["peer_id"] == link.peer_id and r["state"] not in ("completed", "cancelled"):
            await self._state(r["id"], "cancelled" if "integrity" not in str(h.get("reason")) else "failed", h.get("reason"))
            if r["direction"] == "in" and r["dest_path"]:
                Path(r["dest_path"] + ".part").unlink(missing_ok=True)

    async def _link_up(self, peer: str) -> None:
        """Peer is back: receivers re-request interrupted transfers (with their chunk sets)."""
        rows = await self.store.all("SELECT id FROM lb_transfers WHERE peer_id=? AND direction='in' AND state='interrupted'", (peer,))
        if rows:
            await self.accept([r["id"] for r in rows], None)
        outs = await self.store.all("SELECT id FROM lb_transfers WHERE peer_id=? AND direction='out' AND state='interrupted'", (peer,))
        for r in outs:
            await self._state(r["id"], "queued")
            await self.lb.send(peer, LbType.FILE_RESUME, id=r["id"])


def _write_at(path: Path, offset: int, data: bytes) -> None:
    with open(path, "r+b") as f:
        f.seek(offset)
        f.write(data)
