"""Eligible network interfaces: up, private IPv4 (no loopback / link-local).

psutil reads /proc/net/dev, which Android 10+ blocks for apps (EACCES). Then we fall back to the address the OS
would route LAN traffic from (a UDP 'connect' sends no packets) and assume the usual /24 Wi-Fi/hotspot subnet.
"""
from __future__ import annotations

import ipaddress
import socket

try:
    import psutil
except ImportError:  # pragma: no cover
    psutil = None  # type: ignore[assignment]


# Mobile-data / VPN / tunnel interfaces on Android: never a LAN, even when their address is private (carrier 10.x)
_NOT_LAN = ("rmnet", "ccmni", "pdp", "clat", "v4-", "tun", "dummy", "ppp", "ifb", "seth", "radio")


def _java_ipv4() -> list[dict]:
    """Android (Chaquopy): ask Java's NetworkInterface, which works without /proc access and sees every interface:
    Wi-Fi (wlan0) *and* this phone's own hotspot (ap0 / swlan0 / wlan1). The default-route guess below would pick
    mobile data on a phone that is the hotspot host."""
    from java.net import NetworkInterface  # type: ignore[import-not-found]  # only exists inside the Android app
    from java.util import Collections  # type: ignore[import-not-found]

    out = []
    for ni in Collections.list(NetworkInterface.getNetworkInterfaces()):
        name = str(ni.getName())
        if not ni.isUp() or ni.isLoopback() or name.startswith(_NOT_LAN):
            continue
        for ia in ni.getInterfaceAddresses().toArray():
            ip = str(ia.getAddress().getHostAddress())
            if ":" in ip:
                continue
            addr = ipaddress.ip_address(ip)
            if not addr.is_private or addr.is_loopback or addr.is_link_local:
                continue
            net = ipaddress.ip_network(f"{ip}/{int(ia.getNetworkPrefixLength())}", strict=False)
            out.append({"name": name, "ip": ip, "netmask": str(net.netmask), "broadcast": str(net.broadcast_address)})
    return out


def _fallback_ipv4() -> list[dict]:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        ip = s.getsockname()[0]
    except OSError:
        return []
    finally:
        s.close()
    if ip.startswith(("0.", "127.")) or not ipaddress.ip_address(ip).is_private:
        return []
    bcast = str(ipaddress.ip_network(f"{ip}/24", strict=False).broadcast_address)
    return [{"name": "wlan", "ip": ip, "netmask": "255.255.255.0", "broadcast": bcast}]


def _psutil_private_ipv4() -> list[dict]:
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


def _android_or_fallback() -> list[dict]:
    try:
        found = _java_ipv4()
        if found:
            return found
    except Exception:  # noqa: BLE001 — not on Android (no `java` module) or the Java call failed
        pass
    return _fallback_ipv4()


def private_ipv4_interfaces() -> list[dict]:
    if psutil is None:
        return _android_or_fallback()
    try:
        return _psutil_private_ipv4() or _android_or_fallback()
    except OSError:  # PermissionError on Android
        return _android_or_fallback()


def all_interfaces() -> list[dict]:
    try:
        if psutil is None:
            raise OSError("psutil unavailable")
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
    except OSError:
        return [{"name": i["name"], "up": True, "speed_mbps": None, "mtu": None, "ipv4": [{"address": i["ip"], "netmask": i["netmask"]}], "ipv6": []} for i in _android_or_fallback()]
