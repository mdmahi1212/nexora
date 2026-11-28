"""User-editable LinkBridge settings, persisted in data/linkbridge/settings.json (overrides .env defaults)."""
from __future__ import annotations

import json
from pathlib import Path

EDITABLE = {
    "device_name": str, "discovery": bool, "multicast": bool, "peer_port": int, "udp_port": int, "transfer_dir": str,
    "relay_mode": str, "relay_url": str, "bandwidth_kbps": int, "show_peer_ips": bool, "notify_messages": bool,
    "notify_transfers": bool, "notify_pairing": bool,
}
RESTART = {"peer_port", "udp_port", "discovery", "multicast"}


def load(data_dir: Path) -> dict:
    f = data_dir / "settings.json"
    try:
        return json.loads(f.read_text(encoding="utf-8")) if f.is_file() else {}
    except ValueError:
        return {}


def save(data_dir: Path, values: dict) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "settings.json").write_text(json.dumps(values, indent=2), encoding="utf-8")


def clean(patch: dict) -> dict:
    out = {}
    for k, v in patch.items():
        if k in EDITABLE:
            t = EDITABLE[k]
            out[k] = t(v) if t is not bool else bool(v)
    if "relay_mode" in out and out["relay_mode"] not in ("off", "worker", "selfhosted"):
        raise ValueError("relay_mode must be off, worker or selfhosted")
    if "device_name" in out:
        out["device_name"] = out["device_name"].strip()[:64] or "NEXORA device"
    return out
