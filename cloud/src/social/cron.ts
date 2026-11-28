/**
 * Hourly Cron Trigger (free plan):
 *  1. delete story rows (and their media bytes) 7 days after expiry
 *  2. purge media of posts soft-deleted > 30 days ago, and orphan uploads > 1 day old
 *  3. event reminders "starts in 24 h" / "starts in 1 h" for Going users — idempotent via event_reminders_sent
 */
import type { Env } from "../lib/types";
import { deleteBlobs } from "./media";
import { notify } from "./notify";

const DAY = 86_400_000;

export async function runCron(env: Env, now = Date.now()) {
  const db = env.DB;
  const report = { stories_deleted: 0, media_purged: 0, reminders: 0 };

  const old = (await db.prepare("SELECT id, media_id FROM stories WHERE expires_at < ? LIMIT 500").bind(now - 7 * DAY).all<{ id: string; media_id: string | null }>()).results;
  for (const s of old) {
    if (s.media_id) {
      const m = await db.prepare("SELECT storage FROM media WHERE id = ?").bind(s.media_id).first<{ storage: string }>();
      await db.prepare("DELETE FROM stories WHERE id = ?").bind(s.id).run();
      if (m) {
        await deleteBlobs(env, m.storage, s.media_id);
        await db.prepare("UPDATE media SET deleted_at = ? WHERE id = ?").bind(now, s.media_id).run();
      }
    } else await db.prepare("DELETE FROM stories WHERE id = ?").bind(s.id).run();
    report.stories_deleted++;
  }

  const purge = (
    await db
      .prepare(
        `SELECT m.id, m.storage FROM media m WHERE m.deleted_at IS NULL AND (
           (EXISTS (SELECT 1 FROM post_media pm JOIN posts p ON p.id = pm.post_id WHERE pm.media_id = m.id)
             AND NOT EXISTS (SELECT 1 FROM post_media pm JOIN posts p ON p.id = pm.post_id WHERE pm.media_id = m.id AND (p.deleted_at IS NULL OR p.deleted_at > ?)))
        OR (m.created_at < ? AND NOT EXISTS (SELECT 1 FROM post_media WHERE media_id = m.id) AND NOT EXISTS (SELECT 1 FROM stories WHERE media_id = m.id)
             AND NOT EXISTS (SELECT 1 FROM listing_media WHERE media_id = m.id) AND NOT EXISTS (SELECT 1 FROM videos WHERE media_id = m.id)
             AND NOT EXISTS (SELECT 1 FROM users WHERE avatar_media_id = m.id OR cover_media_id = m.id) AND NOT EXISTS (SELECT 1 FROM communities WHERE cover_media_id = m.id)))
         LIMIT 200`,
      )
      .bind(now - 30 * DAY, now - DAY)
      .all<{ id: string; storage: string }>()
  ).results;
  for (const m of purge) {
    await deleteBlobs(env, m.storage, m.id);
    await db.prepare("UPDATE media SET deleted_at = ? WHERE id = ?").bind(now, m.id).run();
    report.media_purged++;
  }

  for (const [kind, ms] of [["24h", DAY], ["1h", 3600_000]] as const) {
    const due = (
      await db
        .prepare(
          `SELECT a.event_id, a.user_id, e.title FROM event_attendees a JOIN events e ON e.id = a.event_id
            WHERE a.status = 'going' AND e.deleted_at IS NULL AND e.starts_at > ? AND e.starts_at <= ?
              AND NOT EXISTS (SELECT 1 FROM event_reminders_sent r WHERE r.event_id = a.event_id AND r.user_id = a.user_id AND r.kind = ?) LIMIT 500`,
        )
        .bind(new Date(now).toISOString(), new Date(now + ms).toISOString(), kind)
        .all<{ event_id: string; user_id: string; title: string }>()
    ).results;
    for (const d of due) {
      const ins = await db.prepare("INSERT OR IGNORE INTO event_reminders_sent (event_id, user_id, kind) VALUES (?,?,?)").bind(d.event_id, d.user_id, kind).run();
      if (ins.meta.changes) {
        await notify(env, { userId: d.user_id, type: "event_reminder", targetType: "event", targetId: d.event_id, data: { title: d.title, starts_in: kind } });
        report.reminders++;
      }
    }
  }
  return report;
}
