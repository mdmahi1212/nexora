import { Hono, type Context } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../../lib/types";
import { parseBody, isResponse } from "../../lib/validate";
import { sha256Hex, randomToken } from "../../auth/crypto";
import { Q, decodeCursor, encodeCursor, pageLimit } from "../../social/sql";
import { visibleTo } from "../../social/visibility";
import { briefUsers, hydratePosts, type PostRow } from "../../social/hydrate";
import { signedMediaUrl } from "../../social/media";
import { notify } from "../../social/notify";
import { RANK, can, canAssignRole, memberState, outranks, type MemberState, type Role } from "../../social/communityPermissions";

export const communities = new Hono<AppEnv>();
export const invites = new Hono<AppEnv>();

interface Community {
  id: string;
  slug: string;
  name: string;
  description: string;
  owner_id: string;
  member_count: number;
  created_at: number;
  cover_media_id: string | null;
  rules: string;
  visibility: "public" | "private";
  join_policy: "open" | "request" | "invite";
  members_can_invite: number;
}

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "community";

async function load(db: D1Database, idOrSlug: string) {
  return db.prepare("SELECT * FROM communities WHERE id = ? OR slug = ?").bind(idOrSlug, idOrSlug).first<Community>();
}

const recountMembers = (db: D1Database, id: string) =>
  db.prepare("UPDATE communities SET member_count = (SELECT COUNT(*) FROM community_members WHERE community_id = ?) WHERE id = ?").bind(id, id);

async function isBanned(db: D1Database, cid: string, uid: string) {
  return !!(await db.prepare("SELECT 1 FROM community_bans WHERE community_id = ? AND user_id = ?").bind(cid, uid).first());
}

async function present(env: Env, c: Community, me: MemberState | null) {
  const canSee = c.visibility === "public" || !!me;
  return {
    id: c.id,
    slug: c.slug,
    name: c.name,
    description: c.description,
    member_count: c.member_count,
    created_at: c.created_at,
    visibility: c.visibility,
    join_policy: c.join_policy,
    members_can_invite: !!c.members_can_invite,
    rules: JSON.parse(c.rules || "[]") as string[],
    cover_url: canSee ? await signedMediaUrl(env, c.cover_media_id, "full") : null,
    membership: me ? { role: me.role, suspended_until: me.suspended_until } : null,
    can: {
      view_content: canSee,
      post: can(me, "post"),
      announce: can(me, "moderate"),
      moderate: can(me, "moderate"),
      approve_joins: can(me, "approve_joins"),
      invite: can(me, "invite", { membersCanInvite: !!c.members_can_invite }),
      edit: can(me, "edit"),
      manage_roles: can(me, "manage_roles"),
      manage_channels: can(me, "manage_channels"),
      ban: can(me, "ban"),
      delete: can(me, "delete"),
    },
  };
}

/** Resolve community + caller's membership, enforcing an action. Returns a Response on failure. */
async function gate(c: Context<AppEnv>, action?: Parameters<typeof can>[1]) {
  const co = await load(c.env.DB, c.req.param("id") ?? "");
  if (!co) return { err: c.json({ error: "not_found" }, 404) } as const;
  const me = await memberState(c.env.DB, co.id, c.get("user").id);
  if (co.visibility === "private" && !me) return { err: c.json({ error: "not_found" }, 404), co } as const;
  if (action && !can(me, action, { membersCanInvite: !!co.members_can_invite })) return { err: c.json({ error: "forbidden", need: action }, 403), co, me } as const;
  return { co, me } as const;
}

async function logAction(db: D1Database, actor: string, communityId: string, action: string, targetType: string, targetId: string, reason?: string | null, expiresAt?: number | null) {
  await db
    .prepare("INSERT INTO moderation_actions (id, actor_id, scope, community_id, action, target_type, target_id, reason, expires_at, created_at) VALUES (?,?, 'community', ?,?,?,?,?,?,?)")
    .bind(crypto.randomUUID(), actor, communityId, action, targetType, targetId, reason ?? null, expiresAt ?? null, Date.now())
    .run();
}

// ---------------------------------------------------------------- create / list / read / edit / delete
const createSchema = z.object({
  name: z.string().trim().min(3).max(60),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9-]{3,40}$/).optional(),
  description: z.string().max(1000).default(""),
  visibility: z.enum(["public", "private"]).default("public"),
  join_policy: z.enum(["open", "request", "invite"]).default("open"),
  rules: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
});

communities.post("/", async (c) => {
  const body = await parseBody(c, createSchema);
  if (isResponse(body)) return body;
  const me = c.get("user").id;
  const db = c.env.DB;
  let slug = body.slug ?? slugify(body.name);
  if (await db.prepare("SELECT 1 FROM communities WHERE slug = ?").bind(slug).first()) {
    if (body.slug) return c.json({ error: "slug_taken" }, 409);
    slug = `${slug}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, "")}`;
  }
  const id = crypto.randomUUID();
  const now = Date.now();
  const general = crypto.randomUUID();
  const ann = crypto.randomUUID();
  await db.batch([
    db.prepare("INSERT INTO communities (id, slug, name, description, owner_id, member_count, created_at, rules, visibility, join_policy) VALUES (?,?,?,?,?,1,?,?,?,?)").bind(id, slug, body.name, body.description, me, now, JSON.stringify(body.rules), body.visibility, body.join_policy),
    db.prepare("INSERT INTO community_members (community_id, user_id, role, joined_at) VALUES (?,?, 'owner', ?)").bind(id, me, now),
    db.prepare("INSERT INTO channels (id, community_id, name, kind, mods_only_post, position, created_at) VALUES (?,?, 'general', 'general', 0, 0, ?)").bind(general, id, now),
    db.prepare("INSERT INTO channels (id, community_id, name, kind, mods_only_post, position, created_at) VALUES (?,?, 'announcements', 'announcements', 1, 1, ?)").bind(ann, id, now),
  ]);
  const co = (await load(db, id))!;
  return c.json({ community: await present(c.env, co, { role: "owner", suspended_until: null }) }, 201);
});

communities.get("/", async (c) => {
  const me = c.get("user").id;
  const filter = c.req.query("filter") ?? "mine";
  const limit = pageLimit(c.req.query("limit"), 20);
  const cur = decodeCursor<{ k: number; id: string }>(c.req.query("cursor"));
  const q = new Q();
  const sql =
    filter === "mine"
      ? `SELECT co.*, m.joined_at AS k FROM communities co JOIN community_members m ON m.community_id = co.id AND m.user_id = ${q.p(me)}
         ${cur ? `WHERE (m.joined_at, co.id) < (${q.p(cur.k)}, ${q.p(cur.id)})` : ""} ORDER BY m.joined_at DESC, co.id DESC LIMIT ${q.p(limit)}`
      : `SELECT co.*, co.member_count AS k FROM communities co WHERE co.visibility = 'public'
         ${cur ? `AND (co.member_count, co.id) < (${q.p(cur.k)}, ${q.p(cur.id)})` : ""} ORDER BY co.member_count DESC, co.id DESC LIMIT ${q.p(limit)}`;
  const rows = (await c.env.DB.prepare(sql).bind(...q.binds).all<Community & { k: number }>()).results;
  const mq = new Q();
  const mine = rows.length
    ? new Map(
        (await c.env.DB.prepare(`SELECT community_id, role, suspended_until FROM community_members WHERE user_id = ${mq.p(me)} AND community_id IN ${mq.list(rows.map((r) => r.id))}`).bind(...mq.binds).all<MemberState & { community_id: string }>()).results.map((r) => [r.community_id, r]),
      )
    : new Map();
  const last = rows[rows.length - 1];
  return c.json({
    items: await Promise.all(rows.map((r) => present(c.env, r, mine.get(r.id) ?? null))),
    nextCursor: rows.length === limit && last ? encodeCursor({ k: last.k, id: last.id }) : null,
  });
});

communities.get("/:id", async (c) => {
  const co = await load(c.env.DB, c.req.param("id"));
  if (!co) return c.json({ error: "not_found" }, 404);
  const me = await memberState(c.env.DB, co.id, c.get("user").id);
  const pending = !me && !!(await c.env.DB.prepare("SELECT 1 FROM community_join_requests WHERE community_id = ? AND user_id = ? AND status = 'pending'").bind(co.id, c.get("user").id).first());
  const banned = !me && (await isBanned(c.env.DB, co.id, c.get("user").id));
  return c.json({ community: { ...(await present(c.env, co, me)), join_request_pending: pending, banned } });
});

const patchSchema = z.object({
  name: z.string().trim().min(3).max(60).optional(),
  description: z.string().max(1000).optional(),
  rules: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
  visibility: z.enum(["public", "private"]).optional(),
  join_policy: z.enum(["open", "request", "invite"]).optional(),
  members_can_invite: z.boolean().optional(),
  cover_media_id: z.string().uuid().nullable().optional(),
});

communities.patch("/:id", async (c) => {
  const g = await gate(c, "edit");
  if ("err" in g && g.err) return g.err;
  const body = await parseBody(c, patchSchema);
  if (isResponse(body)) return body;
  if (body.cover_media_id && !(await c.env.DB.prepare("SELECT 1 FROM media WHERE id = ? AND owner_id = ? AND deleted_at IS NULL").bind(body.cover_media_id, c.get("user").id).first()))
    return c.json({ error: "invalid_media" }, 400);
  const sets: string[] = [], vals: unknown[] = [];
  for (const [k, v] of Object.entries(body)) {
    if (v === undefined) continue;
    sets.push(`${k} = ?`);
    vals.push(k === "rules" ? JSON.stringify(v) : typeof v === "boolean" ? Number(v) : v);
  }
  if (sets.length) await c.env.DB.prepare(`UPDATE communities SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, g.co!.id).run();
  return c.json({ community: await present(c.env, (await load(c.env.DB, g.co!.id))!, g.me ?? null) });
});

communities.delete("/:id", async (c) => {
  const g = await gate(c, "delete");
  if ("err" in g && g.err) return g.err;
  await c.env.DB.prepare("DELETE FROM communities WHERE id = ?").bind(g.co!.id).run();
  return c.json({ ok: true });
});

communities.post("/:id/transfer", async (c) => {
  const g = await gate(c, "transfer");
  if ("err" in g && g.err) return g.err;
  const body = await parseBody(c, z.object({ user_id: z.string().uuid() }));
  if (isResponse(body)) return body;
  const target = await memberState(c.env.DB, g.co!.id, body.user_id);
  if (!target) return c.json({ error: "not_a_member" }, 400);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE community_members SET role = 'admin' WHERE community_id = ? AND user_id = ?").bind(g.co!.id, c.get("user").id),
    c.env.DB.prepare("UPDATE community_members SET role = 'owner' WHERE community_id = ? AND user_id = ?").bind(g.co!.id, body.user_id),
    c.env.DB.prepare("UPDATE communities SET owner_id = ? WHERE id = ?").bind(body.user_id, g.co!.id),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- membership
async function addMember(db: D1Database, cid: string, uid: string) {
  await db.batch([
    db.prepare("INSERT INTO community_members (community_id, user_id, role, joined_at) VALUES (?,?, 'member', ?) ON CONFLICT DO NOTHING").bind(cid, uid, Date.now()),
    db.prepare("UPDATE community_join_requests SET status = 'approved' WHERE community_id = ? AND user_id = ? AND status = 'pending'").bind(cid, uid),
    recountMembers(db, cid),
  ]);
}

communities.post("/:id/join", async (c) => {
  const co = await load(c.env.DB, c.req.param("id"));
  if (!co) return c.json({ error: "not_found" }, 404);
  const me = c.get("user").id;
  if (await memberState(c.env.DB, co.id, me)) return c.json({ status: "member" });
  if (await isBanned(c.env.DB, co.id, me)) return c.json({ error: "banned" }, 403);
  if (co.join_policy === "invite") return c.json({ error: "invite_only" }, 403);
  if (co.join_policy === "request") {
    const msg = ((await c.req.json().catch(() => ({}))) as { message?: string }).message?.slice(0, 300) ?? null;
    await c.env.DB.prepare(
      `INSERT INTO community_join_requests (id, community_id, user_id, message, status, created_at) VALUES (?,?,?,?, 'pending', ?)
       ON CONFLICT(community_id, user_id) DO UPDATE SET status = 'pending', message = excluded.message, created_at = excluded.created_at`,
    )
      .bind(crypto.randomUUID(), co.id, me, msg, Date.now())
      .run();
    const mods = (await c.env.DB.prepare("SELECT user_id FROM community_members WHERE community_id = ? AND role IN ('owner','admin','moderator')").bind(co.id).all<{ user_id: string }>()).results;
    c.executionCtx.waitUntil(Promise.all(mods.map((m) => notify(c.env, { userId: m.user_id, type: "join_request", actorId: me, targetType: "community", targetId: co.id, groupKey: `join_request:${co.id}`, data: { slug: co.slug, name: co.name } }))));
    return c.json({ status: "requested" }, 202);
  }
  await addMember(c.env.DB, co.id, me);
  return c.json({ status: "member" }, 201);
});

communities.post("/:id/leave", async (c) => {
  const g = await gate(c);
  if ("err" in g && g.err) return g.err;
  if (!g.me) return c.json({ error: "not_a_member" }, 400);
  if (g.me.role === "owner") return c.json({ error: "owner_must_transfer_first" }, 400);
  await c.env.DB.batch([c.env.DB.prepare("DELETE FROM community_members WHERE community_id = ? AND user_id = ?").bind(g.co!.id, c.get("user").id), recountMembers(c.env.DB, g.co!.id)]);
  return c.json({ ok: true });
});

communities.get("/:id/join-requests", async (c) => {
  const g = await gate(c, "approve_joins");
  if ("err" in g && g.err) return g.err;
  const rows = (await c.env.DB.prepare("SELECT id, user_id, message, created_at FROM community_join_requests WHERE community_id = ? AND status = 'pending' ORDER BY created_at").bind(g.co!.id).all<{ id: string; user_id: string; message: string | null; created_at: number }>()).results;
  const users = await briefUsers(c.env, rows.map((r) => r.user_id));
  return c.json({ items: rows.map((r) => ({ id: r.id, user: users.get(r.user_id), message: r.message, created_at: r.created_at })), nextCursor: null });
});

communities.post("/:id/join-requests/:rid/:action{approve|deny}", async (c) => {
  const g = await gate(c, "approve_joins");
  if ("err" in g && g.err) return g.err;
  const jr = await c.env.DB.prepare("SELECT user_id FROM community_join_requests WHERE id = ? AND community_id = ? AND status = 'pending'").bind(c.req.param("rid"), g.co!.id).first<{ user_id: string }>();
  if (!jr) return c.json({ error: "not_found" }, 404);
  if (c.req.param("action") === "approve") {
    if (await isBanned(c.env.DB, g.co!.id, jr.user_id)) return c.json({ error: "user_is_banned" }, 409);
    await addMember(c.env.DB, g.co!.id, jr.user_id);
  } else await c.env.DB.prepare("UPDATE community_join_requests SET status = 'denied' WHERE id = ?").bind(c.req.param("rid")).run();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- invites (token, expiry, max uses)
communities.post("/:id/invites", async (c) => {
  const g = await gate(c, "invite");
  if ("err" in g && g.err) return g.err;
  const body = await parseBody(c, z.object({ max_uses: z.number().int().min(1).max(100).default(1), expires_in_hours: z.number().int().min(1).max(720).default(72) }));
  if (isResponse(body)) return body;
  const token = randomToken(24);
  const exp = Date.now() + body.expires_in_hours * 3600_000;
  await c.env.DB.prepare("INSERT INTO community_invites (token_hash, community_id, created_by, expires_at, max_uses, uses, created_at) VALUES (?,?,?,?,?,0,?)")
    .bind(await sha256Hex(token), g.co!.id, c.get("user").id, exp, body.max_uses, Date.now())
    .run();
  return c.json({ token, path: `/invite/${token}`, expires_at: exp, max_uses: body.max_uses }, 201);
});

invites.get("/:token", async (c) => {
  const inv = await c.env.DB.prepare("SELECT community_id, expires_at, max_uses, uses FROM community_invites WHERE token_hash = ?").bind(await sha256Hex(c.req.param("token"))).first<{ community_id: string; expires_at: number; max_uses: number; uses: number }>();
  if (!inv || inv.expires_at < Date.now() || inv.uses >= inv.max_uses) return c.json({ error: "invite_invalid_or_expired" }, 410);
  const co = (await load(c.env.DB, inv.community_id))!;
  return c.json({ community: { id: co.id, slug: co.slug, name: co.name, description: co.description, member_count: co.member_count, visibility: co.visibility }, uses_left: inv.max_uses - inv.uses });
});

invites.post("/:token/accept", async (c) => {
  const me = c.get("user").id;
  const hash = await sha256Hex(c.req.param("token"));
  const inv = await c.env.DB.prepare("SELECT community_id FROM community_invites WHERE token_hash = ?").bind(hash).first<{ community_id: string }>();
  if (!inv) return c.json({ error: "invite_invalid_or_expired" }, 410);
  if (await memberState(c.env.DB, inv.community_id, me)) return c.json({ status: "member", community_id: inv.community_id });
  if (await isBanned(c.env.DB, inv.community_id, me)) return c.json({ error: "banned" }, 403);
  // atomic: consume one use only if still valid
  const used = await c.env.DB.prepare("UPDATE community_invites SET uses = uses + 1 WHERE token_hash = ? AND uses < max_uses AND expires_at > ?").bind(hash, Date.now()).run();
  if ((used.meta.changes ?? 0) !== 1) return c.json({ error: "invite_invalid_or_expired" }, 410);
  await addMember(c.env.DB, inv.community_id, me);
  const co = (await load(c.env.DB, inv.community_id))!;
  return c.json({ status: "member", community_id: co.id, slug: co.slug }, 201);
});

// ---------------------------------------------------------------- feed / posts
communities.get("/:id/posts", async (c) => {
  const g = await gate(c);
  if ("err" in g && g.err) return g.err;
  const me = c.get("user").id;
  const limit = pageLimit(c.req.query("limit"), 15);
  const cur = decodeCursor<{ pin: number; t: number; id: string }>(c.req.query("cursor"));
  const type = c.req.query("type");
  const q = new Q();
  const sql = `SELECT p.*, (p.pinned_at IS NOT NULL) AS pin FROM posts p WHERE p.community_id = ${q.p(g.co!.id)} AND ${visibleTo(q, me)}
    ${type ? `AND p.post_type = ${q.p(type)}` : ""}
    ${cur ? `AND ((p.pinned_at IS NOT NULL), p.created_at, p.id) < (${q.p(cur.pin)}, ${q.p(cur.t)}, ${q.p(cur.id)})` : ""}
    ORDER BY pin DESC, p.created_at DESC, p.id DESC LIMIT ${q.p(limit)}`;
  const rows = (await c.env.DB.prepare(sql).bind(...q.binds).all<PostRow & { pin: number }>()).results;
  const last = rows[rows.length - 1];
  return c.json({ items: await hydratePosts(c.env, me, rows), nextCursor: rows.length === limit && last ? encodeCursor({ pin: last.pin, t: last.created_at, id: last.id }) : null });
});

/** Announcements fan out: a notification row per member; realtime push only for communities ≤ 2000 members. */
export async function announce(env: Env, communityId: string, postId: string, actorId: string) {
  const co = await load(env.DB, communityId);
  if (!co) return;
  let offset = 0;
  for (;;) {
    const batch = (await env.DB.prepare("SELECT user_id FROM community_members WHERE community_id = ? AND user_id <> ? ORDER BY user_id LIMIT 100 OFFSET ?").bind(communityId, actorId, offset).all<{ user_id: string }>()).results;
    if (!batch.length) break;
    for (const m of batch) {
      if (co.member_count > 2000) {
        await env.DB.prepare("INSERT INTO notifications (id, user_id, type, data, created_at, actor_id, target_type, target_id, group_key) VALUES (?,?, 'community_announcement', ?, ?, ?, 'post', ?, ?)")
          .bind(crypto.randomUUID(), m.user_id, JSON.stringify({ slug: co.slug, name: co.name }), Date.now(), actorId, postId, `community_announcement:${communityId}`)
          .run();
      } else await notify(env, { userId: m.user_id, type: "community_announcement", actorId, targetType: "post", targetId: postId, groupKey: `community_announcement:${communityId}`, data: { slug: co.slug, name: co.name } });
    }
    offset += batch.length;
  }
}

communities.post("/:id/posts/:pid/:action{pin|unpin|lock|unlock|remove}", async (c) => {
  const g = await gate(c, "moderate");
  if ("err" in g && g.err) return g.err;
  const pid = c.req.param("pid");
  const post = await c.env.DB.prepare("SELECT id, author_id FROM posts WHERE id = ? AND community_id = ? AND deleted_at IS NULL").bind(pid, g.co!.id).first<{ id: string; author_id: string }>();
  if (!post) return c.json({ error: "not_found" }, 404);
  const action = c.req.param("action");
  const column = { pin: "pinned_at", unpin: "pinned_at", lock: "locked_at", unlock: "locked_at", remove: "deleted_at" }[action]!;
  const value = action === "unpin" || action === "unlock" ? null : Date.now();
  await c.env.DB.prepare(`UPDATE posts SET ${column} = ? WHERE id = ?`).bind(value, pid).run();
  const reason = ((await c.req.json().catch(() => ({}))) as { reason?: string }).reason?.slice(0, 300) ?? null;
  await logAction(c.env.DB, c.get("user").id, g.co!.id, action, "post", pid, reason);
  if (action === "remove") await c.env.DB.prepare("UPDATE content_reports SET status = 'actioned' WHERE target_type = 'post' AND target_id = ? AND status IN ('open','reviewing')").bind(pid).run();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- members & moderation
communities.get("/:id/members", async (c) => {
  const g = await gate(c);
  if ("err" in g && g.err) return g.err;
  const role = c.req.query("role");
  const limit = pageLimit(c.req.query("limit"), 30);
  const cur = decodeCursor<{ r: number; t: number; id: string }>(c.req.query("cursor"));
  const q = new Q();
  const rankSql = "CASE role WHEN 'owner' THEN 4 WHEN 'admin' THEN 3 WHEN 'moderator' THEN 2 ELSE 1 END";
  const sql = `SELECT user_id, role, joined_at, suspended_until, ${rankSql} AS r FROM community_members WHERE community_id = ${q.p(g.co!.id)}
    ${role ? `AND role = ${q.p(role)}` : ""} ${cur ? `AND (${rankSql}, -joined_at, user_id) < (${q.p(cur.r)}, ${q.p(-cur.t)}, ${q.p(cur.id)})` : ""}
    ORDER BY r DESC, joined_at ASC, user_id DESC LIMIT ${q.p(limit)}`;
  const rows = (await c.env.DB.prepare(sql).bind(...q.binds).all<{ user_id: string; role: Role; joined_at: number; suspended_until: number | null; r: number }>()).results;
  const users = await briefUsers(c.env, rows.map((r) => r.user_id));
  const last = rows[rows.length - 1];
  const showSusp = can(g.me ?? null, "moderate");
  return c.json({
    items: rows.map((r) => ({ user: users.get(r.user_id), role: r.role, joined_at: r.joined_at, suspended_until: showSusp ? r.suspended_until : undefined })),
    nextCursor: rows.length === limit && last ? encodeCursor({ r: last.r, t: last.joined_at, id: last.user_id }) : null,
  });
});

communities.patch("/:id/members/:uid", async (c) => {
  const g = await gate(c, "manage_roles");
  if ("err" in g && g.err) return g.err;
  const body = await parseBody(c, z.object({ role: z.enum(["admin", "moderator", "member"]) }));
  if (isResponse(body)) return body;
  const target = await memberState(c.env.DB, g.co!.id, c.req.param("uid"));
  if (!target) return c.json({ error: "not_a_member" }, 404);
  if (!canAssignRole(g.me!, target, body.role)) return c.json({ error: "forbidden_role_change" }, 403);
  await c.env.DB.prepare("UPDATE community_members SET role = ? WHERE community_id = ? AND user_id = ?").bind(body.role, g.co!.id, c.req.param("uid")).run();
  await logAction(c.env.DB, c.get("user").id, g.co!.id, `role:${body.role}`, "user", c.req.param("uid"));
  return c.json({ ok: true });
});

communities.post("/:id/members/:uid/:action{suspend|unsuspend|ban|unban}", async (c) => {
  const action = c.req.param("action");
  const g = await gate(c, action === "ban" || action === "unban" ? "ban" : "suspend");
  if ("err" in g && g.err) return g.err;
  const uid = c.req.param("uid");
  const db = c.env.DB;
  const body = (await c.req.json().catch(() => ({}))) as { hours?: number; reason?: string };
  const reason = typeof body.reason === "string" ? body.reason.slice(0, 300) : null;
  if (action === "unban") {
    await db.prepare("DELETE FROM community_bans WHERE community_id = ? AND user_id = ?").bind(g.co!.id, uid).run();
    await logAction(db, c.get("user").id, g.co!.id, "unban", "user", uid, reason);
    return c.json({ ok: true });
  }
  const target = await memberState(db, g.co!.id, uid);
  if (!target) return c.json({ error: "not_a_member" }, 404);
  if (!outranks(g.me!, target)) return c.json({ error: "cannot_act_on_equal_or_higher_role" }, 403);
  if (action === "suspend") {
    const hours = Math.min(Math.max(Number(body.hours ?? 24) || 24, 1 / 60), 24 * 90);
    const until = Date.now() + hours * 3600_000;
    await db.prepare("UPDATE community_members SET suspended_until = ? WHERE community_id = ? AND user_id = ?").bind(until, g.co!.id, uid).run();
    await logAction(db, c.get("user").id, g.co!.id, "suspend", "user", uid, reason, until);
    return c.json({ ok: true, suspended_until: until });
  }
  if (action === "unsuspend") {
    await db.prepare("UPDATE community_members SET suspended_until = NULL WHERE community_id = ? AND user_id = ?").bind(g.co!.id, uid).run();
    await logAction(db, c.get("user").id, g.co!.id, "unsuspend", "user", uid, reason);
    return c.json({ ok: true });
  }
  await db.batch([
    db.prepare("INSERT INTO community_bans (community_id, user_id, banned_by, reason, created_at) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING").bind(g.co!.id, uid, c.get("user").id, reason, Date.now()),
    db.prepare("DELETE FROM community_members WHERE community_id = ? AND user_id = ?").bind(g.co!.id, uid),
    recountMembers(db, g.co!.id),
  ]);
  await logAction(db, c.get("user").id, g.co!.id, "ban", "user", uid, reason);
  return c.json({ ok: true });
});

communities.get("/:id/reports", async (c) => {
  const g = await gate(c, "moderate");
  if ("err" in g && g.err) return g.err;
  const rows = (await c.env.DB.prepare("SELECT id, target_type, target_id, reason, details, status, created_at FROM content_reports WHERE community_id = ? AND status IN ('open','reviewing') ORDER BY created_at").bind(g.co!.id).all()).results;
  return c.json({ items: rows, nextCursor: null });
});

communities.post("/:id/reports/:rid/:status{reviewing|actioned|dismissed}", async (c) => {
  const g = await gate(c, "moderate");
  if ("err" in g && g.err) return g.err;
  const r = await c.env.DB.prepare("UPDATE content_reports SET status = ? WHERE id = ? AND community_id = ?").bind(c.req.param("status"), c.req.param("rid"), g.co!.id).run();
  if (!r.meta.changes) return c.json({ error: "not_found" }, 404);
  const rep = await c.env.DB.prepare("SELECT reporter_id, target_type, target_id FROM content_reports WHERE id = ?").bind(c.req.param("rid")).first<{ reporter_id: string; target_type: string; target_id: string }>();
  if (rep) c.executionCtx.waitUntil(notify(c.env, { userId: rep.reporter_id, type: "report_update", targetType: rep.target_type, targetId: rep.target_id, data: { status: c.req.param("status") } }));
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- channels (typed; realtime via the existing ConversationRoom)
communities.get("/:id/channels", async (c) => {
  const g = await gate(c);
  if ("err" in g && g.err) return g.err;
  if (!g.me && g.co!.visibility !== "public") return c.json({ error: "not_found" }, 404);
  const rows = (await c.env.DB.prepare("SELECT id, name, kind, mods_only_post, position, conversation_id FROM channels WHERE community_id = ? ORDER BY position, created_at").bind(g.co!.id).all()).results;
  return c.json({ items: rows.map((r) => ({ ...r, mods_only_post: !!r.mods_only_post, conversation_id: g.me ? r.conversation_id : null })), nextCursor: null });
});

const channelSchema = z.object({
  name: z.string().trim().toLowerCase().regex(/^[\p{L}\p{N}-]{1,30}$/u),
  kind: z.enum(["general", "announcements", "questions", "media", "resources", "custom"]).default("custom"),
  mods_only_post: z.boolean().optional(),
});

communities.post("/:id/channels", async (c) => {
  const g = await gate(c, "manage_channels");
  if ("err" in g && g.err) return g.err;
  const body = await parseBody(c, channelSchema);
  if (isResponse(body)) return body;
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM channels WHERE community_id = ?").bind(g.co!.id).first<{ n: number }>();
  if ((n?.n ?? 0) >= 30) return c.json({ error: "too_many_channels" }, 400);
  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO channels (id, community_id, name, kind, mods_only_post, position, created_at) VALUES (?,?,?,?,?,?,?)")
    .bind(id, g.co!.id, body.name, body.kind, Number(body.mods_only_post ?? body.kind === "announcements"), n?.n ?? 0, Date.now())
    .run();
  return c.json({ channel: { id, ...body } }, 201);
});

communities.delete("/:id/channels/:chid", async (c) => {
  const g = await gate(c, "manage_channels");
  if ("err" in g && g.err) return g.err;
  await c.env.DB.prepare("DELETE FROM channels WHERE id = ? AND community_id = ?").bind(c.req.param("chid"), g.co!.id).run();
  return c.json({ ok: true });
});

/** Open a channel's chat: lazily creates its GROUP conversation and adds the member to it (realtime via ConversationRoom). */
communities.post("/:id/channels/:chid/open", async (c) => {
  const g = await gate(c);
  if ("err" in g && g.err) return g.err;
  if (!g.me) return c.json({ error: "not_a_member" }, 403);
  const db = c.env.DB;
  const ch = await db.prepare("SELECT id, name, conversation_id, mods_only_post FROM channels WHERE id = ? AND community_id = ?").bind(c.req.param("chid"), g.co!.id).first<{ id: string; name: string; conversation_id: string | null; mods_only_post: number }>();
  if (!ch) return c.json({ error: "not_found" }, 404);
  const me = c.get("user").id;
  const now = Date.now();
  let cid = ch.conversation_id;
  if (!cid) {
    cid = crypto.randomUUID();
    await db.batch([
      db.prepare("INSERT INTO conversations (id, kind, title, created_by, created_at) VALUES (?, 'GROUP', ?, ?, ?)").bind(cid, `${g.co!.name} · #${ch.name}`, g.co!.owner_id, now),
      db.prepare("UPDATE channels SET conversation_id = ? WHERE id = ? AND conversation_id IS NULL").bind(cid, ch.id),
    ]);
    cid = (await db.prepare("SELECT conversation_id FROM channels WHERE id = ?").bind(ch.id).first<{ conversation_id: string }>())!.conversation_id;
  }
  const role = RANK[g.me.role] >= RANK.admin ? "ADMIN" : "MEMBER";
  await db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?,?,?,?) ON CONFLICT DO NOTHING").bind(cid, me, role, now).run();
  return c.json({ conversation_id: cid, mods_only_post: !!ch.mods_only_post, can_post: !ch.mods_only_post || can(g.me, "moderate") });
});

// ---------------------------------------------------------------- files tab (images from community posts)
communities.get("/:id/files", async (c) => {
  const g = await gate(c);
  if ("err" in g && g.err) return g.err;
  const me = c.get("user").id;
  const q = new Q();
  const rows = (
    await c.env.DB.prepare(
      `SELECT m.id, m.kind, m.mime, m.bytes, m.width, m.height, p.id AS post_id, p.created_at FROM post_media pm JOIN posts p ON p.id = pm.post_id JOIN media m ON m.id = pm.media_id
        WHERE p.community_id = ${q.p(g.co!.id)} AND m.deleted_at IS NULL AND ${visibleTo(q, me)} ORDER BY p.created_at DESC LIMIT 60`,
    )
      .bind(...q.binds)
      .all<{ id: string; kind: string; mime: string; bytes: number; width: number; height: number; post_id: string; created_at: number }>()
  ).results;
  return c.json({ items: await Promise.all(rows.map(async (r) => ({ ...r, url: await signedMediaUrl(c.env, r.id, "full"), thumb_url: await signedMediaUrl(c.env, r.id, "thumb") }))), nextCursor: null });
});

