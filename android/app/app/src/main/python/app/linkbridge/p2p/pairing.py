"""Computer ↔ computer pairing: SAS approval or a one-time QR/code token."""
from __future__ import annotations

import asyncio
import base64
import hashlib
import json
import secrets
import time
import uuid

TOKEN_TTL = 600
APPROVAL_TIMEOUT = 120


def sas(fp_a: str, fp_b: str) -> str:
    """6-digit short authentication string — identical on both sides, derived from both fingerprints."""
    a, b = sorted([fp_a.replace("-", ""), fp_b.replace("-", "")])
    n = int.from_bytes(hashlib.sha256(f"NEXORA-SAS|{a}|{b}".encode()).digest()[:4], "big") % 1_000_000
    return f"{n:06d}"


class PairingManager:
    def __init__(self):
        self.pending: dict[str, dict] = {}  # incoming requests awaiting the user's approval
        self.tokens: dict[str, float] = {}  # one-time pair tokens (QR / code) -> expiry
        self.outgoing: dict[str, dict] = {}  # device_id -> {state, sas, error}

    def new_token(self) -> str:
        now = time.time()
        self.tokens = {t: e for t, e in self.tokens.items() if e > now}
        tok = secrets.token_urlsafe(18)
        self.tokens[tok] = now + TOKEN_TTL
        return tok

    def claim_token(self, tok: str | None) -> bool:
        if not tok:
            return False
        exp = self.tokens.pop(tok, None)
        return bool(exp and exp > time.time())

    def add_request(self, info: dict) -> tuple[str, asyncio.Future]:
        rid = uuid.uuid4().hex[:12]
        fut = asyncio.get_running_loop().create_future()
        self.pending[rid] = {**info, "id": rid, "created_at": time.time(), "future": fut}
        return rid, fut

    def decide(self, rid: str, approve: bool) -> bool:
        req = self.pending.pop(rid, None)
        if not req or req["future"].done():
            return False
        req["future"].set_result(approve)
        return True

    def public_requests(self) -> list[dict]:
        return [{k: v for k, v in r.items() if k != "future"} for r in self.pending.values()]


def encode_code(payload: dict) -> str:
    return base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode().rstrip("=")


def decode_code(code: str) -> dict:
    code = code.strip()
    return json.loads(base64.urlsafe_b64decode(code + "=" * (-len(code) % 4)))
