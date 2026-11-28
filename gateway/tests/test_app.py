"""Full gateway app: browser WebSocket → adapter → REAL TCP broker → SQLite → other browser WebSocket."""
import os
import sqlite3
import uuid

import pytest

os.environ.setdefault("NEXORA_TCP_PORT", "0")
os.environ.setdefault("NEXORA_UDP_PORT", "0")
os.environ.setdefault("NEXORA_UDP_BROADCAST_ADDR", "127.0.0.1")
os.environ.setdefault("NEXORA_REQUIRE_PAIRING", "false")
os.environ.setdefault("NEXORA_LIVE_UDP_PORT", "0")
os.environ.setdefault("NEXORA_LINKBRIDGE_PEER_PORT", "0")
os.environ.setdefault("NEXORA_LINKBRIDGE_UDP_PORT", "0")


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("NEXORA_DATABASE_PATH", str(tmp_path / "gw.db"))
    from app import config

    config.get_settings.cache_clear()
    import importlib

    import app.main as main

    importlib.reload(main)
    from fastapi.testclient import TestClient

    with TestClient(main.app) as c:
        c.db_path = str(tmp_path / "gw.db")
        yield c


def session(client, name):
    r = client.post("/api/local/session", json={"display_name": name})
    assert r.status_code == 200
    return r.json()


def test_health_and_ports(client):
    r = client.get("/api/health").json()
    assert r["ok"] and r["tcp_listening"] and r["udp_running"]
    assert r["ports"]["tcp"] > 0 and r["ports"]["udp"] > 0


def test_local_rest_requires_session(client):
    assert client.get("/api/local/conversations").status_code == 401
    assert client.get("/api/local/conversations", headers={"Authorization": "Bearer nope"}).status_code == 401


def test_chat_through_tcp_between_two_browsers(client):
    a, b = session(client, "Alice"), session(client, "Bob")
    ha = {"Authorization": f"Bearer {a['token']}"}
    conv = client.post("/api/local/conversations", headers=ha, json={"member_ids": [b["user"]["id"]]}).json()["conversation"]
    assert sorted(conv["members"]) == sorted([a["user"]["id"], b["user"]["id"]])

    with client.websocket_connect(f"/ws/local?token={a['token']}") as wa, client.websocket_connect(
        f"/ws/local?token={b['token']}"
    ) as wb:
        ready_a = wa.receive_json()
        ready_b = wb.receive_json()
        assert ready_a["type"] == "ready" and ready_a["tcp"]["local"].startswith("127.0.0.1:")
        assert ready_b["type"] == "ready"
        assert wa.receive_json() == {"type": "presence", "user_id": b["user"]["id"], "online": True}

        mid = str(uuid.uuid4())
        wa.send_json({"type": "send", "message": {"id": mid, "conversation_id": conv["id"], "content": "over tcp", "content_type": "TEXT", "client_timestamp": 1}})
        ack = wa.receive_json()
        assert ack["type"] == "ack" and ack["id"] == mid and ack["status"] == "PERSISTED" and ack["duplicate"] is False

        got = wb.receive_json()
        assert got["type"] == "message" and got["message"]["id"] == mid
        assert got["message"]["sender_id"] == a["user"]["id"] and got["message"]["transport"] == "LOCAL"

        wb.send_json({"type": "read", "message_id": mid})
        ack2 = wa.receive_json()
        assert ack2 == {"type": "ack", "id": mid, "status": "READ", "by": b["user"]["id"]}

        wa.send_json({"type": "ping", "t": 1})
        pong = wa.receive_json()
        assert pong["type"] == "pong" and pong["tcp_rtt_ms"] is not None

    # row really is in SQLite
    with sqlite3.connect(client.db_path) as con:
        row = con.execute("SELECT content, transport, delivery_status FROM messages WHERE id = ?", (mid,)).fetchone()
    assert row == ("over tcp", "LOCAL", "READ")

    hist = client.get(f"/api/local/conversations/{conv['id']}/messages", headers=ha).json()["messages"]
    assert [m["id"] for m in hist] == [mid]

    events = client.get("/diagnostics/events?source=tcp").json()["events"]
    assert any(e["kind"] == "chat" for e in events)


def test_diagnostics_tcp_and_udp(client):
    r = client.post("/diagnostics/test/tcp").json()
    assert r["ok"] and len(r["ping_rtt_ms"]) == 3
    r = client.post("/diagnostics/test/udp?wait=0.3").json()
    assert r["ok"] and r["sent"] == "DISCOVER"
    s = client.get("/diagnostics/status").json()
    assert s["tcp"]["listening"] and s["udp"]["running"]
    r = client.post("/diagnostics/test/file").json()
    assert r["ok"] and r["sha256_match"] is True and r["size"] == 1048576 and r["chunks"] == 4


def test_pairing_single_use_and_device_revoke(client):
    import app.main as main

    main.settings.require_pairing = True  # TestClient is not loopback → behaves like a phone on the LAN
    try:
        r = client.post("/api/local/session", json={"display_name": "Phone"})
        assert r.status_code == 403 and r.json()["detail"] == "pairing_required"
        assert client.post("/api/local/pairing").status_code == 401  # not signed in, not this computer

        # an existing (open-mode) user mints a pairing for a new device
        main.settings.require_pairing = False
        host = session(client, "Host")
        main.settings.require_pairing = True
        p = client.post("/api/local/pairing", headers={"Authorization": f"Bearer {host['token']}"}).json()
        assert "#pair=" in p["url"] and len(p["code"]) == 8 and p["qr_svg"].startswith("<?xml") or "<svg" in p["qr_svg"]

        bad = client.post("/api/local/session", json={"display_name": "Phone", "pairing_secret": "WRONG123"})
        assert bad.status_code == 403
        ok = client.post("/api/local/session", json={"display_name": "Phone", "pairing_secret": p["code"].lower()})
        assert ok.status_code == 200
        again = client.post("/api/local/session", json={"display_name": "Phone2", "pairing_secret": p["code"]})
        assert again.status_code == 403  # single use

        phone = ok.json()
        hp = {"Authorization": f"Bearer {phone['token']}"}
        devs = client.get("/api/local/devices", headers=hp).json()["devices"]
        assert len(devs) == 1 and devs[0]["paired_via"] == "pairing" and devs[0]["current"]

        with client.websocket_connect(f"/ws/local?token={phone['token']}") as ws:
            assert ws.receive_json()["type"] == "ready"
            r = client.delete(f"/api/local/devices/{devs[0]['id']}", headers=hp).json()
            assert r["sessions_revoked"] == 1 and r["connections_closed"] == 1
        assert client.get("/api/local/me", headers=hp).status_code == 401  # session dead
        assert client.delete(f"/api/local/devices/{devs[0]['id']}", headers={"Authorization": f"Bearer {host['token']}"}).status_code == 404
    finally:
        main.settings.require_pairing = False


def test_sync_skips_local_only_profile(client):
    a = session(client, "LocalOnly")
    r = client.post("/api/local/sync", headers={"Authorization": f"Bearer {a['token']}"}, json={"cloud_access_token": "x" * 20}).json()
    assert r["skipped"] == "local-only profile"


def test_tokens_redacted_from_logs():
    import logging

    from app.main import RedactSecrets

    rec = logging.LogRecord("uvicorn.error", logging.INFO, __file__, 1, '%s - "WebSocket %s" [accepted]', ("1.2.3.4:5", "/ws/local?token=SECRET123&x=1"), None)
    RedactSecrets().filter(rec)
    assert "SECRET123" not in rec.getMessage() and "token=REDACTED" in rec.getMessage()
