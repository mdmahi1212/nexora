"""Android interface discovery via Chaquopy's `java` module (faked here): the hotspot (ap0) and Wi-Fi are found,
mobile data (rmnet, carrier 10.x) and IPv6 are skipped, and psutil's PermissionError falls through to Java."""
import sys
import types

from app.linkbridge.discovery import interfaces


class _Addr:
    def __init__(self, ip):
        self.ip = ip

    def getHostAddress(self):  # noqa: N802 — Java naming
        return self.ip


class _IfAddr:
    def __init__(self, ip, prefix):
        self.a, self.p = _Addr(ip), prefix

    def getAddress(self):  # noqa: N802
        return self.a

    def getNetworkPrefixLength(self):  # noqa: N802
        return self.p


class _List(list):
    def toArray(self):  # noqa: N802
        return list(self)


class _NI:
    def __init__(self, name, addrs, up=True, loop=False):
        self.name, self.addrs, self.up, self.loop = name, addrs, up, loop

    def getName(self):  # noqa: N802
        return self.name

    def isUp(self):  # noqa: N802
        return self.up

    def isLoopback(self):  # noqa: N802
        return self.loop

    def getInterfaceAddresses(self):  # noqa: N802
        return _List(self.addrs)


def _fake_java(monkeypatch, nis):
    net = types.ModuleType("java.net")
    net.NetworkInterface = types.SimpleNamespace(getNetworkInterfaces=lambda: nis)
    util = types.ModuleType("java.util")
    util.Collections = types.SimpleNamespace(list=lambda e: list(e))
    java = types.ModuleType("java")
    monkeypatch.setitem(sys.modules, "java", java)
    monkeypatch.setitem(sys.modules, "java.net", net)
    monkeypatch.setitem(sys.modules, "java.util", util)


def test_hotspot_host_finds_ap0_not_mobile_data(monkeypatch):
    _fake_java(monkeypatch, [
        _NI("lo", [_IfAddr("127.0.0.1", 8)], loop=True),
        _NI("rmnet_data0", [_IfAddr("10.44.12.7", 30)]),          # carrier private address — not a LAN
        _NI("ap0", [_IfAddr("fe80::1", 64), _IfAddr("192.168.43.1", 24)]),
        _NI("wlan0", [_IfAddr("10.0.5.20", 22)], up=False),
    ])

    def denied():
        raise PermissionError("/proc/net/dev")

    monkeypatch.setattr(interfaces, "psutil", types.SimpleNamespace(net_if_stats=denied, net_if_addrs=denied))
    assert interfaces.private_ipv4_interfaces() == [{"name": "ap0", "ip": "192.168.43.1", "netmask": "255.255.255.0", "broadcast": "192.168.43.255"}]
    assert [i["name"] for i in interfaces.all_interfaces()] == ["ap0"]


def test_without_java_uses_route_fallback(monkeypatch):
    monkeypatch.setitem(sys.modules, "java", None)  # import java → ImportError, like on a PC
    monkeypatch.setattr(interfaces, "psutil", None)
    monkeypatch.setattr(interfaces, "_fallback_ipv4", lambda: [{"name": "wlan", "ip": "192.168.1.5", "netmask": "255.255.255.0", "broadcast": "192.168.1.255"}])
    assert interfaces.private_ipv4_interfaces()[0]["name"] == "wlan"
