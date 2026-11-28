/**
 * Turns post rows into API objects with ONE batched D1 round trip (authors, media, reaction summary,
 * viewer reaction, saved flag) — no N+1. Shared originals are re-checked with visibleTo() in a
 * single extra query only when the page contains shares.
 */
import type { Env } from "../lib/types";
import { Q } from "./sql";
import { visibleTo } from "./visibility";
import { signedMediaUrl } from "./media";

export interface PostRow {
  id: string;
  author_id: string;
  community_id: string | null;
  kind: string;
  body: string;
  link_url: string | null;
  location_text: string | null;
  audience: string;
  shared_post_id: string | null;
  poll_id: string | null;
  event_id: string | null;
  reaction_count: number;
  comment_count: number;
  share_count: number;
  created_at: number;
  edited_at: number | null;
  post_type?: string | null;
  pinned_at?: number | null;
  locked_at?: number | null;
}

export interface UserBrief {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  verified: boolean;
}

export async function briefUsers(env: Env, ids: string[]): Promise<Map<string, UserBrief>> {
  const uniq = [...new Set(ids)];
  if (!uniq.length) return new Map();
  const q = new Q();
  const rs = await env.DB.prepare(`SELECT id, username, display_name, avatar_media_id, verified FROM users WHERE id IN ${q.list(uniq)}`)
    .bind(...q.binds)
    .all<{ id: string; username: string; display_name: string; avatar_media_id: string | null; verified: number }>();
  return toBriefMap(env, rs.results);
}

async function toBriefMap(env: Env, rows: { id: string; username: string; display_name: string; avatar_media_id: string | null; verified: number }[]) {
  const out = new Map<string, UserBrief>();
  for (const u of rows)
    out.set(u.id, { id: u.id, username: u.username, display_name: u.display_name, avatar_url: await signedMediaUrl(env, u.avatar_media_id, "thumb"), verified: !!u.verified });
  return out;
}

export async function hydratePosts(env: Env, viewer: string, rows: PostRow[], extra?: Map<string, Record<string, unknown>>) {
  if (!rows.length) return [];
  const db = env.DB;

  // shared originals (visibility re-checked at render time)
  const sharedIds = [...new Set(rows.map((r) => r.shared_post_id).filter(Boolean) as string[])];
  let shared: PostRow[] = [];
  if (sharedIds.length) {
    const q = new Q();
    const sql = `SELECT p.* FROM posts p WHERE p.id IN ${q.list(sharedIds)} AND ${visibleTo(q, viewer)}`;
    shared = (await db.prepare(sql).bind(...q.binds).all<PostRow>()).results;
  }
  const all = [...rows, ...shared];
  const ids = all.map((r) => r.id);

  const mk = () => new Q();
  const q1 = mk(), q2 = mk(), q3 = mk(), q4 = mk(), q5 = mk();
  const res = await db.batch([
    db.prepare(`SELECT id, username, display_name, avatar_media_id, verified FROM users WHERE id IN ${q1.list([...new Set(all.map((r) => r.author_id))])}`).bind(...q1.binds),
    db.prepare(`SELECT pm.post_id, pm.position, m.id, m.kind, m.width, m.height, m.duration_ms FROM post_media pm JOIN media m ON m.id = pm.media_id
                WHERE pm.post_id IN ${q2.list(ids)} AND m.deleted_at IS NULL ORDER BY pm.post_id, pm.position`).bind(...q2.binds),
    db.prepare(`SELECT target_id, kind, COUNT(*) AS n FROM reactions WHERE target_type = 'post' AND target_id IN ${q3.list(ids)} GROUP BY target_id, kind`).bind(...q3.binds),
    db.prepare(`SELECT target_id, kind FROM reactions WHERE target_type = 'post' AND user_id = ${q4.p(viewer)} AND target_id IN ${q4.list(ids)}`).bind(...q4.binds),
    db.prepare(`SELECT target_id FROM saved_items WHERE target_type = 'post' AND user_id = ${q5.p(viewer)} AND target_id IN ${q5.list(ids)}`).bind(...q5.binds),
  ]);
  const authors = await toBriefMap(env, res[0].results as never[]);
  const media = new Map<string, { id: string; kind: string; width: number | null; height: number | null; duration_ms: number | null }[]>();
  for (const m of res[1].results as { post_id: string; id: string; kind: string; width: number; height: number; duration_ms: number }[]) {
    if (!media.has(m.post_id)) media.set(m.post_id, []);
    media.get(m.post_id)!.push(m);
  }
  const summary = new Map<string, { kind: string; count: number }[]>();
  for (const r of res[2].results as { target_id: string; kind: string; n: number }[]) {
    if (!summary.has(r.target_id)) summary.set(r.target_id, []);
    summary.get(r.target_id)!.push({ kind: r.kind, count: r.n });
  }
  const mine = new Map((res[3].results as { target_id: string; kind: string }[]).map((r) => [r.target_id, r.kind]));
  const saved = new Set((res[4].results as { target_id: string }[]).map((r) => r.target_id));

  const build = async (r: PostRow): Promise<Record<string, unknown>> => ({
    id: r.id,
    kind: r.kind,
    body: r.body,
    link_url: r.link_url,
    location_text: r.location_text,
    audience: r.audience,
    community_id: r.community_id,
    post_type: r.post_type ?? null,
    pinned: !!r.pinned_at,
    locked: !!r.locked_at,
    poll_id: r.poll_id,
    created_at: r.created_at,
    edited_at: r.edited_at,
    author: authors.get(r.author_id) ?? null,
    media: await Promise.all(
      (media.get(r.id) ?? []).map(async (m) => ({
        id: m.id,
        kind: m.kind,
        width: m.width,
        height: m.height,
        duration_ms: m.duration_ms,
        url: await signedMediaUrl(env, m.id, "full"),
        thumb_url: await signedMediaUrl(env, m.id, "thumb"),
      })),
    ),
    counts: { reactions: r.reaction_count, comments: r.comment_count, shares: r.share_count },
    reaction_summary: (summary.get(r.id) ?? []).sort((a, b) => b.count - a.count),
    viewer: { reaction: mine.get(r.id) ?? null, saved: saved.has(r.id), is_author: r.author_id === viewer },
  });

  const sharedMap = new Map<string, Record<string, unknown>>();
  for (const s of shared) sharedMap.set(s.id, await build(s));
  const out: Record<string, unknown>[] = [];
  for (const r of rows) {
    const o = await build(r);
    if (r.shared_post_id) o.shared = sharedMap.get(r.shared_post_id) ?? { unavailable: true };
    if (extra?.has(r.id)) Object.assign(o, extra.get(r.id));
    out.push(o);
  }
  return out;
}
