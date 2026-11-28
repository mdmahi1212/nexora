from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="NEXORA_", env_file=".env", extra="ignore")

    gateway_name: str = "NEXORA-Gateway"
    host: str = "0.0.0.0"
    http_port: int = 8765
    tcp_port: int = 8766
    udp_port: int = 8767
    database_path: str = "./data/nexora.db"
    heartbeat_interval: float = 10.0
    device_timeout: float = 45.0
    max_file_mb: int = 500
    cloud_api_url: str = ""
    log_level: str = "INFO"
    # Where to send UDP broadcasts. 255.255.255.255 = local subnet.
    udp_broadcast_addr: str = "255.255.255.255"
    frontend_dist: str = "../frontend/dist"
    tcp_idle_timeout: float = 120.0
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    # Devices other than this computer must pair (QR / code) before creating a local profile.
    require_pairing: bool = True
    # Offline mesh: gateways with the same key link up over TCP after UDP discovery (empty = off).
    mesh_key: str = ""
    # Extra gateways to dial directly (host:port, comma separated) when UDP broadcast can't cross subnets.
    mesh_peers: str = ""
    # "gateway" (one shared hub) or "peer" (the app on every device: zero setup, nearby people link
    # automatically, messages go only to the conversation members' devices).
    mode: str = "gateway"
    # live channel voice (walkie-talkie) UDP port between devices
    live_udp_port: int = 8770

    @property
    def peer_mode(self) -> bool:
        return self.mode.lower() == "peer"

    @property
    def effective_mesh_key(self) -> str:
        # peer mode needs no setup: every NEXORA app on the network joins the public nearby mesh
        return self.mesh_key or ("nexora-nearby-p2p-v1" if self.peer_mode else "")

    @property
    def data_dir(self) -> Path:
        return Path(self.database_path).resolve().parent


@lru_cache
def get_settings() -> Settings:
    return Settings()
