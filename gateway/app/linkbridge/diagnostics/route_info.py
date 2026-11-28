"""Default gateway: parse `route print -4` (Windows) or `ip route` (Linux). "unknown" if parsing fails."""
from __future__ import annotations

import re
import subprocess
import sys


def default_gateway() -> dict:
    try:
        if sys.platform == "win32":
            out = subprocess.run(["route", "print", "-4"], capture_output=True, text=True, timeout=5).stdout
            best = None
            for line in out.splitlines():
                m = re.match(r"\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+\.\d+\.\d+\.\d+)\s+(\d+)", line)
                if m and (best is None or int(m.group(3)) < best[2]):
                    best = (m.group(1), m.group(2), int(m.group(3)))
            if best:
                return {"gateway": best[0], "interface_ip": best[1], "metric": best[2], "source": "route print -4"}
        else:
            out = subprocess.run(["ip", "route"], capture_output=True, text=True, timeout=5).stdout
            m = re.search(r"default via (\S+) dev (\S+)", out)
            if m:
                return {"gateway": m.group(1), "interface": m.group(2), "source": "ip route"}
    except (OSError, subprocess.SubprocessError):
        pass
    return {"gateway": "unknown", "source": "parse failed"}
