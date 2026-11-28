"""LinkBridge settings (NEXORA_LINKBRIDGE_* in the gateway .env / environment). Separate from NEXORA's own config."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path


def _dotenv() -> dict[str, str]:
    """NEXORA_LINKBRIDGE_* keys from the gateway's .env (real environment variables win)."""
    out: dict[str, str] = {}
    f = Path(".env")
    if f.is_file():
        for line in f.read_text(encoding="utf-8", errors="replace").splitlines():
            k, sep, v = line.partition("=")
            if sep and k.strip().startswith("NEXORA_LINKBRIDGE_"):
                out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def _env(name: str, default: str) -> str:
    key = f"NEXORA_LINKBRIDGE_{name}"
    return os.environ.get(key) or _dotenv().get(key, default)


def enabled_from_env() -> bool:
    return _bool(_env("ENABLED", "true"))


def _bool(v: str) -> bool:
    return v.strip().lower() in ("1", "true", "yes", "on")


@dataclass
class LbConfig:
    data_dir: Path
    enabled: bool = True
    device_name: str = "NEXORA device"
    host: str = "0.0.0.0"
    peer_port: int = 8768  # TLS peer links (never 8766)
    udp_port: int = 8769  # signed discovery + probes (never 8767)
    multicast: bool = True
    multicast_group: str = "239.255.77.77"
    discovery: bool = True
    announce_interval: float = 5.0
    peer_timeout: float = 20.0
    heartbeat_interval: float = 10.0
    # extra unicast discovery targets "host:port,…" (other subnets, or same-host test agents)
    discovery_targets: list[tuple[str, int]] = field(default_factory=list)
    transfer_dir: Path | None = None
    sync_roots: list[Path] = field(default_factory=list)
    allowed_origins: list[str] = field(default_factory=list)
    share_roots: list[Path] = field(default_factory=list)  # folders the UI may send from / save into (besides received + staging)
    bandwidth_kbps: int = 0
    sync_debounce: float = 2.0

    @classmethod
    def from_env(cls, base_data_dir: Path, device_name: str, origins: list[str] | None = None) -> "LbConfig":
        data = Path(_env("DATA_DIR", str(base_data_dir / "linkbridge"))).resolve()
        targets = []
        for t in filter(None, (x.strip() for x in _env("DISCOVERY_TARGETS", "").split(","))):
            h, _, p = t.rpartition(":")
            targets.append((h, int(p)))
        return cls(
            data_dir=data,
            enabled=_bool(_env("ENABLED", "true")),
            device_name=_env("DEVICE_NAME", device_name)[:64],
            peer_port=int(_env("PEER_PORT", "8768")),
            udp_port=int(_env("UDP_PORT", "8769")),
            multicast=_bool(_env("MULTICAST", "true")),
            discovery=_bool(_env("DISCOVERY", "true")),
            discovery_targets=targets,
            transfer_dir=Path(_env("TRANSFER_DIR", str(data / "received"))),
            sync_roots=[Path(p) for p in _env("SYNC_ROOTS", "").split(";") if p],
            allowed_origins=origins or [],
            share_roots=[Path(p) for p in _env("SHARE_ROOTS", str(Path.home())).split(";") if p],
            bandwidth_kbps=int(_env("BANDWIDTH_KBPS", "0") or 0),
        )

    @property
    def staging_dir(self) -> Path:
        return self.data_dir / "outbox"

    @property
    def roots(self) -> list[Path]:
        return [self.received_dir, self.staging_dir, *self.share_roots, *self.sync_roots]

    @property
    def received_dir(self) -> Path:
        return self.transfer_dir or (self.data_dir / "received")
