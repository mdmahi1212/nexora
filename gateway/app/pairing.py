"""Device pairing: QR payload {gateway_id, url, v:1, token, exp} + 8-char manual code.

Tokens are secrets.token_urlsafe(32), single-use, 5-minute expiry, stored only as SHA-256
hashes and never logged. The QR encodes a URL that opens the app with the payload in the
fragment (fragments are not sent to servers or logged by HTTP servers).
"""
from __future__ import annotations

import base64
import io
import json

import qrcode
import qrcode.image.svg

from .db import Database


def pairing_payload(gateway_id: str, lan_url: str, token: str, exp_ms: int) -> dict:
    return {"gateway_id": gateway_id, "url": lan_url, "v": 1, "token": token, "exp": exp_ms}


def pairing_url(payload: dict) -> str:
    blob = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode()).decode().rstrip("=")
    return f"{payload['url']}/#pair={blob}"


def qr_svg(data: str) -> str:
    img = qrcode.make(data, image_factory=qrcode.image.svg.SvgPathImage, box_size=10, border=2)
    buf = io.BytesIO()
    img.save(buf)
    return buf.getvalue().decode()


def qr_terminal(data: str) -> str:
    qr = qrcode.QRCode(border=1)
    qr.add_data(data)
    out = io.StringIO()
    qr.print_ascii(out=out, invert=True)
    return out.getvalue()


async def new_pairing(db: Database, gateway_id: str, lan_url: str) -> dict:
    p = await db.create_pairing()
    payload = pairing_payload(gateway_id, lan_url, p["token"], p["expires_at"])
    url = pairing_url(payload)
    return {"url": url, "code": p["code"], "expires_at": p["expires_at"], "qr_svg": qr_svg(url)}
