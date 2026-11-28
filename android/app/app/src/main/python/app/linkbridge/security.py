"""LinkBridge API hardening: loopback only, Host allowlist (DNS rebinding), Origin allowlist, control token (CSRF),
and path confinement for anything touching the file system."""
from __future__ import annotations

import hmac
import secrets
from pathlib import Path

from fastapi import HTTPException, Request

from .discovery.interfaces import private_ipv4_interfaces

LOOPBACK = {"127.0.0.1", "::1", "localhost"}


def load_or_create_token(data_dir: Path) -> str:
    data_dir.mkdir(parents=True, exist_ok=True)
    f = data_dir / "control.token"
    tok = secrets.token_urlsafe(32)  # new every start: a stolen old token is useless
    f.write_text(tok, encoding="utf-8")
    return tok


def _host_only(host_header: str) -> str:
    h = host_header.strip().lower()
    if h.startswith("["):
        return h[1 : h.find("]")]
    return h.rsplit(":", 1)[0] if h.count(":") == 1 else h


class Guard:
    def __init__(self, token: str, origins: list[str]):
        self.token = token
        self.origins = set(origins)
        self.hosts = LOOPBACK | {i["ip"] for i in private_ipv4_interfaces()}

    def check(self, request, require_token: bool = True, token: str | None = None) -> None:
        client = request.client.host if request.client else ""
        if client not in LOOPBACK:
            raise HTTPException(403, "LinkBridge is only available on the computer running the gateway")
        if _host_only(request.headers.get("host", "")) not in self.hosts:
            raise HTTPException(403, "bad Host header")
        origin = request.headers.get("origin")
        if origin and origin not in self.origins:
            raise HTTPException(403, "origin not allowed")
        if require_token:
            given = token if token is not None else request.headers.get("x-linkbridge-token", "")
            if not given or not hmac.compare_digest(given, self.token):
                raise HTTPException(403, "missing or invalid X-LinkBridge-Token")


def confine(path: str, roots: list[Path]) -> Path:
    """Resolve a user-supplied path and require it to be inside one of the configured roots."""
    p = Path(path).expanduser().resolve()
    for r in roots:
        if p.is_relative_to(r.resolve()):
            return p
    raise HTTPException(403, "path is outside the allowed folders")
