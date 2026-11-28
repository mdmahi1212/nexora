"""Two (or more) LinkBridge agents on ONE machine, different ports + data dirs. Results are 'same-host integration'."""
import asyncio
import inspect
import socket

import pytest_asyncio

from app.linkbridge.config import LbConfig
from app.linkbridge.service import LinkBridge


def free_udp_port() -> int:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


async def until(cond, timeout=8.0, step=0.05):
    end = asyncio.get_running_loop().time() + timeout
    while asyncio.get_running_loop().time() < end:
        r = cond()
        if inspect.isawaitable(r):
            r = await r
        if r:
            return r
        await asyncio.sleep(step)
    return False


@pytest_asyncio.fixture
async def agents(tmp_path):
    made: list[LinkBridge] = []

    async def make(n=2, **kw):
        ports = [free_udp_port() for _ in range(n)]
        out = []
        for i in range(n):
            targets = [("127.0.0.1", p) for j, p in enumerate(ports) if j != i]
            cfg = LbConfig(data_dir=tmp_path / f"agent{len(made)}", device_name=f"PC-{chr(65 + len(made))}", host="127.0.0.1", peer_port=0, sync_debounce=0.3,
                           udp_port=ports[i], multicast=False, announce_interval=0.3, peer_timeout=3, heartbeat_interval=kw.get("heartbeat", 10.0),
                           discovery_targets=targets)
            lb = LinkBridge(cfg)
            await lb.start()
            made.append(lb)
            out.append(lb)
        return out

    yield make
    for lb in made:
        await lb.stop()


async def pair(a: LinkBridge, b: LinkBridge):
    """A pairs with B; the user on B approves after comparing the SAS."""
    assert await until(lambda: b.me in a.discovery.devices)
    r = await a.pair(b.me)
    assert r["ok"], r
    assert await until(lambda: b.pairing.pending)
    req = next(iter(b.pairing.pending.values()))
    assert req["sas"] == r["sas"], "SAS must match on both screens"
    assert await b.decide_pairing(req["id"], True)
    assert await until(lambda: a.me in b.links and b.me in a.links)
    return r["sas"]
