"""Self-hosted relay: tickets, pairing, caps (real TCP)."""
import asyncio
import hashlib
import hmac
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from config import RelayConfig  # noqa: E402
from server import Relay, check_ticket  # noqa: E402

SECRET = "test-relay-secret"
PAIR = "a" * 32 + "." + "b" * 32


def ticket(device, exp_ms=None, secret=SECRET):
    exp = exp_ms or int(time.time() * 1000) + 60_000
    body = f"{PAIR}|{device}|{exp}"
    return f"{body}|{hmac.new(secret.encode(), body.encode(), hashlib.sha256).hexdigest()}"


def test_unit_ticket_checks():
    assert check_ticket(ticket("a" * 32), SECRET) == (PAIR, "a" * 32)
    assert check_ticket(ticket("a" * 32, secret="other"), SECRET) == "bad ticket signature"
    assert check_ticket(ticket("a" * 32, exp_ms=1), SECRET) == "ticket expired"
    assert check_ticket(ticket("c" * 32), SECRET) == "device not in pair"


async def _join(port, t):
    r, w = await asyncio.open_connection("127.0.0.1", port)
    w.write((json.dumps({"ticket": t}) + "\n").encode())
    await w.drain()
    return r, w


async def test_pipes_bytes_and_enforces_cap():
    relay = Relay(RelayConfig(secret=SECRET, host="127.0.0.1", port=0, max_session_bytes=100_000))
    port = await relay.start()
    try:
        (ra, wa), (rb, wb) = await _join(port, ticket("a" * 32)), await _join(port, ticket("b" * 32))
        assert json.loads(await ra.readline())["ready"] and json.loads(await rb.readline())["ready"]
        wa.write(b"x" * 1000)
        await wa.drain()
        assert await rb.readexactly(1000) == b"x" * 1000
        wa.write(b"y" * 200_000)  # over the 100 KB session cap → closed
        await wa.drain()
        got = await asyncio.wait_for(rb.read(), 5)
        assert len(got) < 200_000
    finally:
        await relay.stop()


async def test_bad_ticket_rejected():
    relay = Relay(RelayConfig(secret=SECRET, host="127.0.0.1", port=0))
    port = await relay.start()
    try:
        r, w = await _join(port, ticket("a" * 32, secret="wrong"))
        assert json.loads(await r.readline())["error"] == "bad ticket signature"
    finally:
        await relay.stop()
