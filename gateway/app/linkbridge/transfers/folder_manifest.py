"""Files / folders → a manifest of relative paths; receive-side path safety; duplicate names."""
from __future__ import annotations

import hashlib
from pathlib import Path, PurePosixPath


def sha256_file(path: Path, bufsize: int = 1 << 20) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while b := f.read(bufsize):
            h.update(b)
    return h.hexdigest()


def manifest(paths: list[Path]) -> list[dict]:
    """[{src, rel_path, name, size}] — a folder contributes every file below it with paths relative to its parent."""
    out: list[dict] = []
    for p in paths:
        if p.is_dir():
            for f in sorted(x for x in p.rglob("*") if x.is_file()):
                if ".nexora" in f.relative_to(p).parts or f.name.endswith(".part"):
                    continue
                rel = PurePosixPath(p.name, *f.relative_to(p).parts)
                out.append({"src": f, "rel_path": str(rel), "name": f.name, "size": f.stat().st_size})
        elif p.is_file():
            out.append({"src": p, "rel_path": p.name, "name": p.name, "size": p.stat().st_size})
    return out


def safe_rel_path(rel: str) -> PurePosixPath:
    """Reject absolute paths, drive letters, '..' and empty parts (path traversal)."""
    rel = rel.replace("\\", "/")
    p = PurePosixPath(rel)
    if not rel or p.is_absolute() or ":" in rel or any(part in ("", ".", "..") for part in rel.split("/")):
        raise ValueError(f"unsafe path {rel!r}")
    return p


def unique_path(target: Path) -> Path:
    """name.ext → name (1).ext → name (2).ext … if taken (also checks the .part file)."""
    if not target.exists() and not target.with_name(target.name + ".part").exists():
        return target
    stem, suf = target.stem, target.suffix
    i = 1
    while True:
        c = target.with_name(f"{stem} ({i}){suf}")
        if not c.exists() and not c.with_name(c.name + ".part").exists():
            return c
        i += 1
