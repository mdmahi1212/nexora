import { Hono } from "hono";
import type { AppEnv } from "../lib/types";

export const users = new Hono<AppEnv>();

users.get("/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  if (q.length < 1 || q.length > 32) return c.json({ users: [] });
  const like = q.replace(/[%_\\]/g, (m) => "\\" + m) + "%";
  const rs = await c.env.DB.prepare(
    `SELECT id, username, display_name, avatar_url FROM users
      WHERE (username LIKE ?1 ESCAPE '\\' OR display_name LIKE ?1 ESCAPE '\\') AND id != ?2
        AND NOT EXISTS (SELECT 1 FROM blocked_users b WHERE (b.blocker_id = ?2 AND b.blocked_id = users.id) OR (b.blocker_id = users.id AND b.blocked_id = ?2))
      ORDER BY username LIMIT 20`,
  )
    .bind(like, c.get("user").id)
    .all();
  return c.json({ users: rs.results });
});

// PATCH /me lives in routes/social/people.ts (profile fields + avatar/cover media).
