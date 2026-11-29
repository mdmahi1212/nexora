"""Shared models. Message mirrors shared/message.ts — keep in sync."""
from __future__ import annotations

import time
import uuid
from enum import Enum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

PROTOCOL_VERSION = 1


def now_ms() -> int:
    return int(time.time() * 1000)


ContentType = Literal["TEXT", "IMAGE", "FILE", "STICKER", "SYSTEM"]
Transport = Literal["LOCAL", "CLOUD"]
DeliveryStatus = Literal["PENDING", "SENDING", "SENT_TO_GATEWAY", "PERSISTED", "DELIVERED", "READ", "FAILED"]
SyncStatus = Literal["NOT_REQUIRED", "PENDING_SYNC", "SYNCING", "SYNCED", "SYNC_FAILED"]

DELIVERY_ORDER = ["PENDING", "SENDING", "SENT_TO_GATEWAY", "PERSISTED", "DELIVERED", "READ"]


class Message(BaseModel):
    id: str
    conversation_id: str
    sender_id: str
    content: str
    content_type: ContentType = "TEXT"
    created_at: int
    client_timestamp: int | None = None
    transport: Transport = "LOCAL"
    delivery_status: DeliveryStatus = "PERSISTED"
    sync_status: SyncStatus = "NOT_REQUIRED"
    reply_to_id: str | None = None
    metadata: dict[str, Any] | None = None


class OutgoingMessage(BaseModel):
    """What a client may send. sender_id is never accepted from the client."""

    model_config = ConfigDict(extra="ignore")
    id: uuid.UUID
    conversation_id: str = Field(min_length=1, max_length=64)
    content: str = Field(min_length=1, max_length=10_000)
    content_type: Literal["TEXT", "IMAGE", "FILE", "STICKER"] = "TEXT"
    client_timestamp: int = Field(ge=0)
    reply_to_id: str | None = None
    metadata: dict[str, Any] | None = None


class FrameType(str, Enum):
    HELLO = "HELLO"
    LIVE = "LIVE"  # gateway↔gateway live channel (calls signalling, games, waves) — never stored
    AUTH = "AUTH"
    CHAT_SEND = "CHAT_SEND"
    CHAT_DELIVER = "CHAT_DELIVER"
    CHAT_ACK = "CHAT_ACK"
    CHAT_ERROR = "CHAT_ERROR"
    FILE_START = "FILE_START"
    FILE_CHUNK = "FILE_CHUNK"
    FILE_ACK = "FILE_ACK"
    FILE_COMPLETE = "FILE_COMPLETE"
    FILE_CANCEL = "FILE_CANCEL"
    PING = "PING"
    PONG = "PONG"
    DEVICE_JOIN = "DEVICE_JOIN"
    DEVICE_LEAVE = "DEVICE_LEAVE"
    SYNC_REQUEST = "SYNC_REQUEST"
    SYNC_RESPONSE = "SYNC_RESPONSE"
    # Network Lab speed duel (only sent to nodes that announce the "speed" capability in HELLO)
    SPEED_START = "SPEED_START"
    SPEED_DATA = "SPEED_DATA"
    SPEED_END = "SPEED_END"
    SPEED_DONE = "SPEED_DONE"


class FrameHeader(BaseModel):
    model_config = ConfigDict(extra="forbid")

    protocol_version: int = PROTOCOL_VERSION
    message_id: str = Field(default_factory=lambda: str(uuid.uuid4()), max_length=64)
    type: FrameType
    sender_id: str | None = Field(default=None, max_length=64)
    recipient_id: str | None = Field(default=None, max_length=64)
    conversation_id: str | None = Field(default=None, max_length=64)
    timestamp: int = Field(default_factory=now_ms)
    payload_length: int = Field(default=0, ge=0)
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("protocol_version")
    @classmethod
    def _version(cls, v: int) -> int:
        if v != PROTOCOL_VERSION:
            raise ValueError(f"unsupported protocol_version {v}")
        return v
