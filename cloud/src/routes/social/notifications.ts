import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../lib/types";
import { parseBody, isResponse } from "../../lib/validate";
import { Q, decodeCursor, encodeCursor, pageLimit } from "../../social/sql";
import { blockedBetween } from "../../social/visibility";
import { briefUsers } from "../../social/hydrate";
import { signJwt } from "../../auth/crypto";

export const notifications = new Hono<AppEnv>();
export const inbox = new Hono<AppEnv>();

/** Rows whose actor is now blocked (either direction) are never shown. */
const visibleRows = (q: Q, me: string) => `n.user_id = ${q.p(me)} AND (n.actor_id IS NULL OR NOT ${blockedBetween(q, me, "n.actor_id")})`;

/**
 * Grouped list: rows sharing a group_key (e.g. post_reaction:<postId>) collapse into one item
 * ("Mina and 4 others reacted to your post"). Cursor = (latest time, group).
 */
notifications.get("/", async (c) => {
  const me = c.get("user").id;
  const limit = pageLimit(c.req.query("limit"), 20);
  const cur = decodeCursor<{ t: number; g: string }>(c.req.query("cursor"));
  const q = new Q();
  const sql = `SELECT COALESCE(n.group_key, n.id) AS g, MAX(n.created_at) AS t, COUNT(*) AS n, SUM(n.read_at IS NULL) AS unread,
      MAX(n.type) AS type, MAX(n.target_type) AS target_type, MAX(n.target_id) AS target_id, MAX(n.data) AS data,
      json_group_array(n.actor_id) AS actors
    FROM (SELECT * FROM notifications n WHERE ${visibleRows(q, me)} ORDER BY n.created_at DESC) n
    GROUP BY g
    ${cur ? `HAVING (MAX(n.created_at), g) < (${q.p(cur.t)}, ${q.p(cur.g)})` : ""}
    ORDER BY t DESC, g DESC LIMIT ${q.p(limit)}`;
  const rows = (await c.env.DB.prepare(sql).bind(...q.binds).all<{ g: string; t: number; n: number; unread: number; type: string; target_type: string | null; target_id: string | null; data: string | null; actors: string }>()).results;
  const actorLists = rows.map((r) => [...new Set((JSON.parse(r.actors) as (string | null)[]).filter(Boolean) as string[])]);
  const users = await briefUsers(c.env, actorLists.flatMap((a) => a.slice(0, 3)));
  const last = rows[rows.length - 1];
  return c.json({
    items: rows.map((r, i) => ({
      id: r.g,
      type: r.type,
      count: r.n,
      actors: actorLists[i].slice(0, 3).map((id) => users.get(id)).filter(Boolean),
      actor_count: actorLists[i].length,
      target_type: r.target_type,
      target_id: r.target_id,
      data: r.data ? JSON.parse(r.data) : null,
      unread: r.unread > 0,
      created_at: r.t,
    })),
    nextCursor: rows.length === limit && last ? encodeCursor({ t: last.t, g: last.g }) : null,
  });
});

notifications.get("/unread-count", async (c) => {
  const me = c.get("user").id;
  const q = new Q();
  const r = await c.env.DB.prepare(`SELECT COUNT(DISTINCT COALESCE(n.group_key, n.id)) AS count FROM notifications n WHERE ${visibleRows(q, me)} AND n.read_at IS NULL`)
    .bind(...q.binds)
    .first<{ count: number }>();
  return c.json({ count: r?.count ?? 0 });
});

notifications.post("/read", async (c) => {
  const body = await parseBody(c, z.union([z.object({ all: z.literal(true) }), z.object({ ids: z.array(z.string().max(200)).min(1).max(100) })]));
  if (isResponse(body)) return body;
  const me = c.get("user").id;
  const now = Date.now();
  if ("all" in body) {
    await c.env.DB.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL").bind(now, me).run();
  } else {
    const q = new Q();
    // ids are group ids: either a group_key or a single notification id
    await c.env.DB.prepare(`UPDATE notifications SET read_at = ${q.p(now)} WHERE user_id = ${q.p(me)} AND read_at IS NULL AND (group_key IN ${q.list(body.ids)} OR id IN ${q.list(body.ids)})`)
      .bind(...q.binds)
      .run();
  }
  return c.json({ ok: true });
});

/** Short-lived ticket for the inbox WebSocket (same pattern as conversation rooms). */
inbox.post("/ticket", async (c) => {
  const u = c.get("user");
  const ticket = await signJwt({ sub: u.id, username: u.username, typ: "ws", cid: `inbox:${u.id}` }, c.env.JWT_SECRET, 60);
  return c.json({ ticket, expires_in: 60 });
});
