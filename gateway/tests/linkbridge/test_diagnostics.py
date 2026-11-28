"""Milestone 6: diagnostics probes, throughput over the active link, settings, identity regeneration."""
import asyncio

from app.linkbridge.diagnostics.classify import classify
from app.linkbridge.diagnostics.probes import peer_tests
from app.linkbridge.diagnostics.route_info import default_gateway

from .conftest import pair, until


def test_unit_error_classification():
    assert classify(ConnectionRefusedError()) == "REFUSED"
    assert classify(asyncio.TimeoutError()) == "TIMEOUT"
    e = OSError()
    e.errno = 101
    assert classify(e) in ("NO_ROUTE", "OSERROR")


def test_default_gateway_parses_or_says_unknown():
    g = default_gateway()
    assert g["gateway"] == "unknown" or g["gateway"].count(".") == 3


async def test_peer_tests_loss_and_throughput(agents):
    a, b = await agents(2)
    await pair(a, b)
    r = await peer_tests(a, b.me, throughput=True, seconds=2)
    assert r["tcp_connect"]["ms"] is not None and r["udp_probe"]["rtt_ms"] is not None
    assert r["packet_loss"]["sent"] == 50 and r["packet_loss"]["received"] >= 45, r["packet_loss"]
    t = r["throughput"]
    assert t["ok"] and t["bytes"] > 1_000_000 and t["mb_per_s"] > 0, t
    assert r["measured_at"] > 0 and "classification" not in r


async def test_settings_persist_and_identity_regeneration(agents):
    a, b = await agents(2)
    await pair(a, b)
    res = await a.update_settings({"device_name": "Lab PC", "bandwidth_kbps": 512, "peer_port": 9999})
    assert res["restart_required"] == ["peer_port"]
    assert a.discovery.name == "Lab PC" and a.transfers.bucket.rate == 512 * 1024
    from app.linkbridge import settings_store

    assert settings_store.load(a.cfg.data_dir)["device_name"] == "Lab PC"
    old_fp = a.identity.fingerprint
    r = await a.regenerate_identity()
    assert r["fingerprint"] != old_fp and not await a.store.peers() and not a.links
    kinds = [e["kind"] for e in await a.store.audit_list()]
    assert "identity.regenerated" in kinds and "settings.changed" in kinds
