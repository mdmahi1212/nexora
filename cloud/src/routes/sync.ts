import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../lib/types";
import { parseBody, isResponse } from "../lib/validate";
import { insertMessage, toApiMessage, type MessageRow } from "../db/queries";
import { publishToRoom } from "../do/publish";

/**
 * Offline sync. Gateways push messages that were sent over the LAN while the cloud was unreachable.
 * Every insert is idempotent (messages.id PRIMARY KEY + ON CONFLICT DO NOTHING), so the same id
 * arriving via LOCAL and CLOUD results in exactly one row.
 */
export const sync = new Hono<AppEnv>();

const pushItem = z.object({
  id: z.string().uuid(),
  conversation_id: z.string().min(1).max(64),
  content: z.string().min(1).max(10_000),
  content_type: z.enum(["TEXT", "IMAGE", "FILE", "STICKER"]).default("TEXT"),
  created_at: z.number().int().nonnegative(),
  client_timestamp: z.number().int().nonnegative().nullable().optional(),
  reply_to_id: z.string().uuid().nullable().optional(),
  metadata: z.record(z.unknown()).nullable().optional(),
});
const pushSchema = z.object({ messages: z.array(pushItem).min(1).max(100) });

sync.post("/push", async (c) => {
  const user = c.get("user");
  const body = await parseBody(c, pushSchema);
  if (isResponse(body)) return body;

  const convIds = [...new Set(body.messages.map((m) => m.conversation_id))];
  const memberRows = await c.env.DB.prepare(
    `SELECT conversation_id FROM conversation_members WHERE user_id = ? AND conversation_id IN (${convIds.map(() => "?").join(",")})`,
  )
    .bind(user.id, ...convIds)
    .all<{ conversation_id: string }>();
  const allowed = new Set(memberRows.results.map((r) => r.conversation_id));
  const now = Date.now();

  const results: { id: string; status: "inserted" | "duplicate" | "forbidden" | "conflict" }[] = [];
  for (const m of body.messages) {
    if (!allowed.has(m.conversation_id)) {
      results.push({ id: m.id, status: "forbidden" });
      continue;
    }
    const { row, inserted } = await insertMessage(c.env.DB, {
      id: m.id,
      conversation_id: m.conversation_id,
      sender_id: user.id, // bound to the token: a gateway can only sync the token owner's messages
      content: m.content,
      content_type: m.content_type ?? "TEXT",
      client_timestamp: m.client_timestamp ?? null,
      transport: "LOCAL",
      reply_to_id: m.reply_to_id ?? null,
      metadata: m.metadata ?? null,
      created_at: Math.min(m.created_at, now + 5 * 60_000),
    });
    if (row.sender_id !== user.id || row.conversation_id !== m.conversation_id) {
      results.push({ id: m.id, status: "conflict" });
      continue;
    }
    results.push({ id: m.id, status: inserted ? "inserted" : "duplicate" });
    if (inserted) c.executionCtx.waitUntil(publishToRoom(c.env, m.conversation_id, { type: "message", message: toApiMessage(row) }));
  }
  return c.json({ results });
});

sync.get("/pull", async (c) => {
  const user = c.get("user");
  const since = Math.max(0, Number(c.req.query("since") ?? 0) || 0);
  const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 200) || 200, 1), 500);
  const deviceId = (c.req.query("device_id") ?? "").slice(0, 64);
  const rs = await c.env.DB.prepare(
    `SELECT m.* FROM messages m JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = ?
      WHERE m.received_at >= ? ORDER BY m.received_at ASC LIMIT ?`,
  )
    .bind(user.id, since, limit)
    .all<MessageRow>();
  const msgs = rs.results.map((r) => toApiMessage(r));
  const cursor = rs.results.length ? rs.results[rs.results.length - 1].received_at ?? since : since;
  if (deviceId) {
    await c.env.DB.prepare(
      `INSERT INTO sync_cursors (user_id, device_id, cursor, updated_at) VALUES (?,?,?,?)
       ON CONFLICT(user_id, device_id) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`,
    )
      .bind(user.id, deviceId, cursor, Date.now())
      .run();
  }
  return c.json({ messages: msgs, cursor, has_more: rs.results.length === limit });
});
