"""ICE-style candidates: host (each private IPv4 + our UDP port) and server-reflexive (STUN). Priority host > srflx."""
from __future__ import annotations

from ..discovery.interfaces import private_ipv4_interfaces


def gather(udp_port: int, srflx: tuple[str, int] | None, loopback: bool = False) -> list[dict]:
    c = [{"type": "host", "ip": i["ip"], "port": udp_port, "priority": 100} for i in private_ipv4_interfaces()]
    if loopback:
        c.append({"type": "host", "ip": "127.0.0.1", "port": udp_port, "priority": 90})
    if srflx:
        c.append({"type": "srflx", "ip": srflx[0], "port": srflx[1], "priority": 50})
    return sorted(c, key=lambda x: -x["priority"])
