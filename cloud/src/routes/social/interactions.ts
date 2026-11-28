import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../../lib/types";
import { parseBody, isResponse } from "../../lib/validate";
import { Q, decodeCursor, encodeCursor, pageLimit } from "../../social/sql";
import { blockedBetween, commentVisible, postVisible, targetVisible } from "../../social/visibility";
import { allows, getPrivacy, relationship } from "../../social/graph";
import { briefUsers } from "../../social/hydrate";
import { limited } from "../../social/limits";
import { notify } from "../../social/notify";
import { can, memberState } from "../../social/communityPermissions";
import { extractMentions } from "./posts";

export const interactions = new Hono<AppEnv>();

/** URL segment → target_type. More types (videos, events) become visible as their milestones land. */
const PLURAL: Record<string, string> = { posts: "post", comments: "comment", videos: "video", events: "event", stories: "story" };
const KINDS = ["like", "love", "haha", "wow", "sad", "angry"] as const;

interface PostLite {
  id: string;
  author_id: string;
  community_id: string | null;
  locked_at: number | null;
}

/** Can the viewer comment on this target? (visibility + who_can_comment + community lock/suspension) */
async function commentGate(env: Env, viewer: string, type: string, id: string): Promise<{ ok: true; post: PostLite } | { ok: false; status: 403 | 404; error: string }> {
  if (type !== "post") return { ok: false, status: 404, error: "not_found" };
  if (!(await postVisible(env.DB, viewer, id))) return { ok: false, status: 404, error: "not_found" };
  const post = (await env.DB.prepare("SELECT id, author_id, community_id, locked_at FROM posts WHERE id = ?").bind(id).first<PostLite>())!;
  if (post.community_id) {
    const m = await memberState(env.DB, post.community_id, viewer);
    if (!m) return { ok: false, status: 403, error: "not_a_member" };
    if (!can(m, "post")) return { ok: false, status: 403, error: "suspended" };
    if (post.locked_at && !can(m, "moderate")) return { ok: false, status: 403, error: "thread_locked" };
  } else if (post.author_id !== viewer) {
    const p = await getPrivacy(env.DB, post.author_id);
    if (!allows(p.who_can_comment, await relationship(env.DB, viewer, post.author_id))) return { ok: false, status: 403, error: "comments_restricted" };
  }
  return { ok: true, post };
}

const recountComments = (db: D1Database, postId: string) =>
  db.prepare("UPDATE posts SET comment_count = (SELECT COUNT(*) FROM comments c WHERE c.target_type = 'post' AND c.target_id = ? AND c.deleted_at IS NULL) WHERE id = ?").bind(postId, postId);

// ---------------------------------------------------------------- comments
interactions.get("/:plural/:id/comments", async (c) => {
  const type = PLURAL[c.req.param("plural")];
  const id = c.req.param("id");
  const me = c.get("user").id;
  if (!type || type === "comment" || !(await targetVisible(c.env.DB, me, type, id))) return c.json({ error: "not_found" }, 404);
  const limit = pageLimit(c.req.query("limit"), 20);
  const cur = decodeCursor<{ t: number; id: string }>(c.req.query("cursor"));
  const q = new Q();
  // oldest first; comments from blocked users (either direction) are invisible; deleted ones only if they still have replies
  const sql = `SELECT c.* FROM comments c WHERE c.target_type = ${q.p(type)} AND c.target_id = ${q.p(id)} AND c.parent_id IS NULL
      AND NOT ${blockedBetween(q, me, "c.author_id")}
      AND (c.deleted_at IS NULL OR EXISTS (SELECT 1 FROM comments r WHERE r.parent_id = c.id AND r.deleted_at IS NULL))
      ${cur ? `AND (c.created_at, c.id) > (${q.p(cur.t)}, ${q.p(cur.id)})` : ""}
      ORDER BY c.created_at, c.id LIMIT ${q.p(limit)}`;
  const top = (await c.env.DB.prepare(sql).bind(...q.binds).all<CommentRow>()).results;
  const rq = new Q();
  const replies = top.length
    ? (
        await c.env.DB.prepare(
          `SELECT c.* FROM comments c WHERE c.parent_id IN ${rq.list(top.map((t) => t.id))} AND c.deleted_at IS NULL AND NOT ${blockedBetween(rq, me, "c.author_id")} ORDER BY c.created_at, c.id`,
        )
          .bind(...rq.binds)
          .all<CommentRow>()
      ).results
    : [];
  const postAuthor = type === "post" ? (await c.env.DB.prepare("SELECT author_id FROM posts WHERE id = ?").bind(id).first<{ author_id: string }>())?.author_id : null;
  const items = await renderComments(c.env, me, top, replies, postAuthor ?? null);
  const last = top[top.length - 1];
  return c.json({ items, nextCursor: top.length === limit && last ? encodeCursor({ t: last.created_at, id: last.id }) : null });
});

interface CommentRow {
  id: string;
  target_type: string;
  target_id: string;
  author_id: string;
  parent_id: string | null;
  body: string;
  created_at: number;
  edited_at: number | null;
  deleted_at: number | null;
}

async function renderComments(env: Env, me: string, top: CommentRow[], replies: CommentRow[], postAuthor: string | null) {
  const all = [...top, ...replies];
  const users = await briefUsers(env, all.map((x) => x.author_id));
  const q = new Q(), q2 = new Q();
  const ids = all.map((x) => x.id);
  const [counts, mine] = ids.length
    ? await env.DB.batch([
        env.DB.prepare(`SELECT target_id, COUNT(*) AS n FROM reactions WHERE target_type = 'comment' AND target_id IN ${q.list(ids)} GROUP BY target_id`).bind(...q.binds),
        env.DB.prepare(`SELECT target_id, kind FROM reactions WHERE target_type = 'comment' AND user_id = ${q2.p(me)} AND target_id IN ${q2.list(ids)}`).bind(...q2.binds),
      ])
    : [{ results: [] }, { results: [] }];
  const n = new Map((counts.results as { target_id: string; n: number }[]).map((r) => [r.target_id, r.n]));
  const k = new Map((mine.results as { target_id: string; kind: string }[]).map((r) => [r.target_id, r.kind]));
  const one = (x: CommentRow) => ({
    id: x.id,
    parent_id: x.parent_id,
    author: x.deleted_at ? null : users.get(x.author_id) ?? null,
    body: x.deleted_at ? "" : x.body,
    deleted: !!x.deleted_at,
    created_at: x.created_at,
    edited_at: x.edited_at,
    reaction_count: n.get(x.id) ?? 0,
    viewer_reaction: k.get(x.id) ?? null,
    can_edit: !x.deleted_at && x.author_id === me,
    can_delete: !x.deleted_at && (x.author_id === me || postAuthor === me),
  });
  return top.map((t) => ({ ...one(t), replies: replies.filter((r) => r.parent_id === t.id).map(one) }));
}

const commentSchema = z.object({ body: z.string().trim().min(1).max(2000), parent_id: z.string().uuid().nullable().optional() });

interactions.post("/:plural/:id/comments", async (c) => {
  const lim = await limited(c, "comment");
  if (lim) return lim;
  const type = PLURAL[c.req.param("plural")];
  const id = c.req.param("id");
  const me = c.get("user").id;
  const gate = await commentGate(c.env, me, type ?? "", id);
  if (!gate.ok) return c.json({ error: gate.error }, gate.status);
  const body = await parseBody(c, commentSchema);
  if (isResponse(body)) return body;
  let parentAuthor: string | null = null;
  if (body.parent_id) {
    const parent = await c.env.DB.prepare("SELECT id, parent_id, author_id, target_id, deleted_at FROM comments WHERE id = ? AND target_type = ?").bind(body.parent_id, type).first<{ id: string; parent_id: string | null; author_id: string; target_id: string; deleted_at: number | null }>();
    if (!parent || parent.target_id !== id || parent.deleted_at) return c.json({ error: "invalid_parent" }, 400);
    if (parent.parent_id) return c.json({ error: "max_reply_depth" }, 400); // replies are 1 level deep
    parentAuthor = parent.author_id;
  }
  const cid = crypto.randomUUID();
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO comments (id, target_type, target_id, author_id, parent_id, body, created_at) VALUES (?,?,?,?,?,?,?)").bind(cid, type, id, me, body.parent_id ?? null, body.body, now),
    recountComments(c.env.DB, id),
  ]);
  const post = gate.post;
  c.executionCtx.waitUntil(
    (async () => {
      await notify(c.env, { userId: post.author_id, type: "comment", actorId: me, targetType: "post", targetId: post.id, groupKey: `comment:${post.id}` });
      if (parentAuthor && parentAuthor !== post.author_id) await notify(c.env, { userId: parentAuthor, type: "comment_reply", actorId: me, targetType: "post", targetId: post.id, groupKey: `comment_reply:${body.parent_id}` });
      const names = extractMentions(body.body);
      if (names.length) {
        const mq = new Q();
        const us = (await c.env.DB.prepare(`SELECT id FROM users WHERE username IN ${mq.list(names)}`).bind(...mq.binds).all<{ id: string }>()).results;
        for (const u of us) {
          await c.env.DB.prepare("INSERT OR IGNORE INTO mentions (source_type, source_id, mentioned_user_id) VALUES ('comment', ?, ?)").bind(cid, u.id).run();
          if (u.id !== me && (await postVisible(c.env.DB, u.id, post.id))) await notify(c.env, { userId: u.id, type: "mention", actorId: me, targetType: "post", targetId: post.id });
        }
      }
    })(),
  );
  const row = (await c.env.DB.prepare("SELECT * FROM comments WHERE id = ?").bind(cid).first<CommentRow>())!;
  return c.json({ comment: (await renderComments(c.env, me, [row], [], post.author_id))[0] }, 201);
});

interactions.patch("/comments/:id", async (c) => {
  const me = c.get("user").id;
  const cm = await commentVisible(c.env.DB, me, c.req.param("id"));
  if (!cm) return c.json({ error: "not_found" }, 404);
  if (cm.author_id !== me) return c.json({ error: "forbidden" }, 403);
  const body = await parseBody(c, z.object({ body: z.string().trim().min(1).max(2000) }));
  if (isResponse(body)) return body;
  await c.env.DB.prepare("UPDATE comments SET body = ?, edited_at = ? WHERE id = ?").bind(body.body, Date.now(), cm.id).run();
  return c.json({ ok: true });
});

interactions.delete("/comments/:id", async (c) => {
  const me = c.get("user").id;
  const cm = await commentVisible(c.env.DB, me, c.req.param("id"));
  if (!cm) return c.json({ error: "not_found" }, 404);
  let allowed = cm.author_id === me;
  if (!allowed && cm.target_type === "post") {
    const p = await c.env.DB.prepare("SELECT author_id, community_id FROM posts WHERE id = ?").bind(cm.target_id).first<{ author_id: string; community_id: string | null }>();
    allowed = p?.author_id === me || (!!p?.community_id && can(await memberState(c.env.DB, p.community_id, me), "moderate"));
  }
  if (!allowed) return c.json({ error: "forbidden" }, 403);
  await c.env.DB.batch([c.env.DB.prepare("UPDATE comments SET deleted_at = ? WHERE id = ?").bind(Date.now(), cm.id), recountComments(c.env.DB, cm.target_id)]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- reactions (one per user per target)
const recountReactions = (db: D1Database, type: string, id: string) =>
  type === "post"
    ? [db.prepare("UPDATE posts SET reaction_count = (SELECT COUNT(*) FROM reactions r WHERE r.target_type = 'post' AND r.target_id = ?) WHERE id = ?").bind(id, id)]
    : [];

interactions.put("/:plural/:id/reaction", async (c) => {
  const lim = await limited(c, "reaction");
  if (lim) return lim;
  const type = PLURAL[c.req.param("plural")];
  const id = c.req.param("id");
  const me = c.get("user").id;
  if (!type || !(await targetVisible(c.env.DB, me, type, id))) return c.json({ error: "not_found" }, 404);
  const body = await parseBody(c, z.object({ kind: z.enum(KINDS) }));
  if (isResponse(body)) return body;
  const before = await c.env.DB.prepare("SELECT kind FROM reactions WHERE target_type = ? AND target_id = ? AND user_id = ?").bind(type, id, me).first<{ kind: string }>();
  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO reactions (target_type, target_id, user_id, kind, created_at) VALUES (?,?,?,?,?) ON CONFLICT(target_type, target_id, user_id) DO UPDATE SET kind = excluded.kind",
    ).bind(type, id, me, body.kind, Date.now()),
    ...recountReactions(c.env.DB, type, id),
  ]);
  if (!before && type === "post") {
    const p = await c.env.DB.prepare("SELECT author_id FROM posts WHERE id = ?").bind(id).first<{ author_id: string }>();
    if (p) c.executionCtx.waitUntil(notify(c.env, { userId: p.author_id, type: "post_reaction", actorId: me, targetType: "post", targetId: id, groupKey: `post_reaction:${id}`, data: { kind: body.kind } }));
  }
  return c.json(await reactionState(c.env.DB, type, id, me));
});

interactions.delete("/:plural/:id/reaction", async (c) => {
  const type = PLURAL[c.req.param("plural")];
  const id = c.req.param("id");
  const me = c.get("user").id;
  if (!type) return c.json({ error: "not_found" }, 404);
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM reactions WHERE target_type = ? AND target_id = ? AND user_id = ?").bind(type, id, me),
    ...recountReactions(c.env.DB, type, id),
  ]);
  return c.json(await reactionState(c.env.DB, type, id, me));
});

async function reactionState(db: D1Database, type: string, id: string, me: string) {
  const [sum, mine] = await db.batch([
    db.prepare("SELECT kind, COUNT(*) AS count FROM reactions WHERE target_type = ? AND target_id = ? GROUP BY kind ORDER BY count DESC").bind(type, id),
    db.prepare("SELECT kind FROM reactions WHERE target_type = ? AND target_id = ? AND user_id = ?").bind(type, id, me),
  ]);
  const summary = sum.results as { kind: string; count: number }[];
  return { reaction: (mine.results[0] as { kind: string } | undefined)?.kind ?? null, summary, total: summary.reduce((a, b) => a + b.count, 0) };
}
