"""Eligible network interfaces: up, private IPv4 (no loopback / link-local)."""
from __future__ import annotations

import ipaddress
import socket

import psutil


def private_ipv4_interfaces() -> list[dict]:
    stats = psutil.net_if_stats()
    out = []
    for name, addrs in psutil.net_if_addrs().items():
        st = stats.get(name)
        if not st or not st.isup:
            continue
        for a in addrs:
            if a.family != socket.AF_INET or not a.address:
                continue
            ip = ipaddress.ip_address(a.address)
            if not ip.is_private or ip.is_loopback or ip.is_link_local:
                continue
            bcast = a.broadcast
            if not bcast and a.netmask:
                bcast = str(ipaddress.ip_network(f"{a.address}/{a.netmask}", strict=False).broadcast_address)
            out.append({"name": name, "ip": a.address, "netmask": a.netmask, "broadcast": bcast})
    return out


def all_interfaces() -> list[dict]:
    stats = psutil.net_if_stats()
    out = []
    for name, addrs in psutil.net_if_addrs().items():
        st = stats.get(name)
        out.append({
            "name": name,
            "up": bool(st and st.isup),
            "speed_mbps": st.speed if st else None,
            "mtu": st.mtu if st else None,
            "ipv4": [{"address": a.address, "netmask": a.netmask} for a in addrs if a.family == socket.AF_INET],
            "ipv6": [a.address.split("%")[0] for a in addrs if a.family == socket.AF_INET6],
        })
    return out
