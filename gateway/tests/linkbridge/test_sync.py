"""Milestone 3: folder sync (watchdog + index + version vectors + conflicts + history). Same-host integration."""
import asyncio
import time
from pathlib import Path

from app.linkbridge.sync.conflicts import keep_version

from .conftest import pair, until


async def _setup(agents, tmp_path, mode="two-way"):
    a, b = await agents(2)
    await pair(a, b)
    src = tmp_path / "shared"
    src.mkdir()
    (src / "start.txt").write_text("v1")
    f = await a.sync.add_folder(src, b.me, mode)
    assert await until(lambda: b.sync.folder(f["id"]))
    fb = await b.sync.folder(f["id"])
    return a, b, src, Path(fb["path"]), f["id"]


def _read(p: Path):
    try:
        return p.read_text()
    except OSError:
        return None


async def test_two_way_propagation_within_5s(agents, tmp_path):
    a, b, pa, pb, fid = await _setup(agents, tmp_path)
    assert await until(lambda: _read(pb / "start.txt") == "v1", 5)
    t0 = time.time()
    (pa / "docs").mkdir()
    (pa / "docs" / "new.md").write_text("from A")
    assert await until(lambda: _read(pb / "docs" / "new.md") == "from A", 5), "A → B within 5 s"
    (pb / "docs" / "new.md").write_text("edited on B")
    assert await until(lambda: _read(pa / "docs" / "new.md") == "edited on B", 5), "B → A within 5 s"
    (pa / "start.txt").unlink()
    assert await until(lambda: not (pb / "start.txt").exists(), 5), "deletes propagate"
    assert list((pb / ".nexora" / "versions").glob("start.txt.*")), "the deleted file was kept in version history"
    assert time.time() - t0 < 15


async def test_simultaneous_edits_keep_both(agents, tmp_path):
    a, b, pa, pb, fid = await _setup(agents, tmp_path)
    assert await until(lambda: _read(pb / "start.txt") == "v1", 5)
    await a.sync.set_paused(fid, True)
    await b.sync.set_paused(fid, True)
    (pa / "start.txt").write_text("A's version")
    (pb / "start.txt").write_text("B's version")
    await a.sync.set_paused(fid, False)
    await b.sync.set_paused(fid, False)

    def contents(p: Path):
        return sorted(_read(x) for x in p.glob("start*.txt"))

    want = ["A's version", "B's version"]
    assert await until(lambda: contents(pa) == want and contents(pb) == want, 10), (contents(pa), contents(pb))
    assert any("conflict from" in x.name for x in pa.glob("*.txt")) or any("conflict from" in x.name for x in pb.glob("*.txt"))
    conflicts = await a.sync.conflicts(fid) + await b.sync.conflicts(fid)
    assert conflicts, "the conflict is listed for the user"


async def test_send_only_ignores_remote_edits(agents, tmp_path):
    a, b, pa, pb, fid = await _setup(agents, tmp_path, mode="send-only")
    assert await until(lambda: _read(pb / "start.txt") == "v1", 5)
    assert (await b.sync.folder(fid))["mode"] == "receive-only"
    (pb / "start.txt").write_text("B tried to change it")
    await asyncio.sleep(2)
    assert _read(pa / "start.txt") == "v1", "send-only source is never changed by the peer"
    (pa / "start.txt").write_text("v2")
    assert await until(lambda: _read(pb / "start.txt") == "v2", 5)


def test_unit_version_history_cap(tmp_path):
    (tmp_path / "f.txt").write_text("x")
    for i in range(8):
        (tmp_path / "f.txt").write_text(f"v{i}")
        keep_version(tmp_path, "f.txt", keep=5)
        time.sleep(0.002)
    assert len(list((tmp_path / ".nexora" / "versions").glob("f.txt.*"))) == 5
