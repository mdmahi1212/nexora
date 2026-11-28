import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../lib/types";
import { parseBody, isResponse } from "../lib/validate";
import { isMember } from "../db/queries";
import { publishToRoom } from "../do/publish";

export const messages = new Hono<AppEnv>();

async function loadMessageForMember(db: D1Database, messageId: string, userId: string) {
  const m = await db.prepare("SELECT id, conversation_id, sender_id FROM messages WHERE id = ?").bind(messageId).first<{
    id: string;
    conversation_id: string;
    sender_id: string;
  }>();
  if (!m) return null;
  return (await isMember(db, m.conversation_id, userId)) ? m : null;
}

const reactionSchema = z.object({ emoji: z.string().min(1).max(16), remove: z.boolean().optional() });

messages.post("/:id/reactions", async (c) => {
  const user = c.get("user");
  const m = await loadMessageForMember(c.env.DB, c.req.param("id"), user.id);
  if (!m) return c.json({ error: "forbidden" }, 403);
  const body = await parseBody(c, reactionSchema);
  if (isResponse(body)) return body;
  if (body.remove) {
    await c.env.DB.prepare("DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?")
      .bind(m.id, user.id, body.emoji)
      .run();
  } else {
    await c.env.DB.prepare(
      "INSERT INTO message_reactions (message_id, user_id, emoji, created_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING",
    )
      .bind(m.id, user.id, body.emoji, Date.now())
      .run();
  }
  c.executionCtx.waitUntil(
    publishToRoom(c.env, m.conversation_id, {
      type: "reaction",
      message_id: m.id,
      user_id: user.id,
      emoji: body.emoji,
      removed: !!body.remove,
    }),
  );
  return c.json({ ok: true });
});

const readSchema = z.object({ status: z.enum(["DELIVERED", "READ"]).default("READ") });

messages.post("/:id/read", async (c) => {
  const user = c.get("user");
  const m = await loadMessageForMember(c.env.DB, c.req.param("id"), user.id);
  if (!m) return c.json({ error: "forbidden" }, 403);
  const body = await parseBody(c, readSchema);
  if (isResponse(body)) return body;
  if (m.sender_id === user.id) return c.json({ ok: true });
  // Never downgrade READ to DELIVERED.
  await c.env.DB.prepare(
    `INSERT INTO message_receipts (message_id, user_id, status, at) VALUES (?,?,?,?)
     ON CONFLICT(message_id, user_id) DO UPDATE SET status = CASE WHEN message_receipts.status = 'READ' THEN 'READ' ELSE excluded.status END, at = excluded.at`,
  )
    .bind(m.id, user.id, body.status, Date.now())
    .run();
  c.executionCtx.waitUntil(
    publishToRoom(c.env, m.conversation_id, { type: "receipt", message_id: m.id, user_id: user.id, status: body.status }),
  );
  return c.json({ ok: true });
});
