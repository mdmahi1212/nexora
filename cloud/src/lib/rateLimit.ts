// Fixed-window counter stored in D1. Good enough for auth brute-force protection.

export async function rateLimit(db: D1Database, key: string, limit: number, windowMs: number): Promise<boolean> {
  const now = Date.now();
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, count, window_start) VALUES (?1, 1, ?2)
       ON CONFLICT(key) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start < ?3 THEN 1 ELSE rate_limits.count + 1 END,
         window_start = CASE WHEN rate_limits.window_start < ?3 THEN ?2 ELSE rate_limits.window_start END
       RETURNING count`,
    )
    .bind(key, now, now - windowMs)
    .first<{ count: number }>();
  return (row?.count ?? 0) <= limit;
}

/** Read-only: true if `key` already reached `limit` in the current window (does not count this call). */
export async function isLimited(db: D1Database, key: string, limit: number, windowMs: number): Promise<boolean> {
  const row = await db
    .prepare("SELECT count FROM rate_limits WHERE key = ? AND window_start >= ?")
    .bind(key, Date.now() - windowMs)
    .first<{ count: number }>();
  return (row?.count ?? 0) >= limit;
}
