"""Conflict copies + version history (.nexora/versions, last N per file, size-capped)."""
from __future__ import annotations

import shutil
import time
from pathlib import Path, PurePosixPath


def conflict_name(rel: str, device_name: str, when: float | None = None) -> str:
    p = PurePosixPath(rel)
    stamp = time.strftime("%Y-%m-%d %H-%M", time.localtime(when or time.time()))
    safe_dev = "".join(c for c in device_name if c.isalnum() or c in " -_")[:40] or "device"
    return str(p.with_name(f"{p.stem} (conflict from {safe_dev} {stamp}){p.suffix}"))


def keep_version(root: Path, rel: str, keep: int = 5, cap_bytes: int = 500 * 1024 * 1024) -> Path | None:
    """Copy the current file into .nexora/versions before it is replaced or deleted."""
    src = root / rel
    if not src.is_file():
        return None
    vdir = root / ".nexora" / "versions" / PurePosixPath(rel).parent
    vdir.mkdir(parents=True, exist_ok=True)
    name = PurePosixPath(rel).name
    dst = vdir / f"{name}.{time.strftime('%Y%m%d-%H%M%S')}-{int(time.time() * 1000) % 1000:03d}"
    shutil.copy2(src, dst)
    olds = sorted(vdir.glob(f"{name}.*"))
    for old in olds[:-keep]:
        old.unlink(missing_ok=True)
    allv = sorted((root / ".nexora" / "versions").rglob("*"), key=lambda f: f.stat().st_mtime if f.is_file() else 0)
    total = sum(f.stat().st_size for f in allv if f.is_file())
    for f in allv:
        if total <= cap_bytes:
            break
        if f.is_file():
            total -= f.stat().st_size
            f.unlink()
    return dst


def versions(root: Path, rel: str) -> list[dict]:
    vdir = root / ".nexora" / "versions" / PurePosixPath(rel).parent
    name = PurePosixPath(rel).name
    return [{"file": str(f), "size": f.stat().st_size, "saved": f.stat().st_mtime} for f in sorted(vdir.glob(f"{name}.*"), reverse=True)] if vdir.is_dir() else []
