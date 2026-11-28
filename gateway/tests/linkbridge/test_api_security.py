"""LinkBridge API hardening + isolation (real gateway app, real sockets)."""
import importlib
import os
import socket

import pytest

for k, v in {"NEXORA_TCP_PORT": "0", "NEXORA_UDP_PORT": "0", "NEXORA_UDP_BROADCAST_ADDR": "127.0.0.1", "NEXORA_REQUIRE_PAIRING": "false", "NEXORA_LIVE_UDP_PORT": "0",
             "NEXORA_LINKBRIDGE_PEER_PORT": "0", "NEXORA_LINKBRIDGE_UDP_PORT": "0"}.items():
    os.environ.setdefault(k, v)


def _app(tmp_path, monkeypatch, enabled: bool):
    monkeypatch.setenv("NEXORA_DATABASE_PATH", str(tmp_path / "gw.db"))
    monkeypatch.setenv("NEXORA_LINKBRIDGE_ENABLED", "true" if enabled else "false")
    from app import config

    config.get_settings.cache_clear()
    import app.main as main

    importlib.reload(main)
    return main


@pytest.fixture
def local(tmp_path, monkeypatch):
    main = _app(tmp_path, monkeypatch, True)
    from fastapi.testclient import TestClient

    with TestClient(main.app, client=("127.0.0.1", 50000), base_url="http://127.0.0.1:8765") as c:
        c.app_state = main.app.state
        yield c


def test_token_flow_and_status(local):
    tok = local.get("/api/linkbridge/session").json()["token"]
    assert local.get("/api/linkbridge/status").status_code == 403, "missing token"
    assert local.get("/api/linkbridge/status", headers={"X-LinkBridge-Token": "nope"}).status_code == 403
    r = local.get("/api/linkbridge/status", headers={"X-LinkBridge-Token": tok})
    assert r.status_code == 200 and r.json()["running"] and r.json()["device"]["fingerprint"]


def test_wrong_host_and_origin_rejected(local):
    tok = local.get("/api/linkbridge/session").json()["token"]
    h = {"X-LinkBridge-Token": tok}
    assert local.get("/api/linkbridge/status", headers={**h, "Host": "evil.example:8765"}).status_code == 403  # DNS rebinding
    assert local.get("/api/linkbridge/status", headers={**h, "Origin": "https://evil.example"}).status_code == 403
    assert local.get("/api/linkbridge/session", headers={"Origin": "https://evil.example"}).status_code == 403
    assert local.get("/api/linkbridge/status", headers={**h, "Origin": "http://localhost:8765"}).status_code == 200


def test_non_loopback_rejected(tmp_path, monkeypatch):
    main = _app(tmp_path, monkeypatch, True)
    from fastapi.testclient import TestClient

    with TestClient(main.app, client=("192.168.1.50", 50000), base_url="http://127.0.0.1:8765") as c:
        assert c.get("/api/linkbridge/session").status_code == 403
        assert c.get("/api/health").status_code == 200, "NEXORA's own API is unaffected"


def test_unit_path_confinement(tmp_path):
    from fastapi import HTTPException

    from app.linkbridge.security import confine

    root = tmp_path / "share"
    root.mkdir()
    assert confine(str(root / "a.txt"), [root]) == (root / "a.txt").resolve()
    with pytest.raises(HTTPException):
        confine(str(root / ".." / "secret.txt"), [root])


def _port_open(port: int, kind=socket.SOCK_STREAM) -> bool:
    s = socket.socket(socket.AF_INET, kind)
    try:
        s.bind(("0.0.0.0", port))
        return False
    except OSError:
        return True
    finally:
        s.close()


def test_disabled_means_404_and_no_sockets(tmp_path, monkeypatch):
    monkeypatch.setenv("NEXORA_LINKBRIDGE_PEER_PORT", "18768")
    monkeypatch.setenv("NEXORA_LINKBRIDGE_UDP_PORT", "18769")
    main = _app(tmp_path, monkeypatch, False)
    from fastapi.testclient import TestClient

    with TestClient(main.app, client=("127.0.0.1", 50000), base_url="http://127.0.0.1:8765") as c:
        assert c.get("/api/linkbridge/session").status_code == 404
        assert main.app.state.linkbridge is None
        assert not _port_open(18768) and not _port_open(18769, socket.SOCK_DGRAM)
    main = _app(tmp_path, monkeypatch, True)
    with TestClient(main.app, client=("127.0.0.1", 50000), base_url="http://127.0.0.1:8765") as c:
        assert c.get("/api/linkbridge/session").status_code == 200
        assert _port_open(18768), "enabled → TLS peer port listening"


def test_stage_upload_and_path_rules(local):
    tok = local.get("/api/linkbridge/session").json()["token"]
    h = {"X-LinkBridge-Token": tok}
    assert local.post("/api/linkbridge/stage/abc123?path=folder/a.txt", content=b"hello", headers=h).json()["bytes"] == 5
    assert local.post("/api/linkbridge/stage/abc123?path=../../x.txt", content=b"x", headers=h).status_code == 400
    assert local.post("/api/linkbridge/transfers", json={"peer_id": "nobody", "paths": ["C:/Windows/System32/drivers/etc/hosts"]}, headers=h).status_code == 403
    assert local.post("/api/linkbridge/transfers", json={"peer_id": "nobody", "staged": "abc123"}, headers=h).status_code == 403  # untrusted peer
