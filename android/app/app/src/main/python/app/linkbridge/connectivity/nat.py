"""NAT check: map the same UDP socket through two STUN servers and compare."""
from __future__ import annotations

import socket
import time

from ..discovery.interfaces import private_ipv4_interfaces
from .stun import DEFAULT_SERVERS, query


async def classify(sock: socket.socket, servers=DEFAULT_SERVERS) -> dict:
    t0 = time.time()
    local_port = sock.getsockname()[1]
    maps = []
    for srv in servers[:2]:
        m = await query(sock, srv)
        maps.append({"server": f"{srv[0]}:{srv[1]}", "mapped": f"{m[0]}:{m[1]}" if m else None, "ip": m[0] if m else None, "port": m[1] if m else None})
    ok = [m for m in maps if m["ip"]]
    local_ips = {i["ip"] for i in private_ipv4_interfaces()}
    if not ok:
        kind, note = "UDP_BLOCKED", "No STUN reply: UDP to the internet looks blocked — direct UDP will fail, the relay will be used."
    elif any(m["ip"] in local_ips for m in ok):
        kind, note = "NO_NAT", "This computer has a public address."
    elif len(ok) == 2 and ok[0]["port"] != ok[1]["port"]:
        kind, note = "ENDPOINT_DEPENDENT", "Symmetric-like NAT (mapping changes per destination): hole punching will likely fail; expect the relay."
    elif len(ok) == 2:
        kind, note = "ENDPOINT_INDEPENDENT", "Cone-type NAT (same mapping for both servers): UDP hole punching can work."
    else:
        kind, note = "UNKNOWN", "Only one STUN server answered."
    return {"type": kind, "note": note, "mappings": maps, "local_port": local_port, "udp_ok": bool(ok), "srflx": (ok[0]["ip"], ok[0]["port"]) if ok else None,
            "measured_at": int(t0 * 1000), "took_ms": round((time.time() - t0) * 1000)}
