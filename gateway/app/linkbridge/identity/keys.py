"""Device identity: an Ed25519 keypair + a self-signed X.509 cert from that key (TLS / QUIC).

device_id = fingerprint without dashes (lowercase), so an id is always bound to its key.
"""
from __future__ import annotations

import base64
import datetime as dt
import getpass
import hashlib
import os
import subprocess
import sys
from pathlib import Path

from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.x509.oid import NameOID


def fingerprint_bytes(pub_raw: bytes) -> bytes:
    return hashlib.sha256(pub_raw).digest()[:20]


def fingerprint(pub_raw: bytes) -> str:
    """Base32 of the first 20 bytes of SHA-256(public key), grouped by 4: K7QF-2M9X-…"""
    b = base64.b32encode(fingerprint_bytes(pub_raw)).decode()
    return "-".join(b[i : i + 4] for i in range(0, len(b), 4))


def device_id_for(pub_raw: bytes) -> str:
    return fingerprint(pub_raw).replace("-", "").lower()


def verify(pub_raw: bytes, sig: bytes, data: bytes) -> bool:
    try:
        Ed25519PublicKey.from_public_bytes(pub_raw).verify(sig, data)
        return True
    except (InvalidSignature, ValueError):
        return False


def _owner_only(path: Path) -> None:
    if sys.platform == "win32":
        user = os.environ.get("USERNAME") or getpass.getuser()
        subprocess.run(["icacls", str(path), "/inheritance:r", "/grant:r", f"{user}:F"], capture_output=True, check=False)
    else:
        os.chmod(path, 0o600)


class Identity:
    def __init__(self, key: Ed25519PrivateKey, cert_pem: bytes, key_path: Path, cert_path: Path):
        self.key = key
        self.pub = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        self.pub_b64 = base64.b64encode(self.pub).decode()
        self.device_id = device_id_for(self.pub)
        self.fingerprint = fingerprint(self.pub)
        self.cert_pem = cert_pem
        self.cert_der = x509.load_pem_x509_certificate(cert_pem).public_bytes(serialization.Encoding.DER)
        self.cert_sha256 = hashlib.sha256(self.cert_der).hexdigest()
        self.key_path, self.cert_path = key_path, cert_path

    def sign(self, data: bytes) -> bytes:
        return self.key.sign(data)

    @classmethod
    def load_or_create(cls, directory: Path) -> "Identity":
        directory.mkdir(parents=True, exist_ok=True)
        key_path, cert_path = directory / "device.key", directory / "device.crt"
        if key_path.exists() and cert_path.exists():
            key = serialization.load_pem_private_key(key_path.read_bytes(), password=None)
            assert isinstance(key, Ed25519PrivateKey), "device.key is not Ed25519"
            return cls(key, cert_path.read_bytes(), key_path, cert_path)
        key = Ed25519PrivateKey.generate()
        key_path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        _owner_only(key_path)
        pub = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, device_id_for(pub))])
        now = dt.datetime.now(dt.timezone.utc)
        cert = (
            x509.CertificateBuilder()
            .subject_name(name)
            .issuer_name(name)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - dt.timedelta(days=1))
            .not_valid_after(now + dt.timedelta(days=3650))
            .sign(key, None)
        )
        pem = cert.public_bytes(serialization.Encoding.PEM)
        cert_path.write_bytes(pem)
        return cls(key, pem, key_path, cert_path)

    @staticmethod
    def regenerate(directory: Path) -> "Identity":
        for f in ("device.key", "device.crt"):
            (directory / f).unlink(missing_ok=True)
        return Identity.load_or_create(directory)
