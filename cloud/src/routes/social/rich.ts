/** Session D routes: stories, short videos, events, marketplace, polls, collections. */
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv, Env } from "../../lib/types";
import { parseBody, isResponse } from "../../lib/validate";
import { Q, decodeCursor, encodeCursor, pageLimit } from "../../social/sql";
import { eventVisibleTo, listingVisibleTo, postVisible, storyVisible, storyVisibleTo, videoVisibleTo, visibleTo } from "../../social/visibility";
import { briefUsers, hydratePosts, type PostRow } from "../../social/hydrate";
import { r2Enabled, signedMediaUrl } from "../../social/media";
import { notify } from "../../social/notify";
import { limited } from "../../social/limits";
import { memberState } from "../../social/communityPermissions";
import { openDirect, sendSystemCard } from "../../social/dm";
import { buildIcs, googleCalendarUrl, isValidTimeZone, rsvpOutcome, validateVote } from "../../social/rich";
import { ftsQuery } from "./discovery";

export const stories = new Hono<AppEnv>();
export const videos = new Hono<AppEnv>();
export const events = new Hono<AppEnv>();
export const market = new Hono<AppEnv>();
export const polls = new Hono<AppEnv>();
export const collections = new Hono<AppEnv>();

const ownsMedia = async (db: D1Database, ids: string[], me: string, kind: "image" | "video") => {
  if (!ids.length) return true;
  const q = new Q();
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM media WHERE id IN ${q.list(ids)} AND owner_id = ${q.p(me)} AND kind = ${q.p(kind)} AND deleted_at IS NULL`).bind(...q.binds).first<{ n: number }>();
  return r?.n === new Set(ids).size;
};

// ================================================================ STORIES (24 h, viewer list owner-only)
const storySchema = z.object({
  kind: z.enum(["image", "text", "video"]),
  media_id: z.string().uuid().optional(),
  text: z.string().max(500).optional(),
  bg: z.enum(["violet", "teal", "sunset", "night", "rose", "lime"]).default("violet"),
  font_size: z.number().int().min(14).max(64).default(28),
  overlays: z.array(z.object({ emoji: z.string().min(1).max(8), x: z.number().min(0).max(1), y: z.number().min(0).max(1), scale: z.number().min(0.5).max(3).default(1) })).max(10).default([]),
  audience: z.enum(["public", "followers", "friends", "close_friends"]).default("followers"),
  expires_in_minutes: z.number().int().min(1).max(1440).default(1440),
});

stories.post("/", async (c) => {
  const lim = await limited(c, "post");
  if (lim) return lim;
  const b = await parseBody(c, storySchema);
  if (isResponse(b)) return b;
  const me = c.get("user").id;
  if (b.kind === "text" && !b.text?.trim()) return c.json({ error: "text_required" }, 400);
  if (b.kind !== "text" && (!b.media_id || !(await ownsMedia(c.env.DB, [b.media_id], me, b.kind === "video" ? "video" : "image")))) return c.json({ error: "invalid_media" }, 400);
  const id = crypto.randomUUID();
  const now = Date.now();
  await c.env.DB.prepare("INSERT INTO stories (id, author_id, kind, media_id, text, bg, font_size, overlays, audience, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .bind(id, me, b.kind, b.media_id ?? null, b.text ?? null, b.bg, b.font_size, JSON.stringify(b.overlays), b.audience, now, now + b.expires_in_minutes * 60_000)
    .run();
  return c.json({ story: { id, expires_at: now + b.expires_in_minutes * 60_000 } }, 201);
});

/** Tray: your own first, then authors with unseen stories, then most recent. */
stories.get("/tray", async (c) => {
  const me = c.get("user").id;
  const q = new Q();
  const sql = `SELECT s.author_id, COUNT(*) AS n, MAX(s.created_at) AS latest,
      SUM(NOT EXISTS (SELECT 1 FROM story_views sv WHERE sv.story_id = s.id AND sv.viewer_id = ${q.p(me)})) AS unseen
    FROM stories s WHERE ${storyVisibleTo(q, me)} GROUP BY s.author_id
    ORDER BY (s.author_id = ${q.p(me)}) DESC, (unseen > 0) DESC, latest DESC LIMIT 50`;
  const rows = (await c.env.DB.prepare(sql).bind(...q.binds).all<{ author_id: string; n: number; latest: number; unseen: number }>()).results;
  const users = await briefUsers(c.env, rows.map((r) => r.author_id));
  return c.json({ items: rows.map((r) => ({ author: users.get(r.author_id), count: r.n, unseen: r.author_id === me ? 0 : r.unseen, latest_at: r.latest, mine: r.author_id === me })) });
});

stories.get("/user/:id", async (c) => {
  const me = c.get("user").id;
  const q = new Q();
  const rows = (
    await c.env.DB.prepare(
      `SELECT s.*, EXISTS (SELECT 1 FROM story_views sv WHERE sv.story_id = s.id AND sv.viewer_id = ${q.p(me)}) AS seen,
         (SELECT COUNT(*) FROM story_views sv2 WHERE sv2.story_id = s.id) AS views
       FROM stories s WHERE s.author_id = ${q.p(c.req.param("id"))} AND ${storyVisibleTo(q, me)} ORDER BY s.created_at`,
    )
      .bind(...q.binds)
      .all<{ id: string; author_id: string; kind: string; media_id: string | null; text: string | null; bg: string; font_size: number; overlays: string; audience: string; created_at: number; expires_at: number; seen: number; views: number }>()
  ).results;
  const users = await briefUsers(c.env, [c.req.param("id")]);
  return c.json({
    author: users.get(c.req.param("id")) ?? null,
    items: await Promise.all(
      rows.map(async (s) => ({
        id: s.id,
        kind: s.kind,
        text: s.text,
        bg: s.bg,
        font_size: s.font_size,
        overlays: JSON.parse(s.overlays),
        audience: s.audience,
        created_at: s.created_at,
        expires_at: s.expires_at,
        seen: !!s.seen,
        media_url: await signedMediaUrl(c.env, s.media_id, "full"),
        view_count: s.author_id === me ? s.views : undefined, // only the owner sees counts
      })),
    ),
  });
});

stories.post("/:id/view", async (c) => {
  const me = c.get("user").id;
  const id = c.req.param("id");
  if (!(await storyVisible(c.env.DB, me, id))) return c.json({ error: "not_found" }, 404);
  await c.env.DB.prepare("INSERT OR IGNORE INTO story_views (story_id, viewer_id, viewed_at) SELECT id, ?, ? FROM stories WHERE id = ? AND author_id <> ?").bind(me, Date.now(), id, me).run();
  return c.json({ ok: true });
});

stories.get("/:id/viewers", async (c) => {
  const s = await c.env.DB.prepare("SELECT author_id FROM stories WHERE id = ?").bind(c.req.param("id")).first<{ author_id: string }>();
  if (!s || s.author_id !== c.get("user").id) return c.json({ error: "not_found" }, 404); // nobody but the owner
  const rows = (await c.env.DB.prepare("SELECT viewer_id, viewed_at FROM story_views WHERE story_id = ? ORDER BY viewed_at DESC").bind(c.req.param("id")).all<{ viewer_id: string; viewed_at: number }>()).results;
  const users = await briefUsers(c.env, rows.map((r) => r.viewer_id));
  return c.json({ items: rows.map((r) => ({ user: users.get(r.viewer_id), viewed_at: r.viewed_at })), nextCursor: null });
});

stories.post("/:id/reply", async (c) => {
  const me = c.get("user").id;
  const id = c.req.param("id");
  if (!(await storyVisible(c.env.DB, me, id))) return c.json({ error: "not_found" }, 404);
  const b = await parseBody(c, z.object({ text: z.string().trim().min(1).max(1000) }));
  if (isResponse(b)) return b;
  const s = (await c.env.DB.prepare("SELECT author_id, kind, text FROM stories WHERE id = ?").bind(id).first<{ author_id: string; kind: string; text: string | null }>())!;
  const dm = await openDirect(c.env, me, s.author_id);
  if ("error" in dm) return c.json({ error: dm.error }, dm.status);
  const message = await sendSystemCard(c.env, dm.id, me, b.text, { story_reply: { story_id: id, kind: s.kind, preview: s.text?.slice(0, 80) ?? null } });
  c.executionCtx.waitUntil(notify(c.env, { userId: s.author_id, type: "story_reply", actorId: me, targetType: "story", targetId: id }));
  return c.json({ conversation_id: dm.id, message }, 201);
});

stories.delete("/:id", async (c) => {
  const r = await c.env.DB.prepare("DELETE FROM stories WHERE id = ? AND author_id = ?").bind(c.req.param("id"), c.get("user").id).run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

// ================================================================ SHORT VIDEOS (storage requires R2)
videos.post("/", async (c) => {
  const b = await parseBody(c, z.object({ media_id: z.string().uuid(), caption: z.string().max(2200).default(""), audience: z.enum(["public", "followers", "friends"]).default("public") }));
  if (isResponse(b)) return b;
  const me = c.get("user").id;
  if (!(await ownsMedia(c.env.DB, [b.media_id], me, "video"))) return c.json({ error: "invalid_media" }, 400);
  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO videos (id, author_id, media_id, caption, audience, created_at) VALUES (?,?,?,?,?,?)").bind(id, me, b.media_id, b.caption, b.audience, Date.now()).run();
  return c.json({ video: { id } }, 201);
});

videos.get("/feed", async (c) => {
  const me = c.get("user").id;
  const limit = pageLimit(c.req.query("limit"), 10, 20);
  const cur = decodeCursor<{ t: number; id: string }>(c.req.query("cursor"));
  const q = new Q();
  const rows = (
    await c.env.DB.prepare(
      `SELECT v.* FROM videos v WHERE ${videoVisibleTo(q, me)} ${cur ? `AND (v.created_at, v.id) < (${q.p(cur.t)}, ${q.p(cur.id)})` : ""} ORDER BY v.created_at DESC, v.id DESC LIMIT ${q.p(limit)}`,
    )
      .bind(...q.binds)
      .all<{ id: string; author_id: string; media_id: string; caption: string; view_count: number; reaction_count: number; comment_count: number; created_at: number }>()
  ).results;
  const users = await briefUsers(c.env, rows.map((r) => r.author_id));
  const last = rows[rows.length - 1];
  return c.json({
    storage_available: true, // R2 or the free D1 chunk store
    items: await Promise.all(rows.map(async (v) => ({ ...v, author: users.get(v.author_id), url: await signedMediaUrl(c.env, v.media_id, "full"), poster_url: await signedMediaUrl(c.env, v.media_id, "thumb") }))),
    nextCursor: rows.length === limit && last ? encodeCursor({ t: last.created_at, id: last.id }) : null,
  });
});

videos.post("/:id/view", async (c) => {
  const me = c.get("user").id;
  const q = new Q();
  if (!(await c.env.DB.prepare(`SELECT 1 FROM videos v WHERE v.id = ${q.p(c.req.param("id"))} AND ${videoVisibleTo(q, me)}`).bind(...q.binds).first())) return c.json({ error: "not_found" }, 404);
  const day = new Date().toISOString().slice(0, 10);
  const r = await c.env.DB.prepare("INSERT OR IGNORE INTO video_views (video_id, viewer_id, day) VALUES (?,?,?)").bind(c.req.param("id"), me, day).run();
  if (r.meta.changes) await c.env.DB.prepare("UPDATE videos SET view_count = view_count + 1 WHERE id = ?").bind(c.req.param("id")).run();
  return c.json({ counted: !!r.meta.changes });
});

videos.delete("/:id", async (c) => {
  const r = await c.env.DB.prepare("UPDATE videos SET deleted_at = ? WHERE id = ? AND author_id = ? AND deleted_at IS NULL").bind(Date.now(), c.req.param("id"), c.get("user").id).run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

// ================================================================ EVENTS (UTC ISO + IANA tz, capacity/waitlist, .ics)
interface EventRow {
  id: string;
  organizer_user_id: string;
  community_id: string | null;
  title: string;
  description: string;
  cover_media_id: string | null;
  starts_at: string;
  ends_at: string;
  timezone: string;
  format: string;
  venue: string | null;
  meeting_url: string | null;
  visibility: string;
  capacity: number | null;
  created_at: number;
}

const isoUtc = z.string().refine((s) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(s) && !isNaN(Date.parse(s)), "UTC ISO (…Z) required");
const eventSchema = z
  .object({
    title: z.string().trim().min(3).max(120),
    description: z.string().max(5000).default(""),
    starts_at: isoUtc,
    ends_at: isoUtc,
    timezone: z.string().refine(isValidTimeZone, "IANA time zone required"),
    format: z.enum(["in_person", "online", "hybrid"]),
    venue: z.string().trim().max(200).nullable().optional(),
    meeting_url: z.string().url().max(500).refine((u) => u.startsWith("https://"), "https only").nullable().optional(),
    visibility: z.enum(["public", "followers", "friends", "private"]).default("public"),
    capacity: z.number().int().min(1).max(100000).nullable().optional(),
    community_id: z.string().uuid().nullable().optional(),
  })
  .refine((e) => Date.parse(e.ends_at) > Date.parse(e.starts_at), { message: "ends_at must be after starts_at" });

async function presentEvent(env: Env, me: string, e: EventRow) {
  const db = env.DB;
  const [counts, mine] = await db.batch([
    db.prepare("SELECT status, COUNT(*) AS n FROM event_attendees WHERE event_id = ? GROUP BY status").bind(e.id),
    db.prepare("SELECT status FROM event_attendees WHERE event_id = ? AND user_id = ?").bind(e.id, me),
  ]);
  const by = Object.fromEntries((counts.results as { status: string; n: number }[]).map((r) => [r.status, r.n]));
  const status = (mine.results[0] as { status: string } | undefined)?.status ?? null;
  const isOrg = e.organizer_user_id === me;
  // meeting link: private events only reveal it to going/interested attendees (and the organizer)
  const showLink = e.visibility !== "private" || isOrg || status === "going" || status === "interested";
  const org = await briefUsers(env, [e.organizer_user_id]);
  const ics = { ...e, meeting_url: showLink ? e.meeting_url : null };
  return {
    ...e,
    meeting_url: showLink ? e.meeting_url : null,
    meeting_url_hidden: !showLink && !!e.meeting_url,
    cover_url: await signedMediaUrl(env, e.cover_media_id, "full"),
    organizer: org.get(e.organizer_user_id),
    counts: { going: by.going ?? 0, interested: by.interested ?? 0, waitlist: by.waitlist ?? 0 },
    my_status: status,
    is_organizer: isOrg,
    google_calendar_url: googleCalendarUrl(ics),
  };
}

async function loadEvent(env: Env, me: string, id: string) {
  const q = new Q();
  return env.DB.prepare(`SELECT e.* FROM events e WHERE e.id = ${q.p(id)} AND ${eventVisibleTo(q, me)}`).bind(...q.binds).first<EventRow>();
}

events.post("/", async (c) => {
  const lim = await limited(c, "post");
  if (lim) return lim;
  const b = await parseBody(c, eventSchema);
  if (isResponse(b)) return b;
  const me = c.get("user").id;
  if (b.community_id && !(await memberState(c.env.DB, b.community_id, me))) return c.json({ error: "not_a_member" }, 403);
  const id = crypto.randomUUID();
  await c.env.DB.batch([
    c.env.DB.prepare(
      "INSERT INTO events (id, organizer_user_id, community_id, title, description, starts_at, ends_at, timezone, format, venue, meeting_url, visibility, capacity, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).bind(id, me, b.community_id ?? null, b.title, b.description, new Date(b.starts_at).toISOString(), new Date(b.ends_at).toISOString(), b.timezone, b.format, b.venue ?? null, b.meeting_url ?? null, b.visibility, b.capacity ?? null, Date.now()),
    c.env.DB.prepare("INSERT INTO event_attendees (event_id, user_id, status, updated_at) VALUES (?,?, 'going', ?)").bind(id, me, Date.now()),
  ]);
  return c.json({ event: await presentEvent(c.env, me, (await loadEvent(c.env, me, id))!) }, 201);
});

events.get("/", async (c) => {
  const me = c.get("user").id;
  const list = c.req.query("list") ?? "upcoming";
  const limit = pageLimit(c.req.query("limit"), 20);
  const off = decodeCursor<{ o: number }>(c.req.query("cursor"))?.o ?? 0;
  const nowIso = new Date().toISOString();
  const q = new Q();
  const where =
    list === "mine"
      ? `AND (e.organizer_user_id = ${q.p(me)} OR EXISTS (SELECT 1 FROM event_attendees a WHERE a.event_id = e.id AND a.user_id = ${q.p(me)} AND a.status IN ('going','interested','waitlist')))`
      : list === "communities"
        ? `AND e.community_id IN (SELECT community_id FROM community_members WHERE user_id = ${q.p(me)})`
        : "";
  const order =
    list === "popular"
      ? `(SELECT COUNT(*) FROM event_attendees a WHERE a.event_id = e.id AND a.status = 'going' AND a.updated_at > ${q.p(Date.now() - 7 * 86_400_000)}) DESC, e.starts_at`
      : "e.starts_at";
  const sql = `SELECT e.* FROM events e WHERE ${eventVisibleTo(q, me)} AND e.ends_at > ${q.p(nowIso)} ${where} ORDER BY ${order} LIMIT ${q.p(limit)} OFFSET ${q.p(off)}`;
  const rows = (await c.env.DB.prepare(sql).bind(...q.binds).all<EventRow>()).results;
  return c.json({ items: await Promise.all(rows.map((e) => presentEvent(c.env, me, e))), nextCursor: rows.length === limit ? encodeCursor({ o: off + limit }) : null });
});

events.get("/:id", async (c) => {
  const e = await loadEvent(c.env, c.get("user").id, c.req.param("id"));
  return e ? c.json({ event: await presentEvent(c.env, c.get("user").id, e) }) : c.json({ error: "not_found" }, 404);
});

events.patch("/:id", async (c) => {
  const me = c.get("user").id;
  const e = await loadEvent(c.env, me, c.req.param("id"));
  if (!e) return c.json({ error: "not_found" }, 404);
  if (e.organizer_user_id !== me) return c.json({ error: "forbidden" }, 403);
  const b = await parseBody(c, z.object({ title: z.string().trim().min(3).max(120).optional(), description: z.string().max(5000).optional(), venue: z.string().max(200).nullable().optional(), capacity: z.number().int().min(1).nullable().optional() }));
  if (isResponse(b)) return b;
  await c.env.DB.prepare("UPDATE events SET title = COALESCE(?, title), description = COALESCE(?, description), venue = COALESCE(?, venue), capacity = COALESCE(?, capacity) WHERE id = ?")
    .bind(b.title ?? null, b.description ?? null, b.venue ?? null, b.capacity ?? null, e.id)
    .run();
  return c.json({ event: await presentEvent(c.env, me, (await loadEvent(c.env, me, e.id))!) });
});

events.delete("/:id", async (c) => {
  const r = await c.env.DB.prepare("UPDATE events SET deleted_at = ? WHERE id = ? AND organizer_user_id = ? AND deleted_at IS NULL").bind(Date.now(), c.req.param("id"), c.get("user").id).run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

events.put("/:id/rsvp", async (c) => {
  const me = c.get("user").id;
  const e = await loadEvent(c.env, me, c.req.param("id"));
  if (!e) return c.json({ error: "not_found" }, 404);
  const b = await parseBody(c, z.object({ status: z.enum(["going", "interested", "not_going"]) }));
  if (isResponse(b)) return b;
  const db = c.env.DB;
  const prev = (await db.prepare("SELECT status FROM event_attendees WHERE event_id = ? AND user_id = ?").bind(e.id, me).first<{ status: string }>())?.status;
  const going = (await db.prepare("SELECT COUNT(*) AS n FROM event_attendees WHERE event_id = ? AND status = 'going'").bind(e.id).first<{ n: number }>())!.n;
  const status = rsvpOutcome(b.status, e.capacity, going, prev === "going");
  await db.prepare("INSERT INTO event_attendees (event_id, user_id, status, updated_at) VALUES (?,?,?,?) ON CONFLICT(event_id, user_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at")
    .bind(e.id, me, status, Date.now())
    .run();
  // a seat freed up → promote the earliest waitlisted attendee
  if (prev === "going" && status !== "going" && e.capacity)
    await db.prepare("UPDATE event_attendees SET status = 'going', updated_at = ? WHERE event_id = ? AND user_id = (SELECT user_id FROM event_attendees WHERE event_id = ? AND status = 'waitlist' ORDER BY updated_at LIMIT 1)")
      .bind(Date.now(), e.id, e.id)
      .run();
  return c.json({ status, event: await presentEvent(c.env, me, e) });
});

events.post("/:id/invite", async (c) => {
  const me = c.get("user").id;
  const e = await loadEvent(c.env, me, c.req.param("id"));
  if (!e) return c.json({ error: "not_found" }, 404);
  const b = await parseBody(c, z.object({ user_ids: z.array(z.string().uuid()).min(1).max(50) }));
  if (isResponse(b)) return b;
  for (const uid of new Set(b.user_ids)) {
    if (uid === me) continue;
    await c.env.DB.prepare("INSERT OR IGNORE INTO event_invites (event_id, inviter_id, invitee_id, created_at) VALUES (?,?,?,?)").bind(e.id, me, uid, Date.now()).run();
    c.executionCtx.waitUntil(notify(c.env, { userId: uid, type: "event_invite", actorId: me, targetType: "event", targetId: e.id, data: { title: e.title } }));
  }
  return c.json({ ok: true });
});

events.get("/:id/attendees", async (c) => {
  const me = c.get("user").id;
  const e = await loadEvent(c.env, me, c.req.param("id"));
  if (!e) return c.json({ error: "not_found" }, 404);
  const status = c.req.query("status") ?? "going";
  const rows = (await c.env.DB.prepare("SELECT user_id FROM event_attendees WHERE event_id = ? AND status = ? ORDER BY updated_at LIMIT 200").bind(e.id, status).all<{ user_id: string }>()).results;
  const users = await briefUsers(c.env, rows.map((r) => r.user_id));
  return c.json({ items: rows.map((r) => users.get(r.user_id)).filter(Boolean), nextCursor: null });
});

events.get("/:id/ics", async (c) => {
  const me = c.get("user").id;
  const e = await loadEvent(c.env, me, c.req.param("id"));
  if (!e) return c.json({ error: "not_found" }, 404);
  const p = await presentEvent(c.env, me, e);
  return new Response(buildIcs({ ...e, meeting_url: p.meeting_url }), {
    headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": `attachment; filename="nexora-event-${e.id.slice(0, 8)}.ics"` },
  });
});

// ================================================================ MARKETPLACE (no payments, ever)
const listingSchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().max(5000).default(""),
  category: z.enum(["electronics", "books", "clothing", "furniture", "accessories", "other"]),
  price_minor: z.number().int().min(0).max(1_000_000_000_000),
  currency: z.string().regex(/^[A-Z]{3}$/).default("KRW"),
  condition: z.enum(["new", "like_new", "good", "fair"]),
  location_text: z.string().trim().max(100).nullable().optional(),
  media_ids: z.array(z.string().uuid()).max(8).default([]),
});

async function presentListings(env: Env, me: string, rows: { id: string; seller_id: string }[]) {
  if (!rows.length) return [];
  const q = new Q(), q2 = new Q();
  const ids = rows.map((r) => r.id);
  const [media, saved] = await env.DB.batch([
    env.DB.prepare(`SELECT listing_id, media_id, position FROM listing_media WHERE listing_id IN ${q.list(ids)} ORDER BY listing_id, position`).bind(...q.binds),
    env.DB.prepare(`SELECT target_id FROM saved_items WHERE user_id = ${q2.p(me)} AND target_type = 'listing' AND target_id IN ${q2.list(ids)}`).bind(...q2.binds),
  ]);
  const users = await briefUsers(env, rows.map((r) => r.seller_id));
  const savedSet = new Set((saved.results as { target_id: string }[]).map((r) => r.target_id));
  return Promise.all(
    rows.map(async (r) => ({
      ...r,
      seller: users.get(r.seller_id),
      is_seller: r.seller_id === me,
      saved: savedSet.has(r.id),
      images: await Promise.all(
        (media.results as { listing_id: string; media_id: string }[]).filter((m) => m.listing_id === r.id).map(async (m) => ({ id: m.media_id, url: await signedMediaUrl(env, m.media_id, "full"), thumb_url: await signedMediaUrl(env, m.media_id, "thumb") })),
      ),
    })),
  );
}

market.post("/listings", async (c) => {
  const lim = await limited(c, "post");
  if (lim) return lim;
  const b = await parseBody(c, listingSchema);
  if (isResponse(b)) return b;
  const me = c.get("user").id;
  if (!(await ownsMedia(c.env.DB, b.media_ids, me, "image"))) return c.json({ error: "invalid_media" }, 400);
  const id = crypto.randomUUID();
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO marketplace_listings (id, seller_id, title, description, category, price_minor, currency, condition, location_text, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").bind(id, me, b.title, b.description, b.category, b.price_minor, b.currency, b.condition, b.location_text ?? null, now, now),
    ...b.media_ids.map((m, i) => c.env.DB.prepare("INSERT INTO listing_media (listing_id, media_id, position) VALUES (?,?,?)").bind(id, m, i)),
  ]);
  const row = (await c.env.DB.prepare("SELECT * FROM marketplace_listings WHERE id = ?").bind(id).first<{ id: string; seller_id: string }>())!;
  return c.json({ listing: (await presentListings(c.env, me, [row]))[0] }, 201);
});

market.get("/listings", async (c) => {
  const me = c.get("user").id;
  const limit = pageLimit(c.req.query("limit"), 24);
  const off = decodeCursor<{ o: number }>(c.req.query("cursor"))?.o ?? 0;
  const q = new Q();
  const f: string[] = [listingVisibleTo(q, me)];
  const text = c.req.query("q");
  const fts = text && text.trim().length >= 2 ? ftsQuery(text) : null;
  if (fts) f.push(`l.rowid IN (SELECT rowid FROM listings_fts WHERE listings_fts MATCH ${q.p(fts)})`);
  const cat = c.req.query("category");
  if (cat) f.push(`l.category = ${q.p(cat)}`);
  const cond = c.req.query("condition");
  if (cond) f.push(`l.condition = ${q.p(cond)}`);
  const avail = c.req.query("availability");
  if (avail) f.push(`l.availability = ${q.p(avail)}`);
  const min = Number(c.req.query("min")), max = Number(c.req.query("max"));
  if (Number.isFinite(min) && c.req.query("min")) f.push(`l.price_minor >= ${q.p(min)}`);
  if (Number.isFinite(max) && c.req.query("max")) f.push(`l.price_minor <= ${q.p(max)}`);
  const seller = c.req.query("seller");
  if (seller) f.push(`l.seller_id = ${q.p(seller)}`);
  const sort = { price_asc: "l.price_minor ASC, l.id", price_desc: "l.price_minor DESC, l.id", newest: "l.created_at DESC, l.id" }[c.req.query("sort") ?? "newest"] ?? "l.created_at DESC, l.id";
  const rows = (await c.env.DB.prepare(`SELECT l.* FROM marketplace_listings l WHERE ${f.join(" AND ")} ORDER BY ${sort} LIMIT ${q.p(limit)} OFFSET ${q.p(off)}`).bind(...q.binds).all<{ id: string; seller_id: string }>()).results;
  return c.json({ items: await presentListings(c.env, me, rows), nextCursor: rows.length === limit ? encodeCursor({ o: off + limit }) : null });
});

async function loadListing(env: Env, me: string, id: string) {
  const q = new Q();
  return env.DB.prepare(`SELECT l.* FROM marketplace_listings l WHERE l.id = ${q.p(id)} AND ${listingVisibleTo(q, me)}`).bind(...q.binds).first<{ id: string; seller_id: string; title: string; price_minor: number; currency: string; availability: string }>();
}

market.get("/listings/:id", async (c) => {
  const l = await loadListing(c.env, c.get("user").id, c.req.param("id"));
  return l ? c.json({ listing: (await presentListings(c.env, c.get("user").id, [l]))[0] }) : c.json({ error: "not_found" }, 404);
});

market.patch("/listings/:id", async (c) => {
  const me = c.get("user").id;
  const l = await loadListing(c.env, me, c.req.param("id"));
  if (!l) return c.json({ error: "not_found" }, 404);
  if (l.seller_id !== me) return c.json({ error: "forbidden" }, 403);
  const b = await parseBody(c, listingSchema.partial().omit({ media_ids: true }).extend({ availability: z.enum(["available", "reserved", "sold"]).optional() }));
  if (isResponse(b)) return b;
  const sets: string[] = ["updated_at = ?"], vals: unknown[] = [Date.now()];
  for (const [k, v] of Object.entries(b)) if (v !== undefined) (sets.push(`${k} = ?`), vals.push(v));
  await c.env.DB.prepare(`UPDATE marketplace_listings SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, l.id).run();
  const row = (await c.env.DB.prepare("SELECT * FROM marketplace_listings WHERE id = ?").bind(l.id).first<{ id: string; seller_id: string }>())!;
  return c.json({ listing: (await presentListings(c.env, me, [row]))[0] });
});

market.delete("/listings/:id", async (c) => {
  const r = await c.env.DB.prepare("UPDATE marketplace_listings SET deleted_at = ? WHERE id = ? AND seller_id = ? AND deleted_at IS NULL").bind(Date.now(), c.req.param("id"), c.get("user").id).run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

market.post("/listings/:id/message", async (c) => {
  const me = c.get("user").id;
  const l = await loadListing(c.env, me, c.req.param("id"));
  if (!l) return c.json({ error: "not_found" }, 404);
  if (l.seller_id === me) return c.json({ error: "own_listing" }, 400);
  const dm = await openDirect(c.env, me, l.seller_id);
  if ("error" in dm) return c.json({ error: dm.error }, dm.status);
  const thumb = (await c.env.DB.prepare("SELECT media_id FROM listing_media WHERE listing_id = ? ORDER BY position LIMIT 1").bind(l.id).first<{ media_id: string }>())?.media_id;
  const message = await sendSystemCard(c.env, dm.id, me, `Hi! Is "${l.title}" still available?`, {
    listing: { id: l.id, title: l.title, price_minor: l.price_minor, currency: l.currency, availability: l.availability, thumb_media_id: thumb ?? null },
  });
  return c.json({ conversation_id: dm.id, message }, 201);
});

// ================================================================ POLLS (attached to posts)
async function pollContext(env: Env, me: string, pollId: string) {
  const post = await env.DB.prepare("SELECT id FROM posts WHERE poll_id = ? AND deleted_at IS NULL").bind(pollId).first<{ id: string }>();
  if (!post || !(await postVisible(env.DB, me, post.id))) return null;
  return env.DB.prepare("SELECT * FROM polls WHERE id = ?").bind(pollId).first<{ id: string; question: string; multi: number; anonymous: number; closes_at: number | null }>();
}

async function pollResults(env: Env, me: string, p: { id: string; question: string; multi: number; anonymous: number; closes_at: number | null }) {
  const [opts, mine, total] = await env.DB.batch([
    env.DB.prepare("SELECT id, label, position, vote_count FROM poll_options WHERE poll_id = ? ORDER BY position").bind(p.id),
    env.DB.prepare("SELECT option_id FROM poll_votes WHERE poll_id = ? AND user_id = ?").bind(p.id, me),
    env.DB.prepare("SELECT COUNT(DISTINCT user_id) AS n FROM poll_votes WHERE poll_id = ?").bind(p.id),
  ]);
  const closed = !!p.closes_at && p.closes_at <= Date.now();
  const myVotes = (mine.results as { option_id: string }[]).map((r) => r.option_id);
  const options = opts.results as { id: string; label: string; position: number; vote_count: number }[];
  let voters: Record<string, unknown[]> | undefined;
  if (!p.anonymous) {
    // never computed for anonymous polls — voter ids don't leave the database
    const q = new Q();
    const rows = (await env.DB.prepare(`SELECT option_id, user_id FROM poll_votes WHERE poll_id = ${q.p(p.id)} ORDER BY created_at LIMIT 300`).bind(...q.binds).all<{ option_id: string; user_id: string }>()).results;
    const users = await briefUsers(env, rows.map((r) => r.user_id));
    voters = {};
    for (const r of rows) (voters[r.option_id] ??= []).push(users.get(r.user_id));
  }
  const showResults = closed || myVotes.length > 0;
  return {
    id: p.id,
    question: p.question,
    multi: !!p.multi,
    anonymous: !!p.anonymous,
    closes_at: p.closes_at,
    closed,
    my_votes: myVotes,
    total_voters: (total.results[0] as { n: number }).n,
    options: options.map((o) => ({ id: o.id, label: o.label, votes: showResults ? o.vote_count : null, voters: showResults && voters ? voters[o.id] ?? [] : undefined })),
  };
}

polls.get("/:id/results", async (c) => {
  const p = await pollContext(c.env, c.get("user").id, c.req.param("id"));
  return p ? c.json({ poll: await pollResults(c.env, c.get("user").id, p) }) : c.json({ error: "not_found" }, 404);
});

polls.put("/:id/vote", async (c) => {
  const me = c.get("user").id;
  const p = await pollContext(c.env, me, c.req.param("id"));
  if (!p) return c.json({ error: "not_found" }, 404);
  if (p.closes_at && p.closes_at <= Date.now()) return c.json({ error: "poll_closed" }, 403);
  const b = await parseBody(c, z.object({ option_ids: z.array(z.string().uuid()).min(1).max(10) }));
  if (isResponse(b)) return b;
  const valid = (await c.env.DB.prepare("SELECT id FROM poll_options WHERE poll_id = ?").bind(p.id).all<{ id: string }>()).results.map((r) => r.id);
  const err = validateVote(b.option_ids, valid, !!p.multi);
  if (err) return c.json({ error: err }, 400);
  const db = c.env.DB;
  // one D1 batch: replace this user's votes, then recount every option (counters never drift)
  await db.batch([
    db.prepare("DELETE FROM poll_votes WHERE poll_id = ? AND user_id = ?").bind(p.id, me),
    ...[...new Set(b.option_ids)].map((o) => db.prepare("INSERT OR IGNORE INTO poll_votes (poll_id, option_id, user_id, created_at) VALUES (?,?,?,?)").bind(p.id, o, me, Date.now())),
    db.prepare("UPDATE poll_options SET vote_count = (SELECT COUNT(*) FROM poll_votes v WHERE v.option_id = poll_options.id) WHERE poll_id = ?").bind(p.id),
  ]);
  return c.json({ poll: await pollResults(c.env, me, p) });
});

export const pollSchema = z.object({
  question: z.string().trim().min(1).max(300),
  options: z.array(z.string().trim().min(1).max(100)).min(2).max(10),
  multi: z.boolean().default(false),
  anonymous: z.boolean().default(false),
  closes_at: z.number().int().nullable().optional(),
});

export function pollStatements(db: D1Database, pollId: string, p: z.output<typeof pollSchema>) {
  return [
    db.prepare("INSERT INTO polls (id, question, multi, anonymous, closes_at, created_at) VALUES (?,?,?,?,?,?)").bind(pollId, p.question, Number(p.multi), Number(p.anonymous), p.closes_at ?? null, Date.now()),
    ...p.options.map((label, i) => db.prepare("INSERT INTO poll_options (id, poll_id, label, position) VALUES (?,?,?,?)").bind(crypto.randomUUID(), pollId, label, i)),
  ];
}

// ================================================================ COLLECTIONS (private by default)
collections.get("/", async (c) => {
  const rows = (
    await c.env.DB.prepare(
      "SELECT co.*, (SELECT COUNT(*) FROM saved_items s WHERE s.collection_id = co.id) AS item_count FROM collections co WHERE co.owner_id = ? ORDER BY co.created_at DESC",
    )
      .bind(c.get("user").id)
      .all()
  ).results;
  return c.json({ items: rows, nextCursor: null });
});

collections.post("/", async (c) => {
  const b = await parseBody(c, z.object({ name: z.string().trim().min(1).max(60), is_private: z.boolean().default(true) }));
  if (isResponse(b)) return b;
  const id = crypto.randomUUID();
  await c.env.DB.prepare("INSERT INTO collections (id, owner_id, name, is_private, created_at) VALUES (?,?,?,?,?)").bind(id, c.get("user").id, b.name, Number(b.is_private), Date.now()).run();
  return c.json({ collection: { id, name: b.name, is_private: b.is_private, item_count: 0 } }, 201);
});

collections.patch("/:id", async (c) => {
  const b = await parseBody(c, z.object({ name: z.string().trim().min(1).max(60).optional(), is_private: z.boolean().optional() }));
  if (isResponse(b)) return b;
  const r = await c.env.DB.prepare("UPDATE collections SET name = COALESCE(?, name), is_private = COALESCE(?, is_private) WHERE id = ? AND owner_id = ?")
    .bind(b.name ?? null, b.is_private === undefined ? null : Number(b.is_private), c.req.param("id"), c.get("user").id)
    .run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

collections.delete("/:id", async (c) => {
  const r = await c.env.DB.prepare("DELETE FROM collections WHERE id = ? AND owner_id = ?").bind(c.req.param("id"), c.get("user").id).run();
  return r.meta.changes ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

/** A private collection is 404 for everyone but its owner; items still pass visibility checks. */
collections.get("/:id", async (c) => {
  const me = c.get("user").id;
  const co = await c.env.DB.prepare("SELECT * FROM collections WHERE id = ?").bind(c.req.param("id")).first<{ id: string; owner_id: string; name: string; is_private: number }>();
  if (!co || (co.is_private && co.owner_id !== me)) return c.json({ error: "not_found" }, 404);
  const ids = (await c.env.DB.prepare("SELECT target_id FROM saved_items WHERE collection_id = ? AND target_type = 'post' ORDER BY created_at DESC LIMIT 50").bind(co.id).all<{ target_id: string }>()).results.map((r) => r.target_id);
  const q = new Q();
  const rows = ids.length ? (await c.env.DB.prepare(`SELECT p.* FROM posts p WHERE p.id IN ${q.list(ids)} AND ${visibleTo(q, me)}`).bind(...q.binds).all<PostRow>()).results : [];
  const posts = new Map((await hydratePosts(c.env, me, rows)).map((p) => [p.id as string, p]));
  return c.json({ collection: { id: co.id, name: co.name, is_private: !!co.is_private, is_owner: co.owner_id === me }, items: ids.map((id) => ({ target_id: id, item: posts.get(id) ?? null, unavailable: !posts.has(id) })) });
});
