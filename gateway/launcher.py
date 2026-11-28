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


def running_instance(port: int) -> bool:
    """Is a NEXORA already answering on this port? (then we just reopen its window)"""
    import json
    import urllib.request

    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1.5) as r:
            return json.loads(r.read()).get("service") == "nexora-gateway"
    except Exception:  # noqa: BLE001
        return False


def tcp_port_free(port: int, host: str = "0.0.0.0") -> bool:
    import socket

    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind((host, port))
        return True
    except OSError:
        return False
    finally:
        s.close()


def any_free_port() -> int:
    import socket

    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(("0.0.0.0", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def ensure_start_menu_shortcut() -> None:
    """Make NEXORA findable in Windows search: a Start-menu shortcut to this exe (refreshed if the exe moved)."""
    if not FROZEN or sys.platform != "win32":
        return
    import subprocess

    lnk = Path(os.environ.get("APPDATA", "")) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "NEXORA.lnk"
    marker = HOME / "data" / "shortcut.txt"
    if lnk.exists() and marker.exists() and marker.read_text(encoding="utf-8").strip() == sys.executable:
        return
    ps = (
        "$s=(New-Object -ComObject WScript.Shell).CreateShortcut($env:NX_LNK);"
        "$s.TargetPath=$env:NX_EXE;$s.WorkingDirectory=$env:NX_DIR;$s.IconLocation=$env:NX_EXE+',0';"
        "$s.Description='NEXORA - chat online or offline';$s.Save()"
    )
    env = {**os.environ, "NX_LNK": str(lnk), "NX_EXE": sys.executable, "NX_DIR": str(HOME)}
    try:
        lnk.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", ps], env=env, capture_output=True, timeout=20,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        if lnk.exists():
            marker.parent.mkdir(parents=True, exist_ok=True)
            marker.write_text(sys.executable, encoding="utf-8")
            print("Added NEXORA to the Start menu (search for NEXORA).")
    except Exception:  # noqa: BLE001 — a missing shortcut must never stop the app
        pass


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
    show_window = "--no-browser" not in sys.argv and os.environ.get("TERMUX_VERSION") is None
    # Single instance: NEXORA already running (e.g. its window was closed) → just bring the app window back.
    if running_instance(s.http_port):
        print("NEXORA is already running — opening it.")
        if show_window:
            open_window(f"http://127.0.0.1:{s.http_port}")
            time.sleep(1.5)
        return
    # A TCP port taken by another program → use a free one instead of crashing (UDP ports can be shared).
    moved = []
    for key, port, host in (("NEXORA_HTTP_PORT", s.http_port, "127.0.0.1" if s.peer_mode else s.host), ("NEXORA_TCP_PORT", s.tcp_port, "0.0.0.0"),
                            ("NEXORA_LINKBRIDGE_PEER_PORT", int(os.environ.get("NEXORA_LINKBRIDGE_PEER_PORT", "8768") or 8768), "0.0.0.0")):
        if port and not tcp_port_free(port, host):
            new = any_free_port()
            os.environ[key] = str(new)
            moved.append(f"{port}→{new}")
    if moved:
        print(f"Some ports were busy (used by another program); using {', '.join(moved)} instead.")
        get_settings.cache_clear()
        s = get_settings()
    threading.Thread(target=ensure_start_menu_shortcut, daemon=True).start()
    import uvicorn

    from app.main import app

    if show_window:
        threading.Thread(target=lambda: (time.sleep(2.5), open_window(f"http://127.0.0.1:{s.http_port}")), daemon=True).start()
    print("NEXORA is starting. Keep this window open while you use NEXORA - closing it stops NEXORA.")
    print("Closed the app window? Start NEXORA again (Start menu or the exe) and it reopens.")
    # peer mode (the app): the UI API is private to this device; TCP/UDP still listen on the network
    uvicorn.run(app, host="127.0.0.1" if s.peer_mode else s.host, port=s.http_port, log_level=s.log_level.lower())


if __name__ == "__main__":
    main()
