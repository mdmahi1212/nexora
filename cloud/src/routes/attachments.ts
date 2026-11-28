import { Hono } from "hono";
import type { AppEnv } from "../lib/types";
import { isMember } from "../db/queries";
import { chunkResponse, putChunks } from "../social/chunks";

/**
 * Cloud attachments in R2. Streams request body → R2 and R2 → response (never buffered whole).
 * R2 requires a card on file even on the free tier; when it is not enabled the binding is absent
 * and FILES_CLOUD_ENABLED is "false", so these routes answer 503 honestly instead of pretending.
 */
export const attachments = new Hono<AppEnv>();
const MAX = 25 * 1024 * 1024;
const NAME = /^[^/\\\0]{1,200}$/;

function r2(env: AppEnv["Bindings"]) {
  return env.FILES_CLOUD_ENABLED === "true" && !!env.FILES;
}

attachments.post("/upload", async (c) => {
  const user = c.get("user");
  const cid = c.req.query("conversation_id") ?? "";
  const name = c.req.query("name") ?? "";
  const mime = (c.req.query("mime") ?? "application/octet-stream").slice(0, 100);
  const size = Number(c.req.header("Content-Length") ?? "-1");
  if (!NAME.test(name) || name.includes("..")) return c.json({ error: "invalid_filename" }, 400);
  if (!(size > 0) || size > MAX) return c.json({ error: "file_too_large", max_bytes: MAX }, 413);
  if (!(await isMember(c.env.DB, cid, user.id))) return c.json({ error: "forbidden" }, 403);
  if (!c.req.raw.body) return c.json({ error: "empty_body" }, 400);

  const id = crypto.randomUUID();
  let key = `${cid}/${id}`;
  let stored = size;
  if (r2(c.env)) {
    const obj = await c.env.FILES!.put(key, c.req.raw.body, { httpMetadata: { contentType: mime }, customMetadata: { name, uploader: user.id } });
    stored = obj?.size ?? size;
  } else {
    // free storage: chunked into D1 (no card / R2 needed)
    key = `d1:${id}`;
    try {
      stored = await putChunks(c.env, `att:${id}`, c.req.raw.body, MAX);
    } catch {
      return c.json({ error: "file_too_large", max_bytes: MAX }, 413);
    }
  }
  const now = Date.now();
  await c.env.DB.prepare(
    "INSERT INTO attachments (id, conversation_id, uploader_id, r2_key, file_name, mime, size, created_at) VALUES (?,?,?,?,?,?,?,?)",
  )
    .bind(id, cid, user.id, key, name, mime, stored, now)
    .run();
  return c.json({ attachment: { id, conversation_id: cid, file_name: name, mime, size: stored, created_at: now } }, 201);
});

attachments.get("/:id", async (c) => {
  const row = await c.env.DB.prepare("SELECT * FROM attachments WHERE id = ?")
    .bind(c.req.param("id"))
    .first<{ id: string; conversation_id: string; r2_key: string; file_name: string; mime: string; size: number }>();
  if (!row || !(await isMember(c.env.DB, row.conversation_id, c.get("user").id))) return c.json({ error: "not_found" }, 404);
  if (row.r2_key.startsWith("d1:"))
    return chunkResponse(c.env, `att:${row.id}`, row.size, c.req.header("Range") ?? null, {
      "Content-Type": row.mime,
      "Content-Disposition": `${/^(image|audio|video)\//.test(row.mime) ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(row.file_name)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
  if (!r2(c.env)) return c.json({ error: "cloud_files_disabled" }, 503);
  const obj = await c.env.FILES!.get(row.r2_key);
  if (!obj) return c.json({ error: "not_found" }, 404);
  return new Response(obj.body, {
    headers: {
      "Content-Type": row.mime,
      "Content-Length": String(obj.size),
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(row.file_name)}`,
      "Cache-Control": "private, no-store",
    },
  });
});
