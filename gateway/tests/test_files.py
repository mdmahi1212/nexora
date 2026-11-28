"""File transfer over REAL TCP: 50 MB with SHA-256 match, resume after interruption, path traversal rejected."""
import hashlib
import json
import math
import os
import uuid

import pytest
import pytest_asyncio

from app.files.transfer import CHUNK_SIZE, TransferError, TransferManager, validate_filename
from app.models import FrameType
from app.tcp.broker import TcpBroker
from app.tcp.client import TcpClient


@pytest_asyncio.fixture
async def fbroker(db, events, tmp_path):
    files = TransferManager(tmp_path / "files", 600 * 1024 * 1024)
    b = TcpBroker(db, events, host="127.0.0.1", port=0, idle_timeout=30, files=files)
    await b.start()
    yield b
    await b.stop()


async def setup_pair(db, broker):
    a, b = str(uuid.uuid4()), str(uuid.uuid4())
    await db.upsert_user(a, "A")
    await db.upsert_user(b, "B")
    conv = str(uuid.uuid4())
    await db.ensure_conversation(conv, [a, b])
    ca = await TcpClient("127.0.0.1", broker.port).connect()
    assert (await ca.authenticate(await db.create_session(a)))["ok"]
    cb = await TcpClient("127.0.0.1", broker.port).connect()
    assert (await cb.authenticate(await db.create_session(b)))["ok"]
    return a, b, conv, ca, cb


def meta_for(data: bytes, conv: str, name="big.bin"):
    sha = hashlib.sha256(data).hexdigest()
    return {
        "transfer_id": sha[:32],
        "conversation_id": conv,
        "name": name,
        "size": len(data),
        "sha256": sha,
        "total_chunks": max(1, math.ceil(len(data) / CHUNK_SIZE)),
        "chunk_size": CHUNK_SIZE,
    }


async def send_chunks(c: TcpClient, data: bytes, tid: str, indexes):
    for i in indexes:
        chunk = data[i * CHUNK_SIZE : (i + 1) * CHUNK_SIZE]
        await c.send(FrameType.FILE_CHUNK, chunk, metadata={"transfer_id": tid, "index": i, "sha256": hashlib.sha256(chunk).hexdigest()})
        h, _ = await c.recv_type(FrameType.FILE_ACK, FrameType.CHAT_ERROR, timeout=10)
        assert h.type == FrameType.FILE_ACK, h.metadata


async def test_50mb_transfer_sha256_match_and_delivery(fbroker, db):
    a, b, conv, ca, cb = await setup_pair(db, fbroker)
    data = os.urandom(50 * 1024 * 1024)
    m = meta_for(data, conv)
    await ca.send(FrameType.FILE_START, json.dumps(m).encode())
    h, _ = await ca.recv_type(FrameType.FILE_ACK)
    assert h.metadata["status"] == "ready" and h.metadata["received"] == []
    await send_chunks(ca, data, m["transfer_id"], range(m["total_chunks"]))
    mid = str(uuid.uuid4())
    await ca.send(FrameType.FILE_COMPLETE, metadata={"transfer_id": m["transfer_id"], "message_id": mid})
    h, p = await ca.recv_type(FrameType.FILE_COMPLETE, timeout=30)
    assert h.metadata["sha256_match"] is True
    msg = json.loads(p)
    assert msg["id"] == mid and msg["content_type"] == "FILE" and msg["metadata"]["sha256"] == m["sha256"]

    _, dp = await cb.recv_type(FrameType.CHAT_DELIVER)
    assert json.loads(dp)["metadata"]["transfer_id"] == m["transfer_id"]

    path, t = fbroker.files.file_path(m["transfer_id"])
    h2 = hashlib.sha256()
    with open(path, "rb") as f:
        for blk in iter(lambda: f.read(1 << 20), b""):
            h2.update(blk)
    assert h2.hexdigest() == m["sha256"] and path.stat().st_size == len(data)
    await ca.close()
    await cb.close()


async def test_interrupted_transfer_resumes(fbroker, db):
    a, b, conv, ca, cb = await setup_pair(db, fbroker)
    data = os.urandom(3 * CHUNK_SIZE + 1234)  # 4 chunks, last one short
    m = meta_for(data, conv, "resume.bin")
    await ca.send(FrameType.FILE_START, json.dumps(m).encode())
    await ca.recv_type(FrameType.FILE_ACK)
    await send_chunks(ca, data, m["transfer_id"], [0, 2])  # out of order, then the connection dies
    await ca.close()

    # new TCP connection, same sender: FILE_START reports what is already there
    ca2 = await TcpClient("127.0.0.1", fbroker.port).connect()
    assert (await ca2.authenticate(await db.create_session(a)))["ok"]
    await ca2.send(FrameType.FILE_START, json.dumps(m).encode())
    h, _ = await ca2.recv_type(FrameType.FILE_ACK)
    assert h.metadata["received"] == [0, 2]
    missing = [i for i in range(m["total_chunks"]) if i not in h.metadata["received"]]
    await send_chunks(ca2, data, m["transfer_id"], missing)
    await ca2.send(FrameType.FILE_COMPLETE, metadata={"transfer_id": m["transfer_id"], "message_id": str(uuid.uuid4())})
    h, _ = await ca2.recv_type(FrameType.FILE_COMPLETE, FrameType.CHAT_ERROR)
    assert h.type == FrameType.FILE_COMPLETE and h.metadata["sha256_match"]
    path, _ = fbroker.files.file_path(m["transfer_id"])
    assert path.read_bytes() == data
    await ca2.close()
    await cb.close()


async def test_incomplete_and_corrupt_chunks_rejected(fbroker, db):
    a, b, conv, ca, cb = await setup_pair(db, fbroker)
    data = os.urandom(2 * CHUNK_SIZE)
    m = meta_for(data, conv, "c.bin")
    await ca.send(FrameType.FILE_START, json.dumps(m).encode())
    await ca.recv_type(FrameType.FILE_ACK)
    await ca.send(FrameType.FILE_CHUNK, data[:CHUNK_SIZE], metadata={"transfer_id": m["transfer_id"], "index": 0, "sha256": "0" * 64})
    h, _ = await ca.recv_type(FrameType.CHAT_ERROR)
    assert h.metadata["error"] == "chunk_hash_mismatch"
    await ca.send(FrameType.FILE_COMPLETE, metadata={"transfer_id": m["transfer_id"], "message_id": str(uuid.uuid4())})
    h, _ = await ca.recv_type(FrameType.CHAT_ERROR)
    assert h.metadata["error"] == "incomplete"
    await ca.close()
    await cb.close()


@pytest.mark.parametrize("name", ["../../evil.txt", "..\\..\\evil.txt", "/etc/passwd", "C:\\Windows\\x.dll", "a/b.txt", ".hidden", "NUL.txt", "", " x.txt"])
def test_bad_filenames_rejected(name):
    with pytest.raises(TransferError):
        validate_filename(name)


@pytest.mark.parametrize("name", ["report.pdf", "photo 2026 (1).jpg", "notes_v2.final.md", "Résumé.docx"])
def test_good_filenames_allowed(name):
    assert validate_filename(name) == name


async def test_traversal_name_rejected_over_tcp_and_non_member(fbroker, db, tmp_path):
    a, b, conv, ca, cb = await setup_pair(db, fbroker)
    data = b"pwned"
    await ca.send(FrameType.FILE_START, json.dumps(meta_for(data, conv, "../../evil.txt")).encode())
    h, _ = await ca.recv_type(FrameType.CHAT_ERROR)
    assert h.metadata["error"] == "invalid_filename"
    assert not any(p.name == "evil.txt" for p in tmp_path.rglob("*"))

    other = str(uuid.uuid4())
    await ca.send(FrameType.FILE_START, json.dumps(meta_for(data, other, "ok.txt")).encode())
    h, _ = await ca.recv_type(FrameType.CHAT_ERROR)
    assert h.metadata["error"] == "forbidden"
    await ca.close()
    await cb.close()
