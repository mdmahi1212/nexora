import type { Context } from "hono";
import type { AppEnv } from "../lib/types";
import { rateLimit } from "../lib/rateLimit";

/** Per-user social rate limits (expansion §7). Returns a 429 Response with Retry-After, or null. */
export const SOCIAL_LIMITS = {
  post: [30, 3600_000],
  comment: [120, 3600_000],
  reaction: [600, 3600_000],
  follow: [200, 86_400_000],
  friend_request: [50, 86_400_000],
  report: [30, 86_400_000],
  upload: [100, 86_400_000],
} as const;

export async function limited(c: Context<AppEnv>, kind: keyof typeof SOCIAL_LIMITS): Promise<Response | null> {
  const [limit, windowMs] = SOCIAL_LIMITS[kind];
  const ok = await rateLimit(c.env.DB, `${kind}:${c.get("user").id}`, limit, windowMs);
  if (ok) return null;
  return c.json({ error: "rate_limited", kind }, 429, { "Retry-After": String(Math.ceil(windowMs / 1000)) });
}
