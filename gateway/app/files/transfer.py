"""Chunked file transfer storage for the TCP broker.

FILE_START (name, size, sha256, total_chunks, chunk_size) → FILE_CHUNK (index, per-chunk sha256)
→ FILE_ACK per chunk → FILE_COMPLETE once the full-file SHA-256 matches.

Chunks are written at their offset into data/files/<transfer_id>/data.part, so they can arrive
in any order and a transfer can resume: FILE_START on an existing transfer returns the indexes
already received. Nothing is ever held fully in RAM (hashing streams from disk).
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import shutil
from dataclasses import asdict, dataclass, field
from pathlib import Path

from ..models import now_ms

CHUNK_SIZE = 256 * 1024
_ID = re.compile(r"^[a-f0-9-]{16,64}$")
_HEX64 = re.compile(r"^[a-f0-9]{64}$")
_SAFE_NAME = re.compile(r"^[\w\-. ()\[\]+,@&'!~]{1,200}$", re.UNICODE)


class TransferError(Exception):
    def __init__(self, code: str, detail: str = "") -> None:
        super().__init__(code)
        self.code, self.detail = code, detail


def validate_filename(name: str) -> str:
    """Reject anything that is not a plain file name. `../../evil.txt` → rejected, not 'cleaned'."""
    if not isinstance(name, str) or not name or name != name.strip():
        raise TransferError("invalid_filename", "empty or padded name")
    if "/" in name or "\\" in name or ".." in name or "\x00" in name or name.startswith("."):
        raise TransferError("invalid_filename", "path separators, '..' and hidden names are not allowed")
    if Path(name).name != name or not _SAFE_NAME.match(name):
        raise TransferError("invalid_filename", "unsupported characters in file name")
    if name.split(".")[0].upper() in {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(10)), *(f"LPT{i}" for i in range(10))}:
        raise TransferError("invalid_filename", "reserved device name")
    return name


@dataclass
class Transfer:
    transfer_id: str
    sender_id: str
    conversation_id: str
    name: str
    size: int
    sha256: str
    total_chunks: int
    chunk_size: int
    mime: str = "application/octet-stream"
    created_at: int = field(default_factory=now_ms)
    completed_at: int | None = None
    received: set[int] = field(default_factory=set)

    def public(self) -> dict:
        d = asdict(self)
        d["received"] = sorted(self.received)
        return d


class TransferManager:
    def __init__(self, root: Path, max_bytes: int) -> None:
        self.root = root
        self.max_bytes = max_bytes
        self.root.mkdir(parents=True, exist_ok=True)
        self.active: dict[str, Transfer] = {}
        self.completed = 0

    def _dir(self, tid: str) -> Path:
        if not _ID.match(tid):
            raise TransferError("invalid_transfer_id")
        d = (self.root / tid).resolve()
        if self.root.resolve() not in d.parents:
            raise TransferError("invalid_transfer_id")
        return d

    def _save_meta(self, t: Transfer) -> None:
        meta = t.public()
        meta.pop("received")
        (self._dir(t.transfer_id) / "meta.json").write_text(json.dumps(meta))

    def load(self, tid: str) -> Transfer | None:
        if tid in self.active:
            return self.active[tid]
        d = self._dir(tid)
        if not (d / "meta.json").exists():
            return None
        meta = json.loads((d / "meta.json").read_text())
        t = Transfer(**meta)
        log = d / "received.log"
        if log.exists():
            t.received = {int(x) for x in log.read_text().split()}
        if t.completed_at is None:
            self.active[tid] = t
        return t

    def start(self, sender_id: str, meta: dict) -> Transfer:
        tid = str(meta.get("transfer_id", ""))
        name = validate_filename(str(meta.get("name", "")))
        size = int(meta.get("size", -1))
        sha = str(meta.get("sha256", "")).lower()
        chunk_size = int(meta.get("chunk_size", CHUNK_SIZE))
        total = int(meta.get("total_chunks", -1))
        if not _ID.match(tid):
            raise TransferError("invalid_transfer_id")
        if not _HEX64.match(sha):
            raise TransferError("invalid_sha256")
        if size < 0 or size > self.max_bytes:
            raise TransferError("file_too_large", f"max {self.max_bytes // 1048576} MB")
        if chunk_size != CHUNK_SIZE:
            raise TransferError("invalid_chunk_size", f"chunk_size must be {CHUNK_SIZE}")
        if total != max(1, math.ceil(size / chunk_size)):
            raise TransferError("invalid_total_chunks")

        existing = self.load(tid)
        if existing:
            if existing.sender_id != sender_id or existing.sha256 != sha or existing.size != size:
                raise TransferError("transfer_conflict")
            return existing  # resume: caller reports existing.received
        d = self._dir(tid)
        d.mkdir(parents=True, exist_ok=True)
        with open(d / "data.part", "wb") as f:
            f.truncate(size)  # preallocate so chunks can land at any offset
        t = Transfer(tid, sender_id, str(meta["conversation_id"]), name, size, sha, total, chunk_size, str(meta.get("mime") or "application/octet-stream")[:100])
        self._save_meta(t)
        self.active[tid] = t
        return t

    def chunk(self, sender_id: str, tid: str, index: int, data: bytes, chunk_sha: str) -> Transfer:
        t = self.active.get(tid) or self.load(tid)
        if not t or t.completed_at:
            raise TransferError("unknown_transfer")
        if t.sender_id != sender_id:
            raise TransferError("forbidden")
        if not 0 <= index < t.total_chunks:
            raise TransferError("invalid_index")
        expected = t.chunk_size if index < t.total_chunks - 1 else t.size - t.chunk_size * (t.total_chunks - 1)
        if len(data) != expected:
            raise TransferError("invalid_chunk_length", f"expected {expected}, got {len(data)}")
        if hashlib.sha256(data).hexdigest() != chunk_sha.lower():
            raise TransferError("chunk_hash_mismatch")
        d = self._dir(tid)
        with open(d / "data.part", "r+b") as f:
            f.seek(index * t.chunk_size)
            f.write(data)
        if index not in t.received:
            t.received.add(index)
            with open(d / "received.log", "a") as f:
                f.write(f"{index}\n")
        return t

    def complete(self, sender_id: str, tid: str) -> Transfer:
        t = self.active.get(tid) or self.load(tid)
        if not t:
            raise TransferError("unknown_transfer")
        if t.sender_id != sender_id:
            raise TransferError("forbidden")
        if t.completed_at:
            return t
        missing = t.total_chunks - len(t.received)
        if missing:
            raise TransferError("incomplete", f"{missing} chunk(s) missing")
        d = self._dir(tid)
        h = hashlib.sha256()
        with open(d / "data.part", "rb") as f:
            for block in iter(lambda: f.read(1024 * 1024), b""):
                h.update(block)
        if h.hexdigest() != t.sha256:
            raise TransferError("file_hash_mismatch", "full-file SHA-256 does not match")
        (d / "data.part").replace(d / "data")
        t.completed_at = now_ms()
        self._save_meta(t)
        self.active.pop(tid, None)
        self.completed += 1
        return t

    def cancel(self, sender_id: str, tid: str) -> None:
        t = self.active.get(tid) or self.load(tid)
        if t and t.sender_id != sender_id:
            raise TransferError("forbidden")
        self.active.pop(tid, None)
        shutil.rmtree(self._dir(tid), ignore_errors=True)

    def file_path(self, tid: str) -> tuple[Path, Transfer] | None:
        t = self.load(tid)
        if not t or not t.completed_at:
            return None
        p = self._dir(tid) / "data"
        return (p, t) if p.exists() else None
