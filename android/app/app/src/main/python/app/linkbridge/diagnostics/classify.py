"""Turn a failure into one of the documented error classes."""
from __future__ import annotations

import asyncio
import errno
import ssl

NO_ROUTE = "NO_ROUTE"
REFUSED = "REFUSED"
TIMEOUT = "TIMEOUT"
FIREWALL_SUSPECTED = "FIREWALL_SUSPECTED"
NAT_TRAVERSAL_FAILED = "NAT_TRAVERSAL_FAILED"
PEER_OFFLINE = "PEER_OFFLINE"
RELAY_UNAVAILABLE = "RELAY_UNAVAILABLE"
SIGNALING_UNAVAILABLE = "SIGNALING_UNAVAILABLE"
TLS_FAILED = "TLS_FAILED"


def classify(exc: BaseException) -> str:
    code = getattr(exc, "code", None)
    if isinstance(code, str) and code.isupper():  # AuthError codes: PIN_MISMATCH, BLOCKED, …
        return code
    if isinstance(exc, (asyncio.TimeoutError, TimeoutError)):
        return TIMEOUT
    if isinstance(exc, ssl.SSLError):
        return TLS_FAILED
    if isinstance(exc, ConnectionRefusedError) or getattr(exc, "winerror", None) == 10061:
        return REFUSED
    if isinstance(exc, OSError):
        if exc.errno in (errno.ENETUNREACH, errno.EHOSTUNREACH) or getattr(exc, "winerror", None) in (10051, 10065):
            return NO_ROUTE
        if exc.errno == errno.ETIMEDOUT or getattr(exc, "winerror", None) == 10060:
            return TIMEOUT
    return type(exc).__name__.upper()
