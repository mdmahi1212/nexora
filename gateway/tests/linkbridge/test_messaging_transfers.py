"""Milestone 2: P2P messaging + transfer manager over real TLS links (same-host integration)."""
import asyncio
import hashlib
import json
import os
from pathlib import Path

from app.linkbridge.config import LbConfig
from app.linkbridge.protocol import LbType
from app.linkbridge.service import LinkBridge

from .conftest import pair, until


def sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


async def test_chat_both_ways_with_delivery_and_search(agents):
    a, b = await agents(2)
    await pair(a, b)
    conv = await a.messaging.create_conversation([b.me])
    m = await a.messaging.send(conv["id"], "hello over TLS, no internet needed")
    assert await until(lambda: b.messaging.conversation(conv["id"]))
    assert await until(lambda: a.store.one("SELECT 1 FROM lb_deliveries WHERE message_id=? AND status='delivered'", (m["id"],)))
    await b.messaging.send(conv["id"], "reply from B")
    assert await until(lambda: a.store.one("SELECT 1 FROM lb_messages WHERE body='reply from B'"))
    assert [r["body"] for r in await b.messaging.search("internet")] == ["hello over TLS, no internet needed"]
    conv_b = await b.messaging.create_conversation([a.me])
    assert conv_b["id"] == conv["id"], "1:1 conversations converge on one id"


async def test_group_fan_out_per_recipient_status(agents):
    a, b, c = await agents(3)
    await pair(a, b)
    await pair(a, c)
    g = await a.messaging.create_conversation([b.me, c.me], title="Lab group")
    m = await a.messaging.send(g["id"], "group hello")
    rows = lambda: a.store.all("SELECT peer_id,status FROM lb_deliveries WHERE message_id=?", (m["id"],))
    assert await until(lambda: _all_delivered(rows))
    assert {r["peer_id"] for r in await rows()} == {b.me, c.me}
    for x in (b, c):
        assert (await x.messaging.conversation(g["id"]))["title"] == "Lab group"


async def _all_delivered(rows):
    r = await rows()
    return len(r) == 2 and all(x["status"] == "delivered" for x in r)


async def test_offline_peer_gets_queued_messages_on_reconnect(agents):
    a, b = await agents(2)
    await pair(a, b)
    conv = await a.messaging.create_conversation([b.me])
    await b.discovery.stop()
    for link in list(b.links.values()):
        await link.close("going offline")
    b.server.close()
    await asyncio.sleep(0.3)
    m = await a.messaging.send(conv["id"], "while you were away")
    st = await a.store.one("SELECT status FROM lb_deliveries WHERE message_id=?", (m["id"],))
    assert st["status"] in ("queued", "sent")
    # B comes back (same identity, new process)
    cfg = b.cfg
    await b.stop()
    b2 = LinkBridge(cfg)
    await b2.start()
    try:
        assert await until(lambda: b2.store.one("SELECT 1 FROM lb_messages WHERE id=?", (m["id"],)), 15)
        assert await until(lambda: a.store.one("SELECT 1 FROM lb_deliveries WHERE message_id=? AND status='delivered'", (m["id"],)))
    finally:
        await b2.stop()


async def _done(lb, tid, state="completed"):
    return await until(lambda: lb.store.one("SELECT 1 FROM lb_transfers WHERE id=? AND state=?", (tid, state)), 60)


async def test_files_empty_small_multi_and_folder(agents, tmp_path):
    a, b = await agents(2)
    await pair(a, b)
    await b.store.set_auto_accept(a.me, True)
    src = tmp_path / "src"
    (src / "proj" / "sub").mkdir(parents=True)
    (src / "empty.bin").write_bytes(b"")
    (src / "one_kb.txt").write_bytes(os.urandom(1024))
    (src / "proj" / "a.txt").write_text("A")
    (src / "proj" / "sub" / "b.bin").write_bytes(os.urandom(300_000))
    r = await a.transfers.offer(b.me, [src / "empty.bin", src / "one_kb.txt", src / "proj"])
    assert len(r["transfers"]) == 4
    for tid in r["transfers"]:
        assert await _done(a, tid), await a.transfers.row(tid)
    recv = b.cfg.received_dir
    assert (recv / "empty.bin").read_bytes() == b""
    assert sha(recv / "one_kb.txt") == sha(src / "one_kb.txt")
    assert sha(recv / "proj" / "sub" / "b.bin") == sha(src / "proj" / "sub" / "b.bin")
    assert not list(recv.rglob("*.part"))
    # same names again → "name (1).ext"
    r2 = await a.transfers.offer(b.me, [src / "one_kb.txt"])
    assert await _done(a, r2["transfers"][0])
    assert (recv / "one_kb (1).txt").exists()


async def test_approval_reject_and_destination(agents, tmp_path):
    a, b = await agents(2)
    await pair(a, b)
    f = tmp_path / "doc.txt"
    f.write_text("hi")
    r = await a.transfers.offer(b.me, [f])
    tid = r["transfers"][0]
    assert await until(lambda: b.transfers.row(tid))
    assert (await b.transfers.row(tid))["state"] == "offered", "needs explicit approval"
    await b.transfers.reject([tid])
    assert await _done(a, tid, "rejected")
    r = await a.transfers.offer(b.me, [f])
    tid = r["transfers"][0]
    assert await until(lambda: b.transfers.row(tid))
    dest = b.cfg.received_dir / "chosen"
    await b.transfers.accept([tid], dest)
    assert await _done(b, tid)
    assert (dest / "doc.txt").read_text() == "hi"


async def test_corrupted_chunk_is_resent_then_succeeds(agents, tmp_path):
    a, b = await agents(2)
    await pair(a, b)
    await b.store.set_auto_accept(a.me, True)
    f = tmp_path / "data.bin"
    f.write_bytes(os.urandom(1_000_000))
    hits = {"n": 0}

    def corrupt_once(tid, idx, data):
        if idx == 1 and hits["n"] == 0:
            hits["n"] += 1
            return b"X" + data[1:]
        return data

    a.transfers.fail_hook = corrupt_once
    r = await a.transfers.offer(b.me, [f])
    assert await _done(a, r["transfers"][0])
    assert hits["n"] == 1 and sha(b.cfg.received_dir / "data.bin") == sha(f)


async def test_chunk_always_corrupt_fails_with_reason(agents, tmp_path):
    a, b = await agents(2)
    await pair(a, b)
    await b.store.set_auto_accept(a.me, True)
    f = tmp_path / "bad.bin"
    f.write_bytes(os.urandom(600_000))
    a.transfers.fail_hook = lambda tid, idx, data: (b"Y" + data[1:]) if idx == 0 else data
    r = await a.transfers.offer(b.me, [f])
    assert await _done(a, r["transfers"][0], "failed")
    assert "SHA-256" in (await a.transfers.row(r["transfers"][0]))["error"]


async def test_whole_file_hash_mismatch_fails(agents, tmp_path):
    a, b = await agents(2)
    await pair(a, b)
    f = tmp_path / "w.bin"
    f.write_bytes(os.urandom(50_000))
    r = await a.transfers.offer(b.me, [f])
    tid = r["transfers"][0]
    assert await until(lambda: b.transfers.row(tid))
    await b.store.run("UPDATE lb_transfers SET sha256=? WHERE id=?", ("0" * 64, tid))  # receiver expects a different file
    await b.transfers.accept([tid], None)
    assert await _done(b, tid, "failed")
    assert (await b.transfers.row(tid))["error"] == "whole-file SHA-256 mismatch"


async def test_path_traversal_rejected_on_receive(agents):
    a, b = await agents(2)
    await pair(a, b)
    evil = {"batch_id": "x", "files": [{"id": "t1", "name": "x", "rel_path": "../../evil.txt", "size": 1, "sha256": "0" * 64, "chunk_size": 1, "chunks": 1},
                                        {"id": "t2", "name": "x", "rel_path": "C:/Windows/evil.txt", "size": 1, "sha256": "0" * 64, "chunk_size": 1, "chunks": 1}]}
    await a.send(b.me, LbType.FILE_OFFER, json.dumps(evil).encode())
    await asyncio.sleep(0.5)
    assert not await b.transfers.row("t1") and not await b.transfers.row("t2")


async def test_unwritable_destination_clear_error(agents, tmp_path):
    a, b = await agents(2)
    await pair(a, b)
    f = tmp_path / "x.txt"
    f.write_text("x")
    r = await a.transfers.offer(b.me, [f])
    tid = r["transfers"][0]
    assert await until(lambda: b.transfers.row(tid))
    blocker = tmp_path / "not_a_dir"
    blocker.write_text("i am a file")
    res = await b.transfers.accept([tid], blocker / "inside")
    assert res["errors"][tid]
    assert (await b.transfers.row(tid))["state"] == "failed"


async def test_200mb_pause_kill_restart_resume(agents, tmp_path):
    """Acceptance: 200 MB file; receiver pauses, its process is killed and restarted, transfer resumes, hashes match."""
    a, b = await agents(2)
    await pair(a, b)
    big = tmp_path / "big.bin"
    with open(big, "wb") as f:
        for _ in range(200):
            f.write(os.urandom(1024 * 1024))
    r = await a.transfers.offer(b.me, [big])
    tid = r["transfers"][0]
    assert await until(lambda: b.transfers.row(tid))
    await b.transfers.accept([tid], None)
    assert await until(lambda: _over(b, tid, 0.3), 60)
    await b.transfers.pause(tid)
    have_before = len(await b.transfers._have(tid))
    cfg = b.cfg
    for link in list(b.links.values()):  # "kill": drop every socket without a goodbye
        link.writer.transport.abort()
    await b.stop()
    b2 = LinkBridge(cfg)
    await b2.start()
    try:
        assert await until(lambda: a.me in b2.links, 15)
        assert (await b2.transfers.row(tid))["state"] == "paused", "user pause survives the restart"
        sent_before = a.links[b2.me].bytes_out
        await b2.transfers.resume(tid)
        assert await _done(b2, tid)
        assert await _done(a, tid)
        resent = a.links[b2.me].bytes_out - sent_before
        assert resent < 200 * 1024 * 1024 - have_before * 256 * 1024 + 4 * 1024 * 1024, "resume skips chunks the receiver already had"
        assert sha(cfg.received_dir / "big.bin") == sha(big)
    finally:
        await b2.stop()


async def _over(lb, tid, frac):
    r = await lb.transfers.row(tid)
    return r and r["bytes_done"] >= frac * r["size"]
