import { Hono } from "hono";
import type { AppEnv, Env } from "../../lib/types";
import { verifyJwt } from "../../auth/crypto";
import { Q } from "../../social/sql";
import { visibleTo } from "../../social/visibility";
import { blockedEitherWay } from "../../social/graph";
import { IMAGE_MIMES, LIMITS, deleteBlobs, getBlob, processor, putBlob, r2Enabled, sniffImage, verifyMediaSig } from "../../social/media";
import { limited } from "../../social/limits";

interface MediaRow {
  id: string;
  owner_id: string;
  storage: string;
  mime: string;
  kind: string;
  deleted_at: number | null;
}

/** Owner, or media attached to a post the viewer can see, or a (non-blocked) user's avatar/cover, or a community cover. */
export async function mediaVisible(db: D1Database, viewer: string, m: MediaRow): Promise<boolean> {
  if (m.owner_id === viewer) return true;
  const q = new Q();
  const viaPost = await db
    .prepare(`SELECT 1 FROM post_media pm JOIN posts p ON p.id = pm.post_id WHERE pm.media_id = ${q.p(m.id)} AND ${visibleTo(q, viewer)} LIMIT 1`)
    .bind(...q.binds)
    .first();
  if (viaPost) return true;
  const profile = await db.prepare("SELECT id FROM users WHERE avatar_media_id = ? OR cover_media_id = ? LIMIT 1").bind(m.id, m.id).first<{ id: string }>();
  if (profile && !(await blockedEitherWay(db, viewer, profile.id))) return true;
  return !!(await db.prepare("SELECT 1 FROM communities WHERE cover_media_id = ? LIMIT 1").bind(m.id).first());
}

/** GET /api/media/:id — mounted BEFORE requireAuth: accepts a signed URL or a Bearer token + visibility check. */
export const mediaPublic = new Hono<AppEnv>();
mediaPublic.get("/:id", async (c) => {
  const id = c.req.param("id");
  const variant = c.req.query("v") === "thumb" || c.req.query("thumb") === "1" ? "thumb" : "full";
  const m = await c.env.DB.prepare("SELECT id, owner_id, storage, mime, kind, deleted_at FROM media WHERE id = ?").bind(id).first<MediaRow>();
  if (!m || m.deleted_at) return c.json({ error: "not_found" }, 404);

  const sig = c.req.query("s");
  if (sig) {
    if (!(await verifyMediaSig(c.env, id, variant, c.req.query("e") ?? "", sig))) return c.json({ error: "invalid_signature" }, 403);
  } else {
    const auth = c.req.header("Authorization") ?? "";
    const payload = auth.startsWith("Bearer ") ? await verifyJwt(auth.slice(7), c.env.JWT_SECRET) : null;
    if (!payload || payload.typ !== "access") return c.json({ error: "unauthorized" }, 401);
    if (!(await mediaVisible(c.env.DB, payload.sub, m))) return c.json({ error: "not_found" }, 404);
  }
  const body = await getBlob(c.env, m.storage, id, variant);
  if (!body) return c.json({ error: "not_found" }, 404);
  return new Response(body, {
    headers: {
      "Content-Type": m.mime,
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'",
    },
  });
});

export const media = new Hono<AppEnv>();

/**
 * POST /api/media  (multipart/form-data)
 *   file   — full image (client resized to ≤1080 px)       required
 *   thumb  — 320 px thumbnail                               optional
 *   kind   — "image" | "video"   width, height, duration_ms
 */
media.post("/", async (c) => {
  const lim = await limited(c, "upload");
  if (lim) return lim;
  const user = c.get("user");
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return c.json({ error: "expected_multipart" }, 400);
  }
  const kind = String(form.get("kind") ?? "image");
  const file = form.get("file");
  const thumb = form.get("thumb");
  if (!(file instanceof File)) return c.json({ error: "missing_file" }, 400);
  if (/[\\/]|\.\./.test(file.name)) return c.json({ error: "invalid_filename" }, 400);

  if (kind === "video") {
    if (!r2Enabled(c.env)) return c.json({ error: "video_requires_r2", detail: "Video storage needs Cloudflare R2, which is not enabled on this deployment." }, 503);
    return c.json({ error: "not_implemented_yet" }, 501);
  }
  if (kind !== "image") return c.json({ error: "invalid_kind" }, 400);

  const width = Number(form.get("width")), height = Number(form.get("height"));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > LIMITS.imageMaxPx || height > LIMITS.imageMaxPx)
    return c.json({ error: "invalid_dimensions" }, 400);
  if (file.size > LIMITS.imageFull) return c.json({ error: "file_too_large", max_bytes: LIMITS.imageFull }, 413);
  const data = await file.arrayBuffer();
  const sniffed = sniffImage(data);
  if (!sniffed || !(IMAGE_MIMES as readonly string[]).includes(file.type) || sniffed !== file.type)
    return c.json({ error: "unsupported_media_type", detail: "WebP, JPEG or PNG only (content must match the declared type)" }, 415);

  let thumbData: ArrayBuffer | null = null;
  if (thumb instanceof File) {
    if (thumb.size > LIMITS.imageThumb) return c.json({ error: "thumb_too_large", max_bytes: LIMITS.imageThumb }, 413);
    thumbData = await thumb.arrayBuffer();
    if (sniffImage(thumbData) !== sniffed) return c.json({ error: "thumb_type_mismatch" }, 415);
  }

  const id = crypto.randomUUID();
  const full = await processor.process(data, sniffed);
  // media row first (blobs reference it), then blobs
  const storage = r2Enabled(c.env) ? "r2" : "d1";
  await c.env.DB.prepare(
    "INSERT INTO media (id, owner_id, storage, kind, mime, bytes, width, height, thumb_key, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
  )
    .bind(id, user.id, storage, "image", sniffed, full.byteLength, width, height, thumbData ? "thumb" : null, Date.now())
    .run();
  await putBlob(c.env, id, "full", full, sniffed);
  await putBlob(c.env, id, "thumb", thumbData ?? full, sniffed);
  return c.json({ media: { id, kind: "image", mime: sniffed, bytes: full.byteLength, width, height, storage } }, 201);
});

media.delete("/:id", async (c) => {
  const m = await c.env.DB.prepare("SELECT id, owner_id, storage FROM media WHERE id = ? AND deleted_at IS NULL").bind(c.req.param("id")).first<{ id: string; owner_id: string; storage: string }>();
  if (!m) return c.json({ error: "not_found" }, 404);
  if (m.owner_id !== c.get("user").id) return c.json({ error: "forbidden" }, 403);
  await c.env.DB.prepare("UPDATE media SET deleted_at = ? WHERE id = ?").bind(Date.now(), m.id).run();
  const used = await c.env.DB.prepare("SELECT 1 FROM post_media WHERE media_id = ? LIMIT 1").bind(m.id).first();
  if (!used) await deleteBlobs(c.env as Env, m.storage, m.id); // orphan upload: free the bytes now
  return c.json({ ok: true });
});
