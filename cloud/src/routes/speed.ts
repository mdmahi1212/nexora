import { Hono } from "hono";
import type { AppEnv } from "../lib/types";
import { rateLimit } from "../lib/rateLimit";

/**
 * Network Lab "Speed duel" — the cloud lane. Sending a file to someone through the cloud = upload to Cloudflare +
 * their download from it, so the app times both. Nothing is stored; bytes are counted and dropped.
 */
export const speed = new Hono<AppEnv>();
const MAX = 10 * 1024 * 1024;

speed.post("/up", async (c) => {
  if (!(await rateLimit(c.env.DB, `speed:${c.get("user").id}`, 60, 60 * 60_000))) return c.json({ error: "rate_limited" }, 429);
  const declared = Number(c.req.header("content-length") ?? "0");
  if (declared > MAX) return c.json({ error: "too_large", max: MAX }, 413);
  const t0 = Date.now();
  let bytes = 0;
  const body = c.req.raw.body;
  if (body) {
    const reader = body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX) {
        await reader.cancel();
        return c.json({ error: "too_large", max: MAX }, 413);
      }
    }
  }
  return c.json({ bytes, server_ms: Date.now() - t0, colo: (c.req.raw as unknown as { cf?: { colo?: string } }).cf?.colo ?? null });
});

speed.get("/down", async (c) => {
  if (!(await rateLimit(c.env.DB, `speed:${c.get("user").id}`, 60, 60 * 60_000))) return c.json({ error: "rate_limited" }, 429);
  const want = Math.min(Math.max(Number(c.req.query("bytes") ?? "0") || 0, 1024), MAX);
  const chunk = new Uint8Array(64 * 1024);
  crypto.getRandomValues(chunk.subarray(0, 65536 / 2)); // not compressible (no gzip shortcut); half is enough
  let left = want;
  const stream = new ReadableStream<Uint8Array>({
    pull(ctrl) {
      if (left <= 0) return ctrl.close();
      const n = Math.min(left, chunk.byteLength);
      ctrl.enqueue(n === chunk.byteLength ? chunk : chunk.subarray(0, n));
      left -= n;
    },
  });
  return new Response(stream, {
    headers: { "content-type": "application/octet-stream", "content-length": String(want), "cache-control": "no-store", "content-encoding": "identity" },
  });
});
