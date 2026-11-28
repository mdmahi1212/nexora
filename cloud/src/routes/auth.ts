import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../lib/types";
import { hashPassword, verifyPassword, signJwt, randomToken, sha256Hex } from "../auth/crypto";
import { requireAuth } from "../auth/middleware";
import { parseBody, isResponse } from "../lib/validate";
import { isLimited, rateLimit } from "../lib/rateLimit";

const ACCESS_TTL = 15 * 60;
const REFRESH_TTL_MS = 30 * 24 * 3600 * 1000;

const credentials = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(32)
    .regex(/^[a-zA-Z0-9_.]+$/, "letters, digits, _ and . only"),
  password: z.string().min(8).max(200),
  device_id: z.string().max(64).optional(),
});
const registerSchema = credentials.extend({ display_name: z.string().trim().min(1).max(64).optional() });
const refreshSchema = z.object({ refresh_token: z.string().min(10).max(200) });

export const auth = new Hono<AppEnv>();

async function issueTokens(env: AppEnv["Bindings"], user: { id: string; username: string }, deviceId?: string) {
  const access_token = await signJwt({ sub: user.id, username: user.username, typ: "access" }, env.JWT_SECRET, ACCESS_TTL);
  const refresh_token = randomToken(32);
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO refresh_tokens (id, user_id, token_hash, device_id, expires_at, created_at) VALUES (?,?,?,?,?,?)",
  )
    .bind(crypto.randomUUID(), user.id, await sha256Hex(refresh_token), deviceId ?? null, now + REFRESH_TTL_MS, now)
    .run();
  return { access_token, refresh_token, expires_in: ACCESS_TTL };
}

function clientIp(c: { req: { header: (n: string) => string | undefined } }) {
  return c.req.header("CF-Connecting-IP") ?? "local";
}

auth.post("/register", async (c) => {
  // Generous per-IP cap: a whole classroom shares one public IP behind NAT.
  if (!(await rateLimit(c.env.DB, `reg:${clientIp(c)}`, 50, 3600_000))) return c.json({ error: "rate_limited" }, 429);
  const body = await parseBody(c, registerSchema);
  if (isResponse(body)) return body;
  const exists = await c.env.DB.prepare("SELECT 1 FROM users WHERE username = ?").bind(body.username).first();
  if (exists) return c.json({ error: "username_taken" }, 409);
  const user = { id: crypto.randomUUID(), username: body.username };
  await c.env.DB.prepare(
    "INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES (?,?,?,?,?)",
  )
    .bind(user.id, user.username, body.display_name ?? body.username, await hashPassword(body.password), Date.now())
    .run();
  const tokens = await issueTokens(c.env, user, body.device_id);
  return c.json({ user: { ...user, display_name: body.display_name ?? body.username }, ...tokens }, 201);
});

auth.post("/login", async (c) => {
  const body = await parseBody(c, credentials);
  if (isResponse(body)) return body;
  // Brute-force protection counts FAILED attempts only: per account (from this IP) and per IP overall.
  const userKey = `loginfail:${body.username.toLowerCase()}:${clientIp(c)}`;
  const ipKey = `loginfail:${clientIp(c)}`;
  if ((await isLimited(c.env.DB, userKey, 10, 15 * 60_000)) || (await isLimited(c.env.DB, ipKey, 100, 15 * 60_000)))
    return c.json({ error: "rate_limited" }, 429);
  const row = await c.env.DB.prepare("SELECT id, username, display_name, password_hash FROM users WHERE username = ?")
    .bind(body.username)
    .first<{ id: string; username: string; display_name: string; password_hash: string }>();
  if (!row || !(await verifyPassword(body.password, row.password_hash))) {
    await rateLimit(c.env.DB, userKey, 10, 15 * 60_000);
    await rateLimit(c.env.DB, ipKey, 100, 15 * 60_000);
    return c.json({ error: "invalid_credentials" }, 401);
  }
  const tokens = await issueTokens(c.env, row, body.device_id);
  return c.json({ user: { id: row.id, username: row.username, display_name: row.display_name }, ...tokens });
});

auth.post("/refresh", async (c) => {
  if (!(await rateLimit(c.env.DB, `refresh:${clientIp(c)}`, 300, 15 * 60_000))) return c.json({ error: "rate_limited" }, 429);
  const body = await parseBody(c, refreshSchema);
  if (isResponse(body)) return body;
  const hash = await sha256Hex(body.refresh_token);
  const row = await c.env.DB.prepare(
    `SELECT rt.id, rt.user_id, rt.device_id, rt.expires_at, rt.revoked_at, rt.rotated_at, u.username
       FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id WHERE rt.token_hash = ?`,
  )
    .bind(hash)
    .first<{ id: string; user_id: string; device_id: string | null; expires_at: number; revoked_at: number | null; rotated_at: number | null; username: string }>();
  const now = Date.now();
  // A token rotated < 60 s ago may be presented once more by a concurrent refresh (second tab, reload mid-refresh):
  // honour it instead of logging the user out. Tokens revoked by logout (no rotated_at) are never accepted.
  const inGrace = !!row?.rotated_at && now - row.rotated_at < 60_000;
  if (!row || (row.revoked_at && !inGrace) || row.expires_at < now) return c.json({ error: "invalid_refresh_token" }, 401);
  // Rotate: revoke old, issue new.
  if (!row.revoked_at) await c.env.DB.prepare("UPDATE refresh_tokens SET revoked_at = ?, rotated_at = ? WHERE id = ?").bind(now, now, row.id).run();
  const tokens = await issueTokens(c.env, { id: row.user_id, username: row.username }, row.device_id ?? undefined);
  return c.json(tokens);
});

auth.post("/logout", async (c) => {
  const body = await parseBody(c, refreshSchema);
  if (isResponse(body)) return body;
  await c.env.DB.prepare("UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL")
    .bind(Date.now(), await sha256Hex(body.refresh_token))
    .run();
  return c.json({ ok: true });
});

auth.get("/me", requireAuth, async (c) => {
  const u = c.get("user");
  const row = await c.env.DB.prepare("SELECT id, username, display_name, avatar_url, created_at FROM users WHERE id = ?")
    .bind(u.id)
    .first();
  if (!row) return c.json({ error: "not_found" }, 404);
  return c.json({ user: row });
});
