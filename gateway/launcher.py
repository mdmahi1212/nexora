"""NEXORA Gateway launcher — used for the Windows .exe (PyInstaller) and the Android/Termux kit.

Keeps `.env` and `data/` next to the executable, serves the bundled web app, prints the LAN URL +
pairing QR, and opens the browser on the gateway computer.
"""
from __future__ import annotations

import os
import sys
import threading
import time
import webbrowser
from pathlib import Path

FROZEN = getattr(sys, "frozen", False)
HOME = Path(sys.executable).parent if FROZEN else Path(__file__).resolve().parent

DEFAULT_ENV = """# NEXORA Gateway settings — edit and restart.
# peer = this device is its own node (zero setup). gateway = shared hub for browsers on the Wi-Fi.
NEXORA_MODE=peer
NEXORA_REQUIRE_PAIRING=false
NEXORA_GATEWAY_NAME=NEXORA
NEXORA_HTTP_PORT=8765
NEXORA_TCP_PORT=8766
NEXORA_UDP_PORT=8767
# Offline mesh: put the SAME secret on every gateway that should link (empty = this gateway works alone).
NEXORA_MESH_KEY=
# Optional: other gateways to dial directly (host:port, comma separated) when they're on another subnet.
NEXORA_MESH_PEERS=
# Cloud sync when internet is available (leave as is, or empty for LAN-only).
NEXORA_CLOUD_API_URL=https://nexora-cloud.nexora-cloud.workers.dev
NEXORA_LOG_LEVEL=INFO
"""


def open_window(url: str) -> None:
    """Open the app in its own window (Edge/Chrome app mode) — falls back to the default browser."""
    import shutil
    import subprocess

    for exe in (r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", r"C:\Program Files\Microsoft\Edge\Application\msedge.exe", shutil.which("chrome"), shutil.which("msedge")):
        if exe and Path(exe).exists():
            subprocess.Popen([exe, f"--app={url}", "--window-size=1200,820", f"--user-data-dir={HOME / 'data' / 'window'}"])
            return
    webbrowser.open(url)


def main() -> None:
    os.chdir(HOME)  # .env and data/ live next to the program
    env = HOME / ".env"
    if not env.exists():
        env.write_text(DEFAULT_ENV, encoding="utf-8")
        print(f"Created {env} — edit it to set a mesh key, then restart.")
    bundled = Path(getattr(sys, "_MEIPASS", HOME)) / "frontend_dist"
    if bundled.exists():
        os.environ.setdefault("NEXORA_FRONTEND_DIST", str(bundled))

    from app.config import get_settings

    s = get_settings()
    import uvicorn

    from app.main import app

    if "--no-browser" not in sys.argv and os.environ.get("TERMUX_VERSION") is None:
        threading.Thread(target=lambda: (time.sleep(2.5), open_window(f"http://127.0.0.1:{s.http_port}")), daemon=True).start()
    print(f"NEXORA Gateway starting — phones on this Wi-Fi open the URL printed below. Close this window to stop.")
    # peer mode (the app): the UI API is private to this device; TCP/UDP still listen on the network
    uvicorn.run(app, host="127.0.0.1" if s.peer_mode else s.host, port=s.http_port, log_level=s.log_level.lower())


if __name__ == "__main__":
    main()
