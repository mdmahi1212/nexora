import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../../lib/types";
import { parseBody, isResponse } from "../../lib/validate";
import { Q, decodeCursor, encodeCursor, pageLimit } from "../../social/sql";
import { followsSql, friendsSql, postVisible, targetVisible, visibleTo } from "../../social/visibility";
import { hydratePosts, type PostRow } from "../../social/hydrate";
import { compareRanked, explain, score } from "../../social/ranking";
import { limited } from "../../social/limits";
import { notify, pushInbox } from "../../social/notify";
import { can, memberState } from "../../social/communityPermissions";
import { getPrivacy } from "../../social/graph";
import { announce } from "./communities";
import { pollSchema, pollStatements } from "./rich";

export const posts = new Hono<AppEnv>();
export const feed = new Hono<AppEnv>();
export const saved = new Hono<AppEnv>();

const AUDIENCES = ["public", "followers", "friends", "close_friends", "custom", "only_me"] as const;
const HASHTAG = /#([\p{L}\p{N}_]{1,50})/gu;
const MENTION = /(?:^|[^\w@])@([a-zA-Z0-9_.]{3,32})/g;

export const extractTags = (s: string) => [...new Set([...s.matchAll(HASHTAG)].map((m) => m[1].toLowerCase()))].slice(0, 20);
export const extractMentions = (s: string) => [...new Set([...s.matchAll(MENTION)].map((m) => m[1].toLowerCase()))].slice(0, 20);

const createSchema = z
  .object({
    body: z.string().max(5000).default(""),
    audience: z.enum(AUDIENCES).optional(),
    audience_list_id: z.string().uuid().nullable().optional(),
    media_ids: z.array(z.string().uuid()).max(10).default([]),
    link_url: z.string().url().max(500).refine((u) => /^https?:\/\//.test(u), "http(s) only").nullable().optional(),
    location_text: z.string().trim().max(100).nullable().optional(),
    community_id: z.string().uuid().nullable().optional(),
    post_type: z.enum(["discussion", "announcement", "question", "poll", "media", "resource"]).nullable().optional(),
    poll: pollSchema.optional(),
  })
  .refine((b) => b.body.trim().length > 0 || b.media_ids.length > 0 || !!b.link_url || !!b.poll, { message: "empty post" });

/** Writes hashtags + mentions for a post (idempotent) and notifies mentioned users who can see the post. */
async function indexText(env: Env, postId: string, authorId: string, body: string, notifyMentions: boolean) {
  const db = env.DB;
  const tags = extractTags(body);
  const names = extractMentions(body);
  const stmts: D1PreparedStatement[] = [db.prepare("DELETE FROM post_hashtags WHERE post_id = ?").bind(postId)];
  for (const t of tags) {
    stmts.push(db.prepare("INSERT OR IGNORE INTO hashtags (id, tag) VALUES (?, ?)").bind(crypto.randomUUID(), t));
    stmts.push(db.prepare("INSERT OR IGNORE INTO post_hashtags (post_id, hashtag_id) SELECT ?, id FROM hashtags WHERE tag = ?").bind(postId, t));
  }
  await db.batch(stmts);
  if (!names.length) return;
  const q = new Q();
  const users = (await db.prepare(`SELECT id FROM users WHERE username IN ${q.list(names)} AND id <> ${q.p(authorId)}`).bind(...q.binds).all<{ id: string }>()).results;
  for (const u of users) {
    const fresh = await db.prepare("INSERT OR IGNORE INTO mentions (source_type, source_id, mentioned_user_id) VALUES ('post', ?, ?)").bind(postId, u.id).run();
    if (notifyMentions && (fresh.meta.changes ?? 0) > 0 && (await postVisible(db, u.id, postId)))
      await notify(env, { userId: u.id, type: "mention", actorId: authorId, targetType: "post", targetId: postId });
  }
}

posts.post("/", async (c) => {
  const lim = await limited(c, "post");
  if (lim) return lim;
  const body = await parseBody(c, createSchema);
  if (isResponse(body)) return body;
  const me = c.get("user").id;
  const db = c.env.DB;

  let audience = body.audience ?? ((await getPrivacy(db, me)).default_post_audience as (typeof AUDIENCES)[number]);
  if (body.community_id) {
    const m = await memberState(db, body.community_id, me);
    if (!m) return c.json({ error: "not_a_member" }, 403);
    if (!can(m, "post")) return c.json({ error: "suspended" }, 403);
    if (body.post_type === "announcement" && !can(m, "moderate")) return c.json({ error: "announcements_are_mods_only" }, 403);
    audience = "public"; // community visibility governs community posts
  }
  if (audience === "custom") {
    if (!body.audience_list_id) return c.json({ error: "audience_list_required" }, 400);
    const own = await db.prepare("SELECT 1 FROM audience_lists WHERE id = ? AND owner_id = ?").bind(body.audience_list_id, me).first();
    if (!own) return c.json({ error: "invalid_audience_list" }, 400);
  }
  if (body.media_ids.length) {
    const q = new Q();
    const ok = await db.prepare(`SELECT COUNT(*) AS n FROM media WHERE id IN ${q.list(body.media_ids)} AND owner_id = ${q.p(me)} AND deleted_at IS NULL`).bind(...q.binds).first<{ n: number }>();
    if (ok?.n !== new Set(body.media_ids).size) return c.json({ error: "invalid_media" }, 400);
  }
  const id = crypto.randomUUID();
  const kind = body.poll ? "poll" : body.media_ids.length ? "media" : body.link_url ? "link" : "text";
  const pollId = body.poll ? crypto.randomUUID() : null;
  await db.batch([
    ...(body.poll ? pollStatements(db, pollId!, body.poll) : []),
    db.prepare(
      `INSERT INTO posts (id, author_id, community_id, kind, body, link_url, location_text, audience, audience_list_id, post_type, poll_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).bind(id, me, body.community_id ?? null, kind, body.body, body.link_url ?? null, body.location_text ?? null, audience, audience === "custom" ? body.audience_list_id : null, body.community_id ? body.post_type ?? "discussion" : null, pollId, Date.now()),
    ...body.media_ids.map((mid, i) => db.prepare("INSERT INTO post_media (post_id, media_id, position) VALUES (?,?,?)").bind(id, mid, i)),
  ]);
  c.executionCtx.waitUntil(indexText(c.env, id, me, body.body, true));
  c.executionCtx.waitUntil(fanOutNewPost(c.env, me, id));
  if (body.community_id && body.post_type === "announcement") c.executionCtx.waitUntil(announce(c.env, body.community_id, id, me));
  const row = await db.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first<PostRow>();
  return c.json({ post: (await hydratePosts(c.env, me, [row!]))[0] }, 201);
});

/** "New posts ↑" pill: tell followers' inboxes a followed account posted (count only, no content). */
async function fanOutNewPost(env: Env, authorId: string, postId: string) {
  if (!env.INBOX) return;
  const rs = await env.DB.prepare("SELECT follower_id FROM follows WHERE followee_id = ? AND status = 'active' LIMIT 500").bind(authorId).all<{ follower_id: string }>();
  for (const r of rs.results) if (await postVisible(env.DB, r.follower_id, postId)) await pushInbox(env, r.follower_id, { type: "feed.new_posts", count: 1 });
}

async function loadVisible(env: Env, viewer: string, id: string) {
  const q = new Q();
  return env.DB.prepare(`SELECT p.* FROM posts p WHERE p.id = ${q.p(id)} AND ${visibleTo(q, viewer)}`).bind(...q.binds).first<PostRow>();
}

posts.get("/:id", async (c) => {
  const me = c.get("user").id;
  const row = await loadVisible(c.env, me, c.req.param("id"));
  if (!row) return c.json({ error: "not_found" }, 404);
  return c.json({ post: (await hydratePosts(c.env, me, [row]))[0] });
});

const patchSchema = z.object({
  body: z.string().max(5000).optional(),
  audience: z.enum(AUDIENCES).optional(),
  location_text: z.string().trim().max(100).nullable().optional(),
});

posts.patch("/:id", async (c) => {
  const me = c.get("user").id;
  const row = await loadVisible(c.env, me, c.req.param("id"));
  if (!row) return c.json({ error: "not_found" }, 404);
  if (row.author_id !== me) return c.json({ error: "forbidden" }, 403);
  const body = await parseBody(c, patchSchema);
  if (isResponse(body)) return body;
  if (body.audience === "custom") return c.json({ error: "change_to_custom_not_supported" }, 400);
  await c.env.DB.prepare(
    "UPDATE posts SET body = COALESCE(?, body), audience = CASE WHEN community_id IS NULL THEN COALESCE(?, audience) ELSE audience END, location_text = COALESCE(?, location_text), edited_at = ? WHERE id = ?",
  )
    .bind(body.body ?? null, body.audience ?? null, body.location_text ?? null, Date.now(), row.id)
    .run();
  if (body.body !== undefined) c.executionCtx.waitUntil(indexText(c.env, row.id, me, body.body, true));
  const fresh = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(row.id).first<PostRow>();
  return c.json({ post: (await hydratePosts(c.env, me, [fresh!]))[0] });
});

posts.delete("/:id", async (c) => {
  const me = c.get("user").id;
  const row = await loadVisible(c.env, me, c.req.param("id"));
  if (!row) return c.json({ error: "not_found" }, 404);
  let allowed = row.author_id === me;
  if (!allowed && row.community_id) allowed = can(await memberState(c.env.DB, row.community_id, me), "moderate");
  if (!allowed) return c.json({ error: "forbidden" }, 403);
  // soft delete; media bytes are removed by the cleanup job after 30 days
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE posts SET deleted_at = ? WHERE id = ?").bind(Date.now(), row.id),
    c.env.DB.prepare("UPDATE posts SET share_count = (SELECT COUNT(*) FROM posts s WHERE s.shared_post_id = posts.id AND s.deleted_at IS NULL) WHERE id = ?").bind(row.shared_post_id),
  ]);
  return c.json({ ok: true });
});

posts.post("/:id/share", async (c) => {
  const lim = await limited(c, "post");
  if (lim) return lim;
  const me = c.get("user").id;
  let orig = await loadVisible(c.env, me, c.req.param("id"));
  if (!orig) return c.json({ error: "not_found" }, 404);
  if (orig.shared_post_id) orig = (await loadVisible(c.env, me, orig.shared_post_id)) ?? null; // share the root
  if (!orig) return c.json({ error: "not_found" }, 404);
  if (orig.community_id && (await c.env.DB.prepare("SELECT visibility FROM communities WHERE id = ?").bind(orig.community_id).first<{ visibility: string }>())?.visibility === "private")
    return c.json({ error: "private_community_post" }, 403);
  const body = await parseBody(c, z.object({ body: z.string().max(5000).default(""), audience: z.enum(AUDIENCES).default("public") }));
  if (isResponse(body)) return body;
  if (body.audience === "custom") return c.json({ error: "audience_list_required" }, 400);
  const id = crypto.randomUUID();
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO posts (id, author_id, kind, body, audience, shared_post_id, created_at) VALUES (?,?,?,?,?,?,?)").bind(id, me, "share", body.body, body.audience, orig.id, Date.now()),
    c.env.DB.prepare("UPDATE posts SET share_count = (SELECT COUNT(*) FROM posts s WHERE s.shared_post_id = ? AND s.deleted_at IS NULL) WHERE id = ?").bind(orig.id, orig.id),
  ]);
  c.executionCtx.waitUntil(indexText(c.env, id, me, body.body, true));
  c.executionCtx.waitUntil(notify(c.env, { userId: orig.author_id, type: "post_share", actorId: me, targetType: "post", targetId: orig.id, groupKey: `post_share:${orig.id}` }));
  const row = await c.env.DB.prepare("SELECT * FROM posts WHERE id = ?").bind(id).first<PostRow>();
  return c.json({ post: (await hydratePosts(c.env, me, [row!]))[0] }, 201);
});

posts.post("/:id/hide", async (c) => {
  const me = c.get("user").id;
  if (!(await postVisible(c.env.DB, me, c.req.param("id")))) return c.json({ error: "not_found" }, 404);
  await c.env.DB.prepare("INSERT OR IGNORE INTO hidden_posts (user_id, post_id) VALUES (?,?)").bind(me, c.req.param("id")).run();
  return c.json({ ok: true });
});
posts.delete("/:id/hide", async (c) => {
  await c.env.DB.prepare("DELETE FROM hidden_posts WHERE user_id = ? AND post_id = ?").bind(c.get("user").id, c.req.param("id")).run();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- feed
const notHidden = (q: Q, me: string) => `NOT EXISTS (SELECT 1 FROM hidden_posts h WHERE h.user_id = ${q.p(me)} AND h.post_id = p.id)`;

feed.get("/", async (c) => {
  const me = c.get("user").id;
  const tab = c.req.query("tab") ?? "for_you";
  const limit = pageLimit(c.req.query("limit"), 15);
  const db = c.env.DB;

  if (tab === "latest" || tab === "following") {
    const cur = decodeCursor<{ t: number; id: string }>(c.req.query("cursor"));
    const q = new Q();
    const following =
      tab === "following"
        ? `AND (p.author_id = ${q.p(me)} OR ${followsSql(q, me, "p.author_id")} OR ${friendsSql(q, me, "p.author_id")}
             OR p.community_id IN (SELECT community_id FROM community_members WHERE user_id = ${q.p(me)}))`
        : "";
    const sql = `SELECT p.* FROM posts p WHERE ${visibleTo(q, me)} AND ${notHidden(q, me)} ${following}
      ${cur ? `AND (p.created_at, p.id) < (${q.p(cur.t)}, ${q.p(cur.id)})` : ""}
      ORDER BY p.created_at DESC, p.id DESC LIMIT ${q.p(limit)}`;
    const rows = (await db.prepare(sql).bind(...q.binds).all<PostRow>()).results;
    const last = rows[rows.length - 1];
    return c.json({ items: await hydratePosts(c.env, me, rows), nextCursor: rows.length === limit && last ? encodeCursor({ t: last.created_at, id: last.id }) : null });
  }
  if (tab !== "for_you") return c.json({ error: "invalid_tab" }, 400);

  // For you: candidates = last 7 days of visible posts (≤300), scored in the Worker; cursor = (asOf, score, id)
  const cur = decodeCursor<{ asOf: number; s: number; id: string }>(c.req.query("cursor"));
  const asOf = cur?.asOf ?? Date.now();
  const q = new Q();
  const sql = `SELECT p.*,
      ${friendsSql(q, me, "p.author_id")} AS f_friend,
      ${followsSql(q, me, "p.author_id")} AS f_follow,
      EXISTS (SELECT 1 FROM community_members a JOIN community_members b ON a.community_id = b.community_id WHERE a.user_id = p.author_id AND b.user_id = ${q.p(me)}) AS f_shared_comm,
      (p.community_id IS NOT NULL AND EXISTS (SELECT 1 FROM community_members m WHERE m.community_id = p.community_id AND m.user_id = ${q.p(me)})) AS f_in_comm,
      EXISTS (SELECT 1 FROM post_hashtags ph JOIN hashtags h ON h.id = ph.hashtag_id WHERE ph.post_id = p.id
              AND h.tag IN (SELECT value FROM json_each((SELECT interests FROM users WHERE id = ${q.p(me)})))) AS f_interest
    FROM posts p WHERE ${visibleTo(q, me)} AND ${notHidden(q, me)} AND p.created_at > ${q.p(asOf - 7 * 86_400_000)} AND p.created_at <= ${q.p(asOf)}
    ORDER BY p.created_at DESC LIMIT 300`;
  const rows = (await db.prepare(sql).bind(...q.binds).all<PostRow & { f_friend: number; f_follow: number; f_shared_comm: number; f_in_comm: number; f_interest: number }>()).results;
  const ranked = rows
    .map((r) => {
      const input = {
        created_at: r.created_at,
        reaction_count: r.reaction_count,
        comment_count: r.comment_count,
        share_count: r.share_count,
        isFriend: !!r.f_friend,
        isFollowing: !!r.f_follow,
        sharesCommunity: !!r.f_shared_comm,
        inMyCommunity: !!r.f_in_comm,
        interestMatch: !!r.f_interest,
      };
      return { row: r, id: r.id, score: Math.round(score(input, asOf) * 1e6) / 1e6, why: explain(input, asOf) };
    })
    .sort(compareRanked);
  const start = cur ? ranked.filter((x) => compareRanked(x, { score: cur.s, id: cur.id }) > 0) : ranked;
  const page = start.slice(0, limit);
  const extra = new Map(page.map((x) => [x.id, { why: x.why, score: x.score }]));
  const last = page[page.length - 1];
  return c.json({
    items: await hydratePosts(c.env, me, page.map((x) => x.row), extra),
    nextCursor: start.length > limit && last ? encodeCursor({ asOf, s: last.score, id: last.id }) : null,
  });
});

// ---------------------------------------------------------------- saved items
const SAVEABLE = ["post", "video", "event", "listing"];

saved.put("/:targetType/:id", async (c) => {
  const me = c.get("user").id;
  const { targetType, id } = c.req.param();
  if (!SAVEABLE.includes(targetType)) return c.json({ error: "invalid_target_type" }, 400);
  if (!(await targetVisible(c.env.DB, me, targetType, id))) return c.json({ error: "not_found" }, 404);
  const body = await c.req.json().catch(() => ({}));
  const coll = typeof body?.collection_id === "string" ? body.collection_id : null;
  if (coll && !(await c.env.DB.prepare("SELECT 1 FROM collections WHERE id = ? AND owner_id = ?").bind(coll, me).first())) return c.json({ error: "invalid_collection" }, 400);
  await c.env.DB.prepare(
    "INSERT INTO saved_items (user_id, target_type, target_id, collection_id, created_at) VALUES (?,?,?,?,?) ON CONFLICT(user_id, target_type, target_id) DO UPDATE SET collection_id = excluded.collection_id",
  )
    .bind(me, targetType, id, coll, Date.now())
    .run();
  return c.json({ ok: true });
});

saved.delete("/:targetType/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM saved_items WHERE user_id = ? AND target_type = ? AND target_id = ?").bind(c.get("user").id, c.req.param("targetType"), c.req.param("id")).run();
  return c.json({ ok: true });
});

saved.get("/", async (c) => {
  const me = c.get("user").id;
  const limit = pageLimit(c.req.query("limit"), 20);
  const cur = decodeCursor<{ t: number; k: string }>(c.req.query("cursor"));
  const collection = c.req.query("collection");
  const q = new Q();
  const sql = `SELECT target_type, target_id, created_at FROM saved_items WHERE user_id = ${q.p(me)}
    ${collection ? `AND collection_id = ${q.p(collection)}` : ""}
    ${cur ? `AND (created_at, target_type || ':' || target_id) < (${q.p(cur.t)}, ${q.p(cur.k)})` : ""}
    ORDER BY created_at DESC, target_type || ':' || target_id DESC LIMIT ${q.p(limit)}`;
  const rows = (await c.env.DB.prepare(sql).bind(...q.binds).all<{ target_type: string; target_id: string; created_at: number }>()).results;
  // posts that are no longer visible come back as "unavailable" — never with their content
  const postIds = rows.filter((r) => r.target_type === "post").map((r) => r.target_id);
  const vq = new Q();
  const visible = postIds.length
    ? (await c.env.DB.prepare(`SELECT p.* FROM posts p WHERE p.id IN ${vq.list(postIds)} AND ${visibleTo(vq, me)}`).bind(...vq.binds).all<PostRow>()).results
    : [];
  const hydrated = new Map((await hydratePosts(c.env, me, visible)).map((p) => [p.id as string, p]));
  const last = rows[rows.length - 1];
  return c.json({
    items: rows.map((r) => ({ target_type: r.target_type, target_id: r.target_id, saved_at: r.created_at, item: hydrated.get(r.target_id) ?? null, unavailable: !hydrated.has(r.target_id) })),
    nextCursor: rows.length === limit && last ? encodeCursor({ t: last.created_at, k: `${last.target_type}:${last.target_id}` }) : null,
  });
});
