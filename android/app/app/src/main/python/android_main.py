"""Entry point used by the Android app (Chaquopy): runs the NEXORA node in peer mode on this phone."""
import os
import threading

_server = None


def start(files_dir: str, web_dir: str, device_name: str) -> None:
    global _server
    if _server is not None:
        return
    os.chdir(files_dir)
    os.environ.update({
        "NEXORA_MODE": "peer",
        "NEXORA_REQUIRE_PAIRING": "false",
        "NEXORA_GATEWAY_NAME": (device_name or "NEXORA")[:40],
        "NEXORA_DATABASE_PATH": os.path.join(files_dir, "data", "nexora.db"),
        "NEXORA_FRONTEND_DIST": web_dir,
        "NEXORA_CLOUD_API_URL": "https://nexora-cloud.nexora-cloud.workers.dev",
        # LinkBridge (computer-to-computer section) needs desktop-only libraries; phones use the nearby mesh instead
        "NEXORA_LINKBRIDGE_ENABLED": "false",
    })
    os.environ.setdefault("NEXORA_LOG_LEVEL", "INFO")
    import uvicorn
    from app.main import app

    cfg = uvicorn.Config(app, host="127.0.0.1", port=8765, ws="wsproto", http="h11", loop="asyncio", log_level="info")
    _server = uvicorn.Server(cfg)
    threading.Thread(target=_server.run, name="nexora-node", daemon=True).start()


def ready() -> bool:
    return bool(_server and _server.started)


def error() -> str:
    return "" if _server is None or _server.started else "starting"
