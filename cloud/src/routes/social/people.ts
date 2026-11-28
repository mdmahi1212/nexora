import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../lib/types";
import { parseBody, isResponse } from "../../lib/validate";
import { Q, decodeCursor, encodeCursor, pageLimit } from "../../social/sql";
import { DEFAULT_PRIVACY, allows, getPrivacy, isBlocked, pair, relationship, type Relationship } from "../../social/graph";
import { profileVisibleSql, visibleTo, blockedBetween } from "../../social/visibility";
import { briefUsers, hydratePosts, type PostRow } from "../../social/hydrate";
import { signedMediaUrl } from "../../social/media";
import { limited } from "../../social/limits";
import { notify } from "../../social/notify";

export const people = new Hono<AppEnv>();

const AUD = z.enum(["everyone", "followers", "friends", "nobody"]);
const uuid = z.string().uuid();

async function userByUsername(db: D1Database, username: string) {
  return db
    .prepare("SELECT id, username, display_name, bio, website, interests, verified, avatar_media_id, cover_media_id, created_at FROM users WHERE username = ?")
    .bind(username)
    .first<{ id: string; username: string; display_name: string; bio: string; website: string | null; interests: string; verified: number; avatar_media_id: string | null; cover_media_id: string | null; created_at: number }>();
}

function canSeeProfileContent(profileVisibility: string, r: Relationship) {
  return allows(profileVisibility as never, r);
}

// ---------------------------------------------------------------- me & privacy (before /:username)
const patchMe = z.object({
  display_name: z.string().trim().min(1).max(64).optional(),
  bio: z.string().max(300).optional(),
  website: z
    .string()
    .url()
    .max(200)
    .refine((u) => u.startsWith("https://"), "must start with https://")
    .nullable()
    .optional(),
  interests: z.array(z.string().trim().toLowerCase().regex(/^[\p{L}\p{N}_]{1,30}$/u)).max(10).optional(),
  avatar_media_id: uuid.nullable().optional(),
  cover_media_id: uuid.nullable().optional(),
});

people.patch("/me", async (c) => {
  const body = await parseBody(c, patchMe);
  if (isResponse(body)) return body;
  const me = c.get("user").id;
  for (const k of ["avatar_media_id", "cover_media_id"] as const) {
    const mid = body[k];
    if (mid) {
      const own = await c.env.DB.prepare("SELECT 1 FROM media WHERE id = ? AND owner_id = ? AND kind = 'image' AND deleted_at IS NULL").bind(mid, me).first();
      if (!own) return c.json({ error: "invalid_media", field: k }, 400);
    }
  }
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined) continue;
    sets.push(`${k} = ?`);
    vals.push(k === "interests" ? JSON.stringify([...new Set(v as string[])]) : v);
  }
  if (sets.length) await c.env.DB.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, me).run();
  const u = await c.env.DB.prepare("SELECT username FROM users WHERE id = ?").bind(me).first<{ username: string }>();
  return c.json({ ok: true, username: u?.username });
});

const privacySchema = z.object({
  profile_visibility: AUD.optional(),
  who_can_follow: AUD.optional(),
  who_can_message: AUD.optional(),
  who_can_comment: AUD.optional(),
  who_can_friend_request: AUD.optional(),
  default_post_audience: z.enum(["public", "followers", "friends", "close_friends", "only_me"]).optional(),
  notification_prefs: z.record(z.boolean()).optional(),
});

people.get("/me/privacy", async (c) => c.json({ privacy: await getPrivacy(c.env.DB, c.get("user").id) }));

people.patch("/me/privacy", async (c) => {
  const body = await parseBody(c, privacySchema);
  if (isResponse(body)) return body;
  const me = c.get("user").id;
  const merged = { ...(await getPrivacy(c.env.DB, me)), ...body };
  await c.env.DB.prepare(
    `INSERT INTO privacy_settings (user_id, profile_visibility, who_can_follow, who_can_message, who_can_comment, default_post_audience, who_can_friend_request, notification_prefs)
     VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET profile_visibility=excluded.profile_visibility, who_can_follow=excluded.who_can_follow,
       who_can_message=excluded.who_can_message, who_can_comment=excluded.who_can_comment, default_post_audience=excluded.default_post_audience,
       who_can_friend_request=excluded.who_can_friend_request, notification_prefs=excluded.notification_prefs`,
  )
    .bind(me, merged.profile_visibility, merged.who_can_follow, merged.who_can_message, merged.who_can_comment, merged.default_post_audience, merged.who_can_friend_request, JSON.stringify(merged.notification_prefs))
    .run();
  return c.json({ privacy: merged });
});

people.get("/me/blocked", async (c) => {
  const rs = await c.env.DB.prepare("SELECT blocked_id FROM blocked_users WHERE blocker_id = ? ORDER BY created_at DESC").bind(c.get("user").id).all<{ blocked_id: string }>();
  const map = await briefUsers(c.env, rs.results.map((r) => r.blocked_id));
  return c.json({ items: [...map.values()], nextCursor: null });
});

// ---------------------------------------------------------------- suggestions (before /:username)
people.get("/suggested", async (c) => {
  const me = c.get("user").id;
  const q = new Q();
  // friends-of-friends + shared communities + shared interests; excluding self, blocked, already followed/friends
  const sql = `
    WITH my_friends AS (SELECT CASE WHEN user_a = ${q.p(me)} THEN user_b ELSE user_a END AS id FROM friendships WHERE user_a = ${q.p(me)} OR user_b = ${q.p(me)}),
    fof AS (SELECT CASE WHEN f.user_a = mf.id THEN f.user_b ELSE f.user_a END AS id, 3 AS w FROM friendships f JOIN my_friends mf ON f.user_a = mf.id OR f.user_b = mf.id),
    comm AS (SELECT cm2.user_id AS id, 2 AS w FROM community_members cm1 JOIN community_members cm2 ON cm1.community_id = cm2.community_id WHERE cm1.user_id = ${q.p(me)}),
    intr AS (SELECT u.id, 1 AS w FROM users u, json_each(u.interests) j WHERE j.value IN (SELECT value FROM json_each((SELECT interests FROM users WHERE id = ${q.p(me)}))))
    SELECT id, SUM(w) AS score, COUNT(*) AS signals FROM (SELECT * FROM fof UNION ALL SELECT * FROM comm UNION ALL SELECT * FROM intr) s
    WHERE id <> ${q.p(me)}
      AND id NOT IN (SELECT followee_id FROM follows WHERE follower_id = ${q.p(me)})
      AND id NOT IN (SELECT id FROM my_friends)
      AND NOT ${blockedBetween(q, me, "s.id")}
    GROUP BY id ORDER BY score DESC, id LIMIT 10`;
  const rs = await c.env.DB.prepare(sql).bind(...q.binds).all<{ id: string; score: number }>();
  const map = await briefUsers(c.env, rs.results.map((r) => r.id));
  return c.json({ items: rs.results.map((r) => map.get(r.id)).filter(Boolean), nextCursor: null });
});

// ---------------------------------------------------------------- follow requests / friend requests (mounted under /api)
export const graph = new Hono<AppEnv>();

graph.get("/follow-requests", async (c) => {
  const rs = await c.env.DB.prepare("SELECT follower_id, created_at FROM follows WHERE followee_id = ? AND status = 'pending' ORDER BY created_at DESC").bind(c.get("user").id).all<{ follower_id: string; created_at: number }>();
  const map = await briefUsers(c.env, rs.results.map((r) => r.follower_id));
  return c.json({ items: rs.results.map((r) => ({ user: map.get(r.follower_id), created_at: r.created_at })), nextCursor: null });
});

graph.post("/follow-requests/:id/:action{accept|reject}", async (c) => {
  const me = c.get("user").id;
  const from = c.req.param("id");
  const row = await c.env.DB.prepare("SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ? AND status = 'pending'").bind(from, me).first();
  if (!row) return c.json({ error: "not_found" }, 404);
  if (c.req.param("action") === "accept") {
    await c.env.DB.prepare("UPDATE follows SET status = 'active' WHERE follower_id = ? AND followee_id = ?").bind(from, me).run();
    c.executionCtx.waitUntil(notify(c.env, { userId: from, type: "new_follower", actorId: me, targetType: "user", targetId: me, data: { accepted: true } }));
  } else await c.env.DB.prepare("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?").bind(from, me).run();
  return c.json({ ok: true });
});

graph.get("/friend-requests", async (c) => {
  const me = c.get("user").id;
  const rs = await c.env.DB.prepare("SELECT id, from_id, to_id, created_at FROM friend_requests WHERE status = 'pending' AND (to_id = ? OR from_id = ?) ORDER BY created_at DESC").bind(me, me).all<{ id: string; from_id: string; to_id: string; created_at: number }>();
  const map = await briefUsers(c.env, rs.results.flatMap((r) => [r.from_id, r.to_id]));
  return c.json({
    incoming: rs.results.filter((r) => r.to_id === me).map((r) => ({ id: r.id, user: map.get(r.from_id), created_at: r.created_at })),
    outgoing: rs.results.filter((r) => r.from_id === me).map((r) => ({ id: r.id, user: map.get(r.to_id), created_at: r.created_at })),
  });
});

async function makeFriends(db: D1Database, a: string, b: string) {
  const [x, y] = pair(a, b);
  await db.batch([
    db.prepare("INSERT INTO friendships (user_a, user_b, created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING").bind(x, y, Date.now()),
    db.prepare("UPDATE friend_requests SET status = 'accepted' WHERE status = 'pending' AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))").bind(a, b, b, a),
  ]);
}

graph.post("/friend-requests", async (c) => {
  const lim = await limited(c, "friend_request");
  if (lim) return lim;
  const body = await parseBody(c, z.object({ user_id: uuid }));
  if (isResponse(body)) return body;
  const me = c.get("user").id;
  const target = body.user_id;
  if (target === me) return c.json({ error: "cannot_friend_self" }, 400);
  const r = await relationship(c.env.DB, me, target);
  if (isBlocked(r)) return c.json({ error: "not_found" }, 404);
  if (r.friends) return c.json({ error: "already_friends" }, 409);
  if (r.friend_request_received) {
    await makeFriends(c.env.DB, me, target); // they already asked → accept
    c.executionCtx.waitUntil(notify(c.env, { userId: target, type: "friend_accepted", actorId: me, targetType: "user", targetId: me }));
    return c.json({ status: "friends" });
  }
  if (r.friend_request_sent) return c.json({ status: "pending", id: r.friend_request_sent });
  const p = await getPrivacy(c.env.DB, target);
  if (!allows(p.who_can_friend_request, r)) return c.json({ error: "not_allowed_by_privacy" }, 403);
  const id = crypto.randomUUID();
  await c.env.DB.prepare(
    `INSERT INTO friend_requests (id, from_id, to_id, status, created_at) VALUES (?,?,?, 'pending', ?)
     ON CONFLICT(from_id, to_id) DO UPDATE SET status = 'pending', created_at = excluded.created_at, id = excluded.id`,
  )
    .bind(id, me, target, Date.now())
    .run();
  c.executionCtx.waitUntil(notify(c.env, { userId: target, type: "friend_request", actorId: me, targetType: "user", targetId: me }));
  return c.json({ status: "pending", id }, 201);
});

graph.post("/friend-requests/:id/:action{accept|reject|cancel}", async (c) => {
  const me = c.get("user").id;
  const fr = await c.env.DB.prepare("SELECT id, from_id, to_id FROM friend_requests WHERE id = ? AND status = 'pending'").bind(c.req.param("id")).first<{ id: string; from_id: string; to_id: string }>();
  if (!fr) return c.json({ error: "not_found" }, 404);
  const action = c.req.param("action");
  if ((action === "cancel" && fr.from_id !== me) || (action !== "cancel" && fr.to_id !== me)) return c.json({ error: "forbidden" }, 403);
  if (action === "accept") {
    await makeFriends(c.env.DB, fr.from_id, fr.to_id);
    c.executionCtx.waitUntil(notify(c.env, { userId: fr.from_id, type: "friend_accepted", actorId: me, targetType: "user", targetId: me }));
  } else await c.env.DB.prepare("UPDATE friend_requests SET status = ? WHERE id = ?").bind(action === "reject" ? "rejected" : "cancelled", fr.id).run();
  return c.json({ ok: true });
});

graph.delete("/friends/:id", async (c) => {
  const [a, b] = pair(c.get("user").id, c.req.param("id"));
  await c.env.DB.prepare("DELETE FROM friendships WHERE user_a = ? AND user_b = ?").bind(a, b).run();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- per-user actions (/api/users/:id/…)
people.post("/:id/follow", async (c) => {
  const lim = await limited(c, "follow");
  if (lim) return lim;
  const me = c.get("user").id;
  const target = c.req.param("id");
  if (target === me) return c.json({ error: "cannot_follow_self" }, 400);
  const exists = await c.env.DB.prepare("SELECT 1 FROM users WHERE id = ?").bind(target).first();
  if (!exists) return c.json({ error: "not_found" }, 404);
  const r = await relationship(c.env.DB, me, target);
  if (isBlocked(r)) return c.json({ error: "not_found" }, 404);
  if (r.following || r.follow_pending) return c.json({ status: r.following ? "active" : "pending" });
  const p = await getPrivacy(c.env.DB, target);
  if (p.who_can_follow === "nobody") return c.json({ error: "not_allowed_by_privacy" }, 403);
  // "everyone" → instant; anything stricter → a follow request the target approves
  const status = p.who_can_follow === "everyone" ? "active" : "pending";
  await c.env.DB.prepare("INSERT INTO follows (follower_id, followee_id, status, created_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING").bind(me, target, status, Date.now()).run();
  c.executionCtx.waitUntil(notify(c.env, { userId: target, type: status === "active" ? "new_follower" : "follow_request", actorId: me, targetType: "user", targetId: me, groupKey: `new_follower:${target}` }));
  return c.json({ status }, 201);
});

people.delete("/:id/follow", async (c) => {
  await c.env.DB.prepare("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?").bind(c.get("user").id, c.req.param("id")).run();
  return c.json({ ok: true });
});

people.post("/:id/block", async (c) => {
  const me = c.get("user").id;
  const t = c.req.param("id");
  if (t === me) return c.json({ error: "cannot_block_self" }, 400);
  if (!(await c.env.DB.prepare("SELECT 1 FROM users WHERE id = ?").bind(t).first())) return c.json({ error: "not_found" }, 404);
  const [a, b] = pair(me, t);
  // Blocking removes follows and friendships in BOTH directions and kills pending requests.
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO blocked_users (blocker_id, blocked_id, created_at) VALUES (?,?,?) ON CONFLICT DO NOTHING").bind(me, t, Date.now()),
    c.env.DB.prepare("DELETE FROM follows WHERE (follower_id = ? AND followee_id = ?) OR (follower_id = ? AND followee_id = ?)").bind(me, t, t, me),
    c.env.DB.prepare("DELETE FROM friendships WHERE user_a = ? AND user_b = ?").bind(a, b),
    c.env.DB.prepare("UPDATE friend_requests SET status = 'cancelled' WHERE status = 'pending' AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))").bind(me, t, t, me),
    c.env.DB.prepare("DELETE FROM close_friends WHERE (owner_id = ? AND friend_id = ?) OR (owner_id = ? AND friend_id = ?)").bind(me, t, t, me),
  ]);
  return c.json({ ok: true });
});

people.delete("/:id/block", async (c) => {
  await c.env.DB.prepare("DELETE FROM blocked_users WHERE blocker_id = ? AND blocked_id = ?").bind(c.get("user").id, c.req.param("id")).run();
  return c.json({ ok: true });
});

// lists: followers / following / friends — gated by the target's profile visibility
people.get("/:id/:list{followers|following|friends}", async (c) => {
  const me = c.get("user").id;
  const target = c.req.param("id");
  const r = await relationship(c.env.DB, me, target);
  if (isBlocked(r)) return c.json({ error: "not_found" }, 404);
  const p = await getPrivacy(c.env.DB, target);
  if (!canSeeProfileContent(p.profile_visibility, r)) return c.json({ error: "private_profile" }, 403);
  const limit = pageLimit(c.req.query("limit"), 30);
  const cur = decodeCursor<{ t: number; id: string }>(c.req.query("cursor"));
  const list = c.req.param("list");
  const q = new Q();
  const base =
    list === "followers"
      ? `SELECT follower_id AS uid, created_at AS t FROM follows WHERE followee_id = ${q.p(target)} AND status = 'active'`
      : list === "following"
        ? `SELECT followee_id AS uid, created_at AS t FROM follows WHERE follower_id = ${q.p(target)} AND status = 'active'`
        : `SELECT CASE WHEN user_a = ${q.p(target)} THEN user_b ELSE user_a END AS uid, created_at AS t FROM friendships WHERE user_a = ${q.p(target)} OR user_b = ${q.p(target)}`;
  const sql = `SELECT * FROM (${base}) x WHERE NOT ${blockedBetween(q, me, "x.uid")}
    ${cur ? `AND (x.t, x.uid) < (${q.p(cur.t)}, ${q.p(cur.id)})` : ""} ORDER BY x.t DESC, x.uid DESC LIMIT ${q.p(limit)}`;
  const rs = await c.env.DB.prepare(sql).bind(...q.binds).all<{ uid: string; t: number }>();
  const map = await briefUsers(c.env, rs.results.map((x) => x.uid));
  const last = rs.results[rs.results.length - 1];
  return c.json({ items: rs.results.map((x) => map.get(x.uid)), nextCursor: rs.results.length === limit && last ? encodeCursor({ t: last.t, id: last.uid }) : null });
});

// posts / photos on a profile — every row through visibleTo()
people.get("/:id/:tab{posts|photos}", async (c) => {
  const me = c.get("user").id;
  const target = c.req.param("id");
  const limit = pageLimit(c.req.query("limit"), 15);
  const cur = decodeCursor<{ t: number; id: string }>(c.req.query("cursor"));
  const q = new Q();
  const photos = c.req.param("tab") === "photos";
  const sql = `SELECT p.* FROM posts p WHERE p.author_id = ${q.p(target)} AND p.community_id IS NULL AND ${visibleTo(q, me)}
    ${photos ? "AND EXISTS (SELECT 1 FROM post_media pm WHERE pm.post_id = p.id)" : ""}
    ${cur ? `AND (p.created_at, p.id) < (${q.p(cur.t)}, ${q.p(cur.id)})` : ""}
    ORDER BY p.created_at DESC, p.id DESC LIMIT ${q.p(limit)}`;
  const rows = (await c.env.DB.prepare(sql).bind(...q.binds).all<PostRow>()).results;
  const items = await hydratePosts(c.env, me, rows);
  const last = rows[rows.length - 1];
  return c.json({ items, nextCursor: rows.length === limit && last ? encodeCursor({ t: last.created_at, id: last.id }) : null });
});

// ---------------------------------------------------------------- profile (last: catches /:username)
people.get("/:username", async (c) => {
  const me = c.get("user").id;
  const u = await userByUsername(c.env.DB, c.req.param("username"));
  if (!u) return c.json({ error: "not_found" }, 404);
  const r = await relationship(c.env.DB, me, u.id);
  if (isBlocked(r) && !r.blocked_by_me) return c.json({ error: "not_found" }, 404); // the blocked side sees nothing
  const p = u.id === me ? await getPrivacy(c.env.DB, me) : { ...DEFAULT_PRIVACY, ...(await getPrivacy(c.env.DB, u.id)) };
  const contentVisible = !isBlocked(r) && canSeeProfileContent(p.profile_visibility, r);
  const q = new Q();
  const counts = contentVisible
    ? await c.env.DB.prepare(
        `SELECT (SELECT COUNT(*) FROM follows WHERE followee_id = ${q.p(u.id)} AND status = 'active') AS followers,
                (SELECT COUNT(*) FROM follows WHERE follower_id = ${q.p(u.id)} AND status = 'active') AS following,
                (SELECT COUNT(*) FROM friendships WHERE user_a = ${q.p(u.id)} OR user_b = ${q.p(u.id)}) AS friends,
                (SELECT COUNT(*) FROM posts p WHERE p.author_id = ${q.p(u.id)} AND p.community_id IS NULL AND ${visibleTo(q, me)}) AS posts`,
      )
        .bind(...q.binds)
        .first()
    : null;
  const mq = new Q();
  const mutual =
    u.id !== me && contentVisible
      ? (
          await c.env.DB.prepare(
            `SELECT COUNT(*) AS n FROM (
               SELECT CASE WHEN user_a = ${mq.p(me)} THEN user_b ELSE user_a END AS id FROM friendships WHERE user_a = ${mq.p(me)} OR user_b = ${mq.p(me)}
               INTERSECT
               SELECT CASE WHEN user_a = ${mq.p(u.id)} THEN user_b ELSE user_a END AS id FROM friendships WHERE user_a = ${mq.p(u.id)} OR user_b = ${mq.p(u.id)})`,
          )
            .bind(...mq.binds)
            .first<{ n: number }>()
        )?.n ?? 0
      : 0;
  return c.json({
    user: {
      id: u.id,
      username: u.username,
      display_name: u.display_name,
      verified: !!u.verified,
      avatar_url: await signedMediaUrl(c.env, u.avatar_media_id, "thumb"),
      avatar_full_url: await signedMediaUrl(c.env, u.avatar_media_id, "full"),
      cover_url: await signedMediaUrl(c.env, u.cover_media_id, "full"),
      bio: contentVisible ? u.bio : "",
      website: contentVisible ? u.website : null,
      interests: contentVisible ? JSON.parse(u.interests || "[]") : [],
      created_at: u.created_at,
    },
    private: !contentVisible,
    counts,
    mutual_friends: mutual,
    relationship: r,
    can: {
      follow: !r.self && !isBlocked(r) && p.who_can_follow !== "nobody",
      friend_request: !r.self && !isBlocked(r) && allows(p.who_can_friend_request, r),
      message: !r.self && !isBlocked(r) && allows(p.who_can_message, r),
    },
    privacy: r.self ? p : undefined,
  });
});

// profile-scoped visibility helper reused by search later
export { profileVisibleSql };
