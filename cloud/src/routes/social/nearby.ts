import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../../lib/types";
import { parseBody, isResponse } from "../../lib/validate";
import { Q } from "../../social/sql";
import { blockedBetween, friendsSql } from "../../social/visibility";
import { briefUsers } from "../../social/hydrate";

/**
 * People Near Me (cloud). Privacy rules:
 *  - opt-in only; the location is rounded to 0.01° (~1.1 km) before it is stored, and expires after 30 minutes;
 *  - you only see others while you share yourself (mutual), blocked users never see each other;
 *  - results show a distance BAND (under 1 / 5 / 25 / 50 km), never coordinates — except the friends map,
 *    which shows friends' rounded positions and only for friends who chose to share.
 */
export const nearby = new Hono<AppEnv>();

const TTL = 30 * 60_000;
const round = (x: number) => Math.round(x * 100) / 100;
const cellOf = (lat: number, lng: number) => `${Math.floor(lat * 10)}:${Math.floor(lng * 10)}`;

function km(aLat: number, aLng: number, bLat: number, bLng: number) {
  const R = 6371, d = Math.PI / 180;
  const x = Math.sin(((bLat - aLat) * d) / 2) ** 2 + Math.cos(aLat * d) * Math.cos(bLat * d) * Math.sin(((bLng - aLng) * d) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
const band = (k: number) => (k < 1 ? "under 1 km" : k < 5 ? "under 5 km" : k < 25 ? "under 25 km" : "under 50 km");

const meSchema = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), visibility: z.enum(["everyone", "friends"]).default("everyone") });

nearby.put("/me", async (c) => {
  const b = await parseBody(c, meSchema);
  if (isResponse(b)) return b;
  const me = c.get("user").id, now = Date.now(), lat = round(b.lat), lng = round(b.lng);
  await c.env.DB.prepare(
    `INSERT INTO nearby_presence (user_id, lat, lng, cell, visibility, updated_at, expires_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(user_id) DO UPDATE SET lat=excluded.lat, lng=excluded.lng, cell=excluded.cell, visibility=excluded.visibility,
       updated_at=excluded.updated_at, expires_at=excluded.expires_at`,
  ).bind(me, lat, lng, cellOf(lat, lng), b.visibility, now, now + TTL).run();
  return c.json({ sharing: true, visibility: b.visibility, expires_at: now + TTL, rounded: { lat, lng } });
});

nearby.delete("/me", async (c) => {
  await c.env.DB.prepare("DELETE FROM nearby_presence WHERE user_id = ?").bind(c.get("user").id).run();
  return c.json({ sharing: false });
});

nearby.get("/", async (c) => {
  const me = c.get("user").id, now = Date.now();
  const mine = await c.env.DB.prepare("SELECT lat, lng, visibility, expires_at FROM nearby_presence WHERE user_id = ? AND expires_at > ?").bind(me, now)
    .first<{ lat: number; lng: number; visibility: string; expires_at: number }>();
  if (!mine) return c.json({ sharing: false, people: [] });
  // bounding box ≈ ±50 km (longitude degrees shrink with latitude), then exact distance below
  const dLat = 0.46, dLng = Math.min(180, 0.46 / Math.max(0.05, Math.cos((mine.lat * Math.PI) / 180)));
  const q = new Q();
  const rows = await c.env.DB.prepare(
    `SELECT np.user_id, np.lat, np.lng, np.updated_at FROM nearby_presence np
      WHERE np.lat BETWEEN ${q.p(mine.lat - dLat)} AND ${q.p(mine.lat + dLat)} AND np.lng BETWEEN ${q.p(mine.lng - dLng)} AND ${q.p(mine.lng + dLng)}
        AND np.expires_at > ${q.p(now)} AND np.user_id != ${q.p(me)}
        AND NOT ${blockedBetween(q, me, "np.user_id")}
        AND (np.visibility = 'everyone' OR ${friendsSql(q, me, "np.user_id")})
      LIMIT 200`,
  ).bind(...q.binds).all<{ user_id: string; lat: number; lng: number; updated_at: number }>();
  const people = rows.results
    .map((r) => ({ id: r.user_id, km: km(mine.lat, mine.lng, r.lat, r.lng), updated_at: r.updated_at }))
    .filter((p) => p.km <= 50)
    .sort((a, b) => a.km - b.km);
  const briefs = await briefUsers(c.env, people.map((p) => p.id));
  return c.json({
    sharing: true, visibility: mine.visibility, expires_at: mine.expires_at,
    people: people.filter((p) => briefs.has(p.id)).map((p) => ({ user: briefs.get(p.id), distance: band(p.km), updated_at: p.updated_at })),
  });
});

/** Friends map: friends who currently share (rounded ~1 km positions). */
nearby.get("/friends-map", async (c) => {
  const me = c.get("user").id, now = Date.now();
  const q = new Q();
  const rows = await c.env.DB.prepare(
    `SELECT np.user_id, np.lat, np.lng, np.updated_at FROM nearby_presence np
      WHERE np.expires_at > ${q.p(now)} AND np.user_id != ${q.p(me)} AND ${friendsSql(q, me, "np.user_id")} LIMIT 500`,
  ).bind(...q.binds).all<{ user_id: string; lat: number; lng: number; updated_at: number }>();
  const briefs = await briefUsers(c.env, rows.results.map((r) => r.user_id));
  const mine = await c.env.DB.prepare("SELECT lat, lng FROM nearby_presence WHERE user_id = ? AND expires_at > ?").bind(me, now).first<{ lat: number; lng: number }>();
  return c.json({ me: mine ?? null, friends: rows.results.filter((r) => briefs.has(r.user_id)).map((r) => ({ user: briefs.get(r.user_id), lat: r.lat, lng: r.lng, updated_at: r.updated_at })) });
});
