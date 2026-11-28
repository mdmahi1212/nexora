export async function isMember(db: D1Database, conversationId: string, userId: string): Promise<boolean> {
  // A DIRECT conversation is closed to both sides while either has blocked the other (social §5.1).
  const r = await db
    .prepare(
      `SELECT 1 FROM conversation_members m JOIN conversations c ON c.id = m.conversation_id
        WHERE m.conversation_id = ? AND m.user_id = ?
          AND NOT (c.kind = 'DIRECT' AND EXISTS (
            SELECT 1 FROM conversation_members o JOIN blocked_users b
              ON (b.blocker_id = m.user_id AND b.blocked_id = o.user_id) OR (b.blocker_id = o.user_id AND b.blocked_id = m.user_id)
            WHERE o.conversation_id = c.id AND o.user_id <> m.user_id))`,
    )
    .bind(conversationId, userId)
    .first();
  return !!r;
}

export async function memberRole(db: D1Database, conversationId: string, userId: string): Promise<string | null> {
  const r = await db
    .prepare("SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?")
    .bind(conversationId, userId)
    .first<{ role: string }>();
  return r?.role ?? null;
}

export interface MessageRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  content: string;
  content_type: string;
  created_at: number;
  client_timestamp: number | null;
  transport: string;
  reply_to_id: string | null;
  metadata: string | null;
  received_at?: number;
}

export interface InsertMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  content: string;
  content_type: string;
  client_timestamp: number | null;
  transport: "LOCAL" | "CLOUD";
  reply_to_id: string | null;
  metadata: Record<string, unknown> | null;
  created_at?: number;
}

/** Idempotent insert. Returns the stored row and whether it was newly inserted. */
export async function insertMessage(db: D1Database, m: InsertMessage): Promise<{ row: MessageRow; inserted: boolean }> {
  const created = m.created_at ?? Date.now();
  const res = await db
    .prepare(
      `INSERT INTO messages (id, conversation_id, sender_id, content, content_type, created_at, client_timestamp, transport, reply_to_id, metadata, received_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
    )
    .bind(
      m.id,
      m.conversation_id,
      m.sender_id,
      m.content,
      m.content_type,
      created,
      m.client_timestamp,
      m.transport,
      m.reply_to_id,
      m.metadata ? JSON.stringify(m.metadata) : null,
      Date.now(),
    )
    .run();
  const inserted = (res.meta.changes ?? 0) > 0;
  if (inserted) {
    await db.prepare("UPDATE conversations SET last_message_at = MAX(COALESCE(last_message_at, 0), ?) WHERE id = ?").bind(created, m.conversation_id).run();
  }
  const row = await db.prepare("SELECT * FROM messages WHERE id = ?").bind(m.id).first<MessageRow>();
  return { row: row!, inserted };
}

/** Convert a DB row to the shared Message shape. Delivery status derived from receipts of other members. */
export function toApiMessage(row: MessageRow, receiptStatus?: string | null, reactions?: string | null) {
  return {
    ...row,
    metadata: row.metadata ? JSON.parse(row.metadata) : null,
    reactions: reactions ? (JSON.parse(reactions) as { emoji: string; user_id: string }[]) : [],
    delivery_status: receiptStatus ?? "PERSISTED",
    sync_status: row.transport === "LOCAL" ? "SYNCED" : "NOT_REQUIRED",
  };
}
