// Shared message model. Mirrored in gateway/app/models.py — keep in sync.

export const CONTENT_TYPES = ["TEXT", "IMAGE", "FILE", "STICKER", "SYSTEM"] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

export const TRANSPORTS = ["LOCAL", "CLOUD"] as const;
export type Transport = (typeof TRANSPORTS)[number];

export const DELIVERY_STATUSES = [
  "PENDING",
  "SENDING",
  "SENT_TO_GATEWAY",
  "PERSISTED",
  "DELIVERED",
  "READ",
  "FAILED",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export const SYNC_STATUSES = ["NOT_REQUIRED", "PENDING_SYNC", "SYNCING", "SYNCED", "SYNC_FAILED"] as const;
export type SyncStatus = (typeof SYNC_STATUSES)[number];

export interface Message {
  id: string; // client-generated UUIDv4
  conversation_id: string;
  sender_id: string;
  content: string;
  content_type: ContentType;
  created_at: number; // ms epoch, server time when persisted
  client_timestamp: number; // ms epoch, client time when composed
  transport: Transport;
  delivery_status: DeliveryStatus;
  sync_status: SyncStatus;
  reply_to_id: string | null;
  metadata: Record<string, unknown> | null;
}

/** Fields a client sends when composing. sender_id is NEVER trusted from the client. */
export interface OutgoingMessage {
  id: string;
  conversation_id: string;
  content: string;
  content_type: ContentType;
  client_timestamp: number;
  reply_to_id?: string | null;
  metadata?: Record<string, unknown> | null;
}
