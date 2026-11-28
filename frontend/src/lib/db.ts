import Dexie, { type Table } from "dexie";
import type { Message } from "@shared/message";

/** Small key/value store for session secrets (refresh token, local session token). Never localStorage. */
interface KV {
  key: string;
  value: unknown;
}

export interface CachedMessage extends Message {
  route: "CLOUD" | "LOCAL";
}

/** Messages that could not be sent on any route. Flushed by NetworkManager when a route comes back. */
export interface OutboxItem {
  id: string;
  conversation_id: string;
  content: string;
  content_type: "TEXT" | "IMAGE" | "FILE" | "STICKER";
  client_timestamp: number;
  metadata?: Record<string, unknown> | null;
  queued_at: number;
  attempts: number;
}

class NexoraDB extends Dexie {
  kv!: Table<KV, string>;
  messages!: Table<CachedMessage, string>;
  outbox!: Table<OutboxItem, string>;

  constructor() {
    super("nexora");
    this.version(1).stores({
      kv: "key",
      messages: "id, conversation_id, [conversation_id+created_at], sync_status",
    });
    this.version(2).stores({ outbox: "id, conversation_id, queued_at" });
  }
}

export const db = new NexoraDB();

export async function kvGet<T>(key: string): Promise<T | undefined> {
  return (await db.kv.get(key))?.value as T | undefined;
}
export async function kvSet(key: string, value: unknown) {
  await db.kv.put({ key, value });
}
export async function kvDel(key: string) {
  await db.kv.delete(key);
}
