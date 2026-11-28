import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../lib/types";
import { parseBody, isResponse } from "../lib/validate";
import { isMember, memberRole, insertMessage, toApiMessage, type MessageRow } from "../db/queries";
import { signJwt } from "../auth/crypto";
import { publishToRoom } from "../do/publish";
import { allows, getPrivacy, isBlocked, relationship } from "../social/graph";

export const conversations = new Hono<AppEnv>();

const createSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("DIRECT"), user_id: z.string().uuid() }),
  z.object({
    kind: z.literal("GROUP"),
    title: z.string().trim().min(1).max(64),
    member_ids: z.array(z.string().uuid()).min(1).max(50),
  }),
]);

conversations.post("/", async (c) => {
  const body = await parseBody(c, createSchema);
  if (isResponse(body)) return body;
  const me = c.get("user").id;
  const now = Date.now();
  const db = c.env.DB;

  if (body.kind === "DIRECT") {
    if (body.user_id === me) return c.json({ error: "cannot_chat_with_self" }, 400);
    const other = await db.prepare("SELECT id FROM users WHERE id = ?").bind(body.user_id).first();
    if (!other) return c.json({ error: "user_not_found" }, 404);
    // Social guard (the one allowed touch to DM creation): blocks and the target's who_can_message.
    const rel = await relationship(db, me, body.user_id);
    if (isBlocked(rel)) return c.json({ error: "user_not_found" }, 404);
    const key = [me, body.user_id].sort().join(":");
    const existing = await db.prepare("SELECT id FROM conversations WHERE direct_key = ?").bind(key).first<{ id: string }>();
    if (existing) return c.json({ conversation: await loadConversation(db, existing.id, me) });
    if (!allows((await getPrivacy(db, body.user_id)).who_can_message, rel)) return c.json({ error: "not_allowed_by_privacy" }, 403);
    const id = crypto.randomUUID();
    await db.batch([
      db.prepare("INSERT INTO conversations (id, kind, direct_key, created_by, created_at) VALUES (?, 'DIRECT', ?, ?, ?)").bind(id, key, me, now),
      db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'OWNER', ?)").bind(id, me, now),
      db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'MEMBER', ?)").bind(id, body.user_id, now),
    ]);
    return c.json({ conversation: await loadConversation(db, id, me) }, 201);
  }

  const ids = [...new Set(body.member_ids.filter((x) => x !== me))];
  const found = await db
    .prepare(`SELECT id FROM users WHERE id IN (${ids.map(() => "?").join(",")})`)
    .bind(...ids)
    .all<{ id: string }>();
  if (found.results.length !== ids.length) return c.json({ error: "user_not_found" }, 404);
  const id = crypto.randomUUID();
  await db.batch([
    db.prepare("INSERT INTO conversations (id, kind, title, created_by, created_at) VALUES (?, 'GROUP', ?, ?, ?)").bind(id, body.title, me, now),
    db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'OWNER', ?)").bind(id, me, now),
    ...ids.map((uid) =>
      db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'MEMBER', ?)").bind(id, uid, now),
    ),
  ]);
  return c.json({ conversation: await loadConversation(db, id, me) }, 201);
});

async function loadConversation(db: D1Database, id: string, me: string) {
  const conv = await db.prepare("SELECT * FROM conversations WHERE id = ?").bind(id).first<Record<string, unknown>>();
  const members = await db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.avatar_url, m.role FROM conversation_members m
         JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ?`,
    )
    .bind(id)
    .all();
  const last = await db
    .prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1")
    .bind(id)
    .first<MessageRow>();
  return { ...conv, members: members.results, last_message: last ? toApiMessage(last) : null, me };
}

conversations.get("/", async (c) => {
  const me = c.get("user").id;
  const rs = await c.env.DB.prepare(
    `SELECT c.id FROM conversations c JOIN conversation_members m ON m.conversation_id = c.id
      WHERE m.user_id = ? ORDER BY COALESCE(c.last_message_at, c.created_at) DESC LIMIT 100`,
  )
    .bind(me)
    .all<{ id: string }>();
  const list = await Promise.all(rs.results.map((r) => loadConversation(c.env.DB, r.id, me)));
  return c.json({ conversations: list });
});

const addMembersSchema = z.object({ user_ids: z.array(z.string().uuid()).min(1).max(50) });

conversations.post("/:id/members", async (c) => {
  const id = c.req.param("id");
  const me = c.get("user").id;
  const role = await memberRole(c.env.DB, id, me);
  if (!role) return c.json({ error: "forbidden" }, 403);
  const conv = await c.env.DB.prepare("SELECT kind FROM conversations WHERE id = ?").bind(id).first<{ kind: string }>();
  if (conv?.kind !== "GROUP") return c.json({ error: "not_a_group" }, 400);
  if (role !== "OWNER" && role !== "ADMIN") return c.json({ error: "forbidden_role" }, 403);
  const body = await parseBody(c, addMembersSchema);
  if (isResponse(body)) return body;
  const now = Date.now();
  await c.env.DB.batch(
    body.user_ids.map((uid) =>
      c.env.DB.prepare(
        `INSERT INTO conversation_members (conversation_id, user_id, role, joined_at)
         SELECT ?, id, 'MEMBER', ? FROM users WHERE id = ? ON CONFLICT DO NOTHING`,
      ).bind(id, now, uid),
    ),
  );
  return c.json({ conversation: await loadConversation(c.env.DB, id, me) });
});

conversations.get("/:id/messages", async (c) => {
  const id = c.req.param("id");
  const me = c.get("user").id;
  if (!(await isMember(c.env.DB, id, me))) return c.json({ error: "forbidden" }, 403);
  const before = Number(c.req.query("before") ?? Number.MAX_SAFE_INTEGER);
  const limit = Math.min(Math.max(Number(c.req.query("limit") ?? 50), 1), 100);
  const rs = await c.env.DB.prepare(
    `SELECT m.*,
       (SELECT CASE WHEN SUM(r.status = 'READ') > 0 THEN 'READ' WHEN COUNT(*) > 0 THEN 'DELIVERED' END
          FROM message_receipts r WHERE r.message_id = m.id AND r.user_id != m.sender_id) AS receipt_status,
       (SELECT json_group_array(json_object('emoji', x.emoji, 'user_id', x.user_id)) FROM message_reactions x WHERE x.message_id = m.id) AS reactions
       FROM messages m WHERE m.conversation_id = ? AND m.created_at < ?
       ORDER BY m.created_at DESC LIMIT ?`,
  )
    .bind(id, Number.isFinite(before) ? before : Number.MAX_SAFE_INTEGER, limit)
    .all<MessageRow & { receipt_status: string | null; reactions: string | null }>();
  const msgs = rs.results.reverse().map(({ receipt_status, reactions, ...row }) => toApiMessage(row, receipt_status, reactions));
  return c.json({ messages: msgs, has_more: rs.results.length === limit });
});

export const sendSchema = z.object({
  id: z.string().uuid(),
  content: z.string().min(1).max(10_000),
  content_type: z.enum(["TEXT", "IMAGE", "FILE", "STICKER"]).default("TEXT"),
  client_timestamp: z.number().int().nonnegative(),
  reply_to_id: z.string().uuid().nullable().optional(),
  metadata: z.record(z.unknown()).nullable().optional(),
});

conversations.post("/:id/messages", async (c) => {
  const id = c.req.param("id");
  const user = c.get("user");
  if (!(await isMember(c.env.DB, id, user.id))) return c.json({ error: "forbidden" }, 403);
  const body = await parseBody(c, sendSchema);
  if (isResponse(body)) return body;
  const { row, inserted } = await insertMessage(c.env.DB, {
    id: body.id,
    conversation_id: id,
    sender_id: user.id, // bound from token, never from body
    content: body.content,
    content_type: body.content_type ?? "TEXT",
    client_timestamp: body.client_timestamp,
    transport: "CLOUD",
    reply_to_id: body.reply_to_id ?? null,
    metadata: body.metadata ?? null,
  });
  if (row.sender_id !== user.id || row.conversation_id !== id) return c.json({ error: "id_conflict" }, 409);
  const message = toApiMessage(row);
  if (inserted) c.executionCtx.waitUntil(publishToRoom(c.env, id, { type: "message", message }));
  return c.json({ message, duplicate: !inserted }, inserted ? 201 : 200);
});

/** Short-lived (60 s) ticket for opening the realtime WebSocket. Membership checked here AND on upgrade. */
conversations.post("/:id/ws-ticket", async (c) => {
  const id = c.req.param("id");
  const user = c.get("user");
  if (!(await isMember(c.env.DB, id, user.id))) return c.json({ error: "forbidden" }, 403);
  const ticket = await signJwt({ sub: user.id, username: user.username, typ: "ws", cid: id }, c.env.JWT_SECRET, 60);
  return c.json({ ticket, expires_in: 60 });
});
