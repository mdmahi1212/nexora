"""Folder index: path, size, mtime, sha256, tombstones and a version vector {device_id: counter} per file."""
from __future__ import annotations

import json
from pathlib import Path

from ..transfers.folder_manifest import sha256_file

IGNORED_SUFFIXES = (".part", ".tmp", ".swp", ".crdownload")


def ignored(rel: str) -> bool:
    parts = rel.split("/")
    name = parts[-1]
    return parts[0] == ".nexora" or name.endswith(IGNORED_SUFFIXES) or name.startswith("~$") or name.startswith(".~") or name in ("Thumbs.db", ".DS_Store")


def dominates(a: dict, b: dict) -> bool:
    """a ≥ b in every component and > in at least one."""
    keys = set(a) | set(b)
    return all(a.get(k, 0) >= b.get(k, 0) for k in keys) and any(a.get(k, 0) > b.get(k, 0) for k in keys)


def merge(a: dict, b: dict) -> dict:
    return {k: max(a.get(k, 0), b.get(k, 0)) for k in set(a) | set(b)}


def scan(root: Path) -> dict[str, tuple[int, float]]:
    out = {}
    for f in root.rglob("*"):
        if f.is_file():
            rel = f.relative_to(root).as_posix()
            if not ignored(rel):
                st = f.stat()
                out[rel] = (st.st_size, st.st_mtime)
    return out


async def rescan(store, folder: dict, me: str) -> list[str]:
    """Compare disk with the index; bump our counter for every local change. Returns changed paths."""
    import asyncio

    root = Path(folder["path"])
    disk = await asyncio.to_thread(scan, root)
    rows = {r["rel_path"]: r for r in await store.all("SELECT * FROM lb_sync_index WHERE folder_id=?", (folder["id"],))}
    changed = []
    for rel, (size, mtime) in disk.items():
        r = rows.get(rel)
        if r and not r["deleted"] and r["size"] == size and abs(r["mtime"] - mtime) < 1e-3:
            continue
        sha = await asyncio.to_thread(sha256_file, root / rel)
        if r and not r["deleted"] and r["sha256"] == sha:  # touched, same content
            await store.run("UPDATE lb_sync_index SET mtime=?, size=? WHERE folder_id=? AND rel_path=?", (mtime, size, folder["id"], rel))
            continue
        vv = json.loads(r["vv"]) if r else {}
        vv[me] = vv.get(me, 0) + 1
        await store.run(
            "INSERT OR REPLACE INTO lb_sync_index(folder_id,rel_path,size,mtime,sha256,deleted,vv) VALUES (?,?,?,?,?,0,?)",
            (folder["id"], rel, size, mtime, sha, json.dumps(vv)))
        changed.append(rel)
    for rel, r in rows.items():
        if rel not in disk and not r["deleted"]:
            vv = json.loads(r["vv"])
            vv[me] = vv.get(me, 0) + 1
            await store.run("UPDATE lb_sync_index SET deleted=1, vv=? WHERE folder_id=? AND rel_path=?", (json.dumps(vv), folder["id"], rel))
            changed.append(rel)
    return changed


async def entries(store, folder_id: str) -> list[dict]:
    rows = await store.all("SELECT rel_path,size,sha256,deleted,vv FROM lb_sync_index WHERE folder_id=?", (folder_id,))
    for r in rows:
        r["vv"] = json.loads(r["vv"])
    return rows
