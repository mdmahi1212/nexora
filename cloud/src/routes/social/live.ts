import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../lib/types";
import { parseBody, isResponse } from "../../lib/validate";
import { Q } from "../../social/sql";
import { blockedBetween } from "../../social/visibility";
import { pushInbox } from "../../social/notify";
import { rateLimit } from "../../lib/rateLimit";

/**
 * Cloud live channel (calls signalling, game moves, waves): relayed through the recipient's realtime inbox
 * WebSocket (UserInbox DO). Nothing is stored. Blocked users can't reach each other.
 */
export const live = new Hono<AppEnv>();

live.post("/send", async (c) => {
  const b = await parseBody(c, z.object({ to: z.string().uuid(), kind: z.string().min(1).max(40), data: z.unknown().optional() }));
  if (isResponse(b)) return b;
  const me = c.get("user");
  if (JSON.stringify(b.data ?? null).length > 60_000) return c.json({ error: "payload_too_large" }, 413);
  if (!(await rateLimit(c.env.DB, `live:${me.id}`, 3000, 60 * 60_000))) return c.json({ error: "rate_limited" }, 429);
  // Bind the recipient id as a literal column expression: blockedBetween() inserts bCol twice, so passing q.p(...)
  // there yields 4 placeholders for 3 binds (D1 error → 500 "internal_error" on every call/game/wave).
  const q = new Q();
  const blocked = await c.env.DB.prepare(`SELECT ${blockedBetween(q, me.id, "t.id")} AS b FROM (SELECT ? AS id) t`).bind(...q.binds, b.to).first<{ b: number }>();
  if (blocked?.b) return c.json({ error: "not_found" }, 404);
  const u = await c.env.DB.prepare("SELECT display_name FROM users WHERE id = ?").bind(me.id).first<{ display_name: string }>();
  await pushInbox(c.env, b.to, { type: "live", from: { id: me.id, display_name: u?.display_name ?? me.username }, kind: b.kind, data: b.data ?? null, at: Date.now(), via: "cloud" });
  return c.json({ ok: true });
});

// ---- E2E public keys (one per device; the newest device wins — older devices can't read new messages)
export const e2e = new Hono<AppEnv>();
e2e.put("/key", async (c) => {
  const b = await parseBody(c, z.object({ jwk: z.object({ kty: z.literal("EC"), crv: z.literal("P-256"), x: z.string().max(64), y: z.string().max(64) }), fingerprint: z.string().max(64) }));
  if (isResponse(b)) return b;
  await c.env.DB.prepare(
    "INSERT INTO e2e_keys (user_id, jwk, fingerprint, updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET jwk=excluded.jwk, fingerprint=excluded.fingerprint, updated_at=excluded.updated_at",
  ).bind(c.get("user").id, JSON.stringify(b.jwk), b.fingerprint, Date.now()).run();
  return c.json({ ok: true });
});
e2e.get("/key/:id", async (c) => {
  const r = await c.env.DB.prepare("SELECT jwk, fingerprint, updated_at FROM e2e_keys WHERE user_id = ?").bind(c.req.param("id")).first<{ jwk: string; fingerprint: string; updated_at: number }>();
  return r ? c.json({ jwk: JSON.parse(r.jwk), fingerprint: r.fingerprint, updated_at: r.updated_at }) : c.json({ error: "no_key" }, 404);
});
