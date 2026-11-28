/** Opening a DM from social surfaces (story replies, "Message seller") with the same guards as the DM route. */
import type { Env } from "../lib/types";
import { insertMessage, toApiMessage } from "../db/queries";
import { publishToRoom } from "../do/publish";
import { allows, getPrivacy, isBlocked, relationship } from "./graph";

export async function openDirect(env: Env, me: string, other: string): Promise<{ id: string } | { error: string; status: 403 | 404 }> {
  if (me === other) return { error: "cannot_message_self", status: 403 };
  const db = env.DB;
  const rel = await relationship(db, me, other);
  if (isBlocked(rel)) return { error: "not_found", status: 404 };
  const key = [me, other].sort().join(":");
  const existing = await db.prepare("SELECT id FROM conversations WHERE direct_key = ?").bind(key).first<{ id: string }>();
  if (existing) return { id: existing.id };
  if (!allows((await getPrivacy(db, other)).who_can_message, rel)) return { error: "not_allowed_by_privacy", status: 403 };
  const id = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db.prepare("INSERT INTO conversations (id, kind, direct_key, created_by, created_at) VALUES (?, 'DIRECT', ?, ?, ?)").bind(id, key, me, now),
    db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'OWNER', ?)").bind(id, me, now),
    db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'MEMBER', ?)").bind(id, other, now),
  ]);
  return { id };
}

/** Send a message into a conversation through the normal idempotent path + realtime fan-out. */
export async function sendSystemCard(env: Env, conversationId: string, senderId: string, content: string, metadata: Record<string, unknown>) {
  const { row, inserted } = await insertMessage(env.DB, {
    id: crypto.randomUUID(),
    conversation_id: conversationId,
    sender_id: senderId,
    content,
    content_type: "TEXT",
    client_timestamp: Date.now(),
    transport: "CLOUD",
    reply_to_id: null,
    metadata,
  });
  const message = toApiMessage(row);
  if (inserted) await publishToRoom(env, conversationId, { type: "message", message });
  return message;
}
