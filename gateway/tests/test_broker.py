"""Broker tests: real TCP clients against a real broker socket + real SQLite."""
import asyncio
import json
import struct
import uuid

from app.models import FrameType
from app.tcp.client import TcpClient


async def make_user(db, name):
    uid = str(uuid.uuid4())
    await db.upsert_user(uid, name)
    return uid, await db.create_session(uid, "test")


async def connect(broker, token):
    c = await TcpClient("127.0.0.1", broker.port).connect()
    auth = await c.authenticate(token)
    assert auth["ok"] is True
    return c


def chat(conv_id, content="hello", mid=None):
    return json.dumps(
        {"id": mid or str(uuid.uuid4()), "conversation_id": conv_id, "content": content, "content_type": "TEXT", "client_timestamp": 1}
    ).encode()


async def test_ping_pong(broker):
    c = await TcpClient("127.0.0.1", broker.port).connect()
    ms = await c.ping()
    assert ms >= 0
    await c.close()


async def test_unauthenticated_chat_rejected(broker):
    c = await TcpClient("127.0.0.1", broker.port).connect()
    await c.send(FrameType.CHAT_SEND, chat("x"))
    h, _ = await c.recv_type(FrameType.CHAT_ERROR)
    assert h.metadata["error"] == "unauthenticated"
    await c.close()


async def test_bad_token_rejected(broker):
    c = await TcpClient("127.0.0.1", broker.port).connect()
    res = await c.authenticate("not-a-real-token")
    assert res["ok"] is False
    await c.close()


async def test_two_clients_send_deliver_ack(broker, db):
    alice, ta = await make_user(db, "Alice")
    bob, tb = await make_user(db, "Bob")
    conv = str(uuid.uuid4())
    await db.ensure_conversation(conv, [alice, bob])
    ca = await connect(broker, ta)
    cb = await connect(broker, tb)

    mid = str(uuid.uuid4())
    await ca.send(FrameType.CHAT_SEND, chat(conv, "hi bob", mid), conversation_id=conv)

    ack_h, ack_p = await ca.recv_type(FrameType.CHAT_ACK)
    assert ack_h.metadata == {"message_id": mid, "status": "PERSISTED", "duplicate": False}

    d_h, d_p = await cb.recv_type(FrameType.CHAT_DELIVER)
    msg = json.loads(d_p)
    assert msg["id"] == mid and msg["content"] == "hi bob"
    assert msg["sender_id"] == alice  # bound server-side
    assert msg["transport"] == "LOCAL"
    assert d_h.sender_id == alice

    # recipient acknowledges delivery → sender is told
    await cb.send(FrameType.CHAT_ACK, metadata={"message_id": mid, "status": "DELIVERED"})
    h, _ = await ca.recv_type(FrameType.CHAT_ACK)
    assert h.metadata["status"] == "DELIVERED" and h.metadata["message_id"] == mid

    row = await db.get_message(mid)
    assert row["delivery_status"] == "DELIVERED"
    await ca.close()
    await cb.close()


async def test_sender_spoofing_ignored_and_duplicate_idempotent(broker, db):
    alice, ta = await make_user(db, "Alice")
    bob, tb = await make_user(db, "Bob")
    conv = str(uuid.uuid4())
    await db.ensure_conversation(conv, [alice, bob])
    ca = await connect(broker, ta)

    mid = str(uuid.uuid4())
    body = json.loads(chat(conv, "spoof", mid))
    body["sender_id"] = bob  # attempt to impersonate
    await ca.send(FrameType.CHAT_SEND, json.dumps(body).encode(), sender_id=bob)
    await ca.recv_type(FrameType.CHAT_ACK)
    assert (await db.get_message(mid))["sender_id"] == alice

    await ca.send(FrameType.CHAT_SEND, json.dumps(body).encode())
    h, _ = await ca.recv_type(FrameType.CHAT_ACK)
    assert h.metadata["duplicate"] is True
    assert (await db.stats())["messages"] == 1
    await ca.close()


async def test_non_member_forbidden(broker, db):
    alice, ta = await make_user(db, "Alice")
    bob, _ = await make_user(db, "Bob")
    eve, te = await make_user(db, "Eve")
    conv = str(uuid.uuid4())
    await db.ensure_conversation(conv, [alice, bob])
    ce = await connect(broker, te)
    await ce.send(FrameType.CHAT_SEND, chat(conv))
    h, _ = await ce.recv_type(FrameType.CHAT_ERROR)
    assert h.metadata["error"] == "forbidden"
    assert (await db.stats())["messages"] == 0
    await ce.close()


async def test_disconnect_cleanup_and_presence(broker, db):
    alice, ta = await make_user(db, "Alice")
    bob, tb = await make_user(db, "Bob")
    ca = await connect(broker, ta)
    cb = await connect(broker, tb)
    h, _ = await ca.recv_type(FrameType.DEVICE_JOIN)
    assert h.sender_id == bob
    assert broker.online_user_ids() == {alice, bob}

    await cb.close()
    h, _ = await ca.recv_type(FrameType.DEVICE_LEAVE)
    assert h.sender_id == bob
    for _ in range(50):
        if bob not in broker.online_user_ids():
            break
        await asyncio.sleep(0.02)
    assert broker.online_user_ids() == {alice}
    await ca.close()


async def test_broker_survives_garbage_and_oversize(broker):
    # bad JSON header: connection stays open and gets CHAT_ERROR
    c = await TcpClient("127.0.0.1", broker.port).connect()
    hb = b"{garbage"
    c.writer.write(struct.pack(">IH", 2 + len(hb), len(hb)) + hb)
    await c.writer.drain()
    h, _ = await c.recv_type(FrameType.CHAT_ERROR)
    assert h.metadata["error"] == "bad_frame"
    assert await c.ping() >= 0  # still usable

    # oversized: broker sends CHAT_ERROR then closes
    c.writer.write(struct.pack(">I", 100 * 1024 * 1024))
    await c.writer.drain()
    h, _ = await c.recv_type(FrameType.CHAT_ERROR)
    assert h.metadata["error"] == "frame_too_large"
    data = await asyncio.wait_for(c.reader.read(), 2)
    assert data == b""  # closed by broker
    await c.close()

    # broker still accepts new connections
    c2 = await TcpClient("127.0.0.1", broker.port).connect()
    assert await c2.ping() >= 0
    await c2.close()
