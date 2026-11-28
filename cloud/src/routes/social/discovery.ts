import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../lib/types";
import { parseBody, isResponse } from "../../lib/validate";
import { Q, decodeCursor, encodeCursor, pageLimit } from "../../social/sql";
import { blockedBetween, communityVisibleSql, postVisible, visibleTo } from "../../social/visibility";
import { briefUsers, hydratePosts, type PostRow } from "../../social/hydrate";
import { limited } from "../../social/limits";
import { blockedEitherWay } from "../../social/graph";
import { memberState } from "../../social/communityPermissions";

export const search = new Hono<AppEnv>();
export const discover = new Hono<AppEnv>();
export const hashtags = new Hono<AppEnv>();
export const reports = new Hono<AppEnv>();

/** FTS5 query from user input: each token becomes a quoted prefix term, ANDed. No operators pass through. */
export function ftsQuery(q: string): string | null {
  const toks = q
    .normalize("NFKC")
    .split(/[\s"'`*^:(){}\[\]-]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .slice(0, 6);
  if (!toks.length) return null;
  return toks.map((t) => `"${t.replace(/"/g, "")}"*`).join(" ");
}

const H48 = 48 * 3600_000;

async function searchPeople(c: { env: AppEnv["Bindings"] }, me: string, fts: string, limit: number, offset: number) {
  const q = new Q();
  // only username + display name are searchable — never bio/interests (no PII leak for private profiles)
  const sql = `SELECT u.id FROM users_fts f JOIN users u ON u.rowid = f.rowid
    WHERE users_fts MATCH ${q.p(`{username display_name} : ${fts}`)} AND u.id <> ${q.p(me)} AND NOT ${blockedBetween(q, me, "u.id")}
    ORDER BY rank LIMIT ${q.p(limit)} OFFSET ${q.p(offset)}`;
  const ids = (await c.env.DB.prepare(sql).bind(...q.binds).all<{ id: string }>()).results.map((r) => r.id);
  const map = await briefUsers(c.env, ids);
  return ids.map((id) => map.get(id)).filter(Boolean);
}

async function searchPosts(c: { env: AppEnv["Bindings"] }, me: string, fts: string, limit: number, cur: { t: number; id: string } | null) {
  const q = new Q();
  // visibility is applied IN the same query, never filtered afterwards
  const sql = `SELECT p.* FROM posts_fts f JOIN posts p ON p.rowid = f.rowid
    WHERE posts_fts MATCH ${q.p(fts)} AND ${visibleTo(q, me)}
    ${cur ? `AND (p.created_at, p.id) < (${q.p(cur.t)}, ${q.p(cur.id)})` : ""}
    ORDER BY p.created_at DESC, p.id DESC LIMIT ${q.p(limit)}`;
  return (await c.env.DB.prepare(sql).bind(...q.binds).all<PostRow>()).results;
}

async function searchCommunities(c: { env: AppEnv["Bindings"] }, me: string, fts: string, limit: number, offset: number) {
  const q = new Q();
  const sql = `SELECT co.id, co.slug, co.name, co.description, co.member_count, co.visibility FROM communities_fts f JOIN communities co ON co.rowid = f.rowid
    WHERE communities_fts MATCH ${q.p(fts)} AND ${communityVisibleSql(q, me, "co.id")}
    ORDER BY rank LIMIT ${q.p(limit)} OFFSET ${q.p(offset)}`;
  return (await c.env.DB.prepare(sql).bind(...q.binds).all()).results;
}

async function searchHashtags(c: { env: AppEnv["Bindings"] }, raw: string, limit: number) {
  const tag = raw.replace(/^#/, "").toLowerCase().replace(/[%_\\]/g, (m) => "\\" + m);
  const q = new Q();
  const sql = `SELECT h.tag, (SELECT COUNT(*) FROM post_hashtags ph JOIN posts p ON p.id = ph.post_id
      WHERE ph.hashtag_id = h.id AND p.deleted_at IS NULL AND p.audience = 'public' AND p.community_id IS NULL) AS public_posts
    FROM hashtags h WHERE h.tag LIKE ${q.p(tag + "%")} ESCAPE '\\' ORDER BY public_posts DESC, h.tag LIMIT ${q.p(limit)}`;
  return (await c.env.DB.prepare(sql).bind(...q.binds).all()).results;
}

search.get("/", async (c) => {
  const me = c.get("user").id;
  const raw = (c.req.query("q") ?? "").trim();
  const type = c.req.query("type") ?? "all";
  if (raw.length < 2) return c.json({ items: [], nextCursor: null });
  const fts = ftsQuery(raw);
  if (!fts) return c.json({ items: [], nextCursor: null });
  const limit = pageLimit(c.req.query("limit"), 15);

  if (type === "all") {
    const [people, posts, tags, comms] = await Promise.all([
      searchPeople(c, me, fts, 5, 0),
      searchPosts(c, me, fts, 5, null),
      searchHashtags(c, raw, 5),
      searchCommunities(c, me, fts, 5, 0),
    ]);
    return c.json({ people, posts: await hydratePosts(c.env, me, posts), hashtags: tags, communities: comms });
  }
  if (type === "posts") {
    const cur = decodeCursor<{ t: number; id: string }>(c.req.query("cursor"));
    const rows = await searchPosts(c, me, fts, limit, cur);
    const last = rows[rows.length - 1];
    return c.json({ items: await hydratePosts(c.env, me, rows), nextCursor: rows.length === limit && last ? encodeCursor({ t: last.created_at, id: last.id }) : null });
  }
  const off = decodeCursor<{ o: number }>(c.req.query("cursor"))?.o ?? 0;
  const items =
    type === "people" ? await searchPeople(c, me, fts, limit, off) : type === "communities" ? await searchCommunities(c, me, fts, limit, off) : type === "hashtags" ? await searchHashtags(c, raw, limit) : null;
  if (!items) return c.json({ error: "invalid_type" }, 400);
  return c.json({ items, nextCursor: type !== "hashtags" && items.length === limit ? encodeCursor({ o: off + limit }) : null });
});

hashtags.get("/:tag/posts", async (c) => {
  const me = c.get("user").id;
  const tag = c.req.param("tag").toLowerCase();
  const limit = pageLimit(c.req.query("limit"), 15);
  const cur = decodeCursor<{ t: number; id: string }>(c.req.query("cursor"));
  const q = new Q();
  const sql = `SELECT p.* FROM posts p JOIN post_hashtags ph ON ph.post_id = p.id JOIN hashtags h ON h.id = ph.hashtag_id
    WHERE h.tag = ${q.p(tag)} AND ${visibleTo(q, me)} ${cur ? `AND (p.created_at, p.id) < (${q.p(cur.t)}, ${q.p(cur.id)})` : ""}
    ORDER BY p.created_at DESC, p.id DESC LIMIT ${q.p(limit)}`;
  const rows = (await c.env.DB.prepare(sql).bind(...q.binds).all<PostRow>()).results;
  const last = rows[rows.length - 1];
  return c.json({ tag, items: await hydratePosts(c.env, me, rows), nextCursor: rows.length === limit && last ? encodeCursor({ t: last.created_at, id: last.id }) : null });
});

// ---------------------------------------------------------------- Discover (real counts, empty sections stay empty)
async function trendingTags(db: D1Database, since: number, limit: number) {
  return (
    await db
      .prepare(
        `SELECT h.tag, COUNT(*) AS count FROM post_hashtags ph JOIN hashtags h ON h.id = ph.hashtag_id JOIN posts p ON p.id = ph.post_id
          WHERE p.created_at > ? AND p.deleted_at IS NULL AND p.audience = 'public' AND p.community_id IS NULL
          GROUP BY h.id ORDER BY count DESC, h.tag LIMIT ?`,
      )
      .bind(since, limit)
      .all<{ tag: string; count: number }>()
  ).results;
}

discover.get("/", async (c) => {
  const me = c.get("user").id;
  const since = Date.now() - H48;
  const db = c.env.DB;

  const tq = new Q();
  const trendingPosts = (
    await db
      .prepare(
        `SELECT p.* FROM posts p WHERE p.created_at > ${tq.p(since)} AND p.audience = 'public' AND p.community_id IS NULL AND ${visibleTo(tq, me)}
          ORDER BY (p.reaction_count + 2 * p.comment_count + 3 * p.share_count) DESC, p.created_at DESC LIMIT 6`,
      )
      .bind(...tq.binds)
      .all<PostRow>()
  ).results.filter((p) => p.reaction_count + p.comment_count + p.share_count > 0);

  const cq = new Q();
  const communities = (
    await db
      .prepare(
        `SELECT co.id, co.slug, co.name, co.description, co.member_count,
            (SELECT COUNT(*) FROM community_members cm JOIN follows f ON f.followee_id = cm.user_id AND f.follower_id = ${cq.p(me)} AND f.status = 'active' WHERE cm.community_id = co.id) AS overlap
          FROM communities co WHERE co.visibility = 'public'
            AND NOT EXISTS (SELECT 1 FROM community_members m WHERE m.community_id = co.id AND m.user_id = ${cq.p(me)})
          ORDER BY overlap DESC, co.member_count DESC LIMIT 6`,
      )
      .bind(...cq.binds)
      .all()
  ).results;

  const aq = new Q();
  const active = (
    await db
      .prepare(
        `SELECT p.*, (SELECT COUNT(*) FROM comments cm WHERE cm.target_type = 'post' AND cm.target_id = p.id AND cm.created_at > ${aq.p(since)} AND cm.deleted_at IS NULL) AS recent_comments
          FROM posts p WHERE p.community_id IS NOT NULL AND ${visibleTo(aq, me)}
          ORDER BY recent_comments DESC, p.created_at DESC LIMIT 5`,
      )
      .bind(...aq.binds)
      .all<PostRow & { recent_comments: number }>()
  ).results.filter((p) => p.recent_comments > 0);

  return c.json({
    trending_hashtags: await trendingTags(db, since, 10),
    trending_posts: await hydratePosts(c.env, me, trendingPosts),
    recommended_communities: communities,
    active_discussions: await hydratePosts(c.env, me, active),
    popular_videos: (await db.prepare("SELECT id, caption, view_count FROM videos WHERE deleted_at IS NULL AND audience = 'public' AND created_at > ? ORDER BY view_count DESC LIMIT 6").bind(since).all()).results,
    upcoming_events: (await db.prepare("SELECT id, title, starts_at, timezone, format FROM events WHERE deleted_at IS NULL AND visibility = 'public' AND community_id IS NULL AND starts_at > ? ORDER BY starts_at LIMIT 6").bind(new Date().toISOString()).all()).results,
  });
});

discover.get("/rail", async (c) => {
  const me = c.get("user").id;
  const mine = (
    await c.env.DB.prepare(
      "SELECT co.id, co.slug, co.name, co.member_count FROM communities co JOIN community_members m ON m.community_id = co.id WHERE m.user_id = ? ORDER BY m.joined_at DESC LIMIT 6",
    )
      .bind(me)
      .all()
  ).results;
  return c.json({ trending: await trendingTags(c.env.DB, Date.now() - H48, 6), communities: mine });
});

// ---------------------------------------------------------------- reports (never auto-action anything)
const reportSchema = z.object({
  target_type: z.enum(["post", "comment", "user", "community"]),
  target_id: z.string().uuid(),
  reason: z.enum(["spam", "harassment", "hate", "violence", "nudity", "misinformation", "other"]),
  details: z.string().max(1000).optional(),
});

reports.post("/", async (c) => {
  const lim = await limited(c, "report");
  if (lim) return lim;
  const body = await parseBody(c, reportSchema);
  if (isResponse(body)) return body;
  const me = c.get("user").id;
  const db = c.env.DB;
  let communityId: string | null = null;
  if (body.target_type === "post") {
    if (!(await postVisible(db, me, body.target_id))) return c.json({ error: "not_found" }, 404);
    communityId = (await db.prepare("SELECT community_id FROM posts WHERE id = ?").bind(body.target_id).first<{ community_id: string | null }>())?.community_id ?? null;
  } else if (body.target_type === "comment") {
    const cm = await db.prepare("SELECT target_type, target_id FROM comments WHERE id = ? AND deleted_at IS NULL").bind(body.target_id).first<{ target_type: string; target_id: string }>();
    if (!cm || !(await postVisible(db, me, cm.target_id))) return c.json({ error: "not_found" }, 404);
    communityId = (await db.prepare("SELECT community_id FROM posts WHERE id = ?").bind(cm.target_id).first<{ community_id: string | null }>())?.community_id ?? null;
  } else if (body.target_type === "user") {
    if (!(await db.prepare("SELECT 1 FROM users WHERE id = ?").bind(body.target_id).first())) return c.json({ error: "not_found" }, 404);
    if (body.target_id === me) return c.json({ error: "cannot_report_self" }, 400);
    if (await blockedEitherWay(db, me, body.target_id)) {
      /* reporting someone you blocked is allowed */
    }
  } else {
    const co = await db.prepare("SELECT id, visibility FROM communities WHERE id = ?").bind(body.target_id).first<{ id: string; visibility: string }>();
    if (!co || (co.visibility === "private" && !(await memberState(db, co.id, me)))) return c.json({ error: "not_found" }, 404);
    communityId = co.id;
  }
  const id = crypto.randomUUID();
  try {
    await db
      .prepare("INSERT INTO content_reports (id, reporter_id, target_type, target_id, reason, details, community_id, created_at) VALUES (?,?,?,?,?,?,?,?)")
      .bind(id, me, body.target_type, body.target_id, body.reason, body.details ?? null, communityId, Date.now())
      .run();
  } catch {
    return c.json({ error: "already_reported" }, 409); // one open report per reporter + target
  }
  return c.json({ report: { id, status: "open" } }, 201);
});

reports.get("/mine", async (c) => {
  const rs = await c.env.DB.prepare(
    "SELECT id, target_type, target_id, reason, status, created_at FROM content_reports WHERE reporter_id = ? ORDER BY created_at DESC LIMIT 50",
  )
    .bind(c.get("user").id)
    .all();
  return c.json({ items: rs.results, nextCursor: null });
});
