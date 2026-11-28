"""Minimal pydantic_settings: env vars + .env file with a prefix (Android build)."""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any

from pydantic import BaseModel


def SettingsConfigDict(**kw: Any) -> dict:  # noqa: N802
    return dict(kw)


def _read_env_file(path: str) -> dict[str, str]:
    out: dict[str, str] = {}
    p = Path(path)
    if not p.is_file():
        return out
    for line in p.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
            v = v[1:-1]
        out[k.strip()] = v
    return out


class BaseSettings(BaseModel):
    def __init__(self, **values: Any):
        cls = type(self)
        cls._resolve()
        cfg = cls.model_config
        prefix = cfg.get("env_prefix", "").upper()
        src = {k.upper(): v for k, v in _read_env_file(cfg["env_file"]).items()} if cfg.get("env_file") else {}
        src.update({k.upper(): v for k, v in os.environ.items()})
        data = {}
        for name in cls.__fields__:
            key = (prefix + name).upper()
            if key in src:
                data[name] = src[key]
        data.update(values)
        super().__init__(**data)
