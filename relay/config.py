"""Self-hosted relay settings (environment variables)."""
import os
from dataclasses import dataclass


@dataclass
class RelayConfig:
    secret: str = os.environ.get("LB_RELAY_SECRET", "")
    host: str = os.environ.get("LB_RELAY_HOST", "0.0.0.0")
    port: int = int(os.environ.get("LB_RELAY_PORT", "8790"))
    max_session_bytes: int = int(os.environ.get("LB_RELAY_MAX_SESSION_MB", "4096")) * 1024 * 1024
    rate_bps: int = int(os.environ.get("LB_RELAY_RATE_KBPS", "0")) * 1024  # per direction, 0 = unlimited
    idle_timeout: float = float(os.environ.get("LB_RELAY_IDLE_S", "600"))
    max_sessions: int = int(os.environ.get("LB_RELAY_MAX_SESSIONS", "100"))
    max_handshakes_per_ip: int = int(os.environ.get("LB_RELAY_MAX_PENDING_PER_IP", "10"))
