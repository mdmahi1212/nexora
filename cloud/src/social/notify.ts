/**
 * Notifications: insert into D1 (source of truth) → push a tiny "something changed" event to the
 * recipient's UserInbox Durable Object. Never notifies self, a user who blocked the actor (or whom
 * the actor blocked), or a user who muted that notification type.
 */
import type { Env } from "../lib/types";
import { blockedEitherWay, getPrivacy } from "./graph";

export const NOTIFICATION_TYPES = [
  "new_follower", "follow_request", "friend_request", "friend_accepted", "post_reaction", "comment", "comment_reply",
  "mention", "post_share", "community_invite", "community_announcement", "join_request", "event_invite",
  "event_reminder", "new_message", "story_reply", "story_mention", "report_update",
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface NotifyInput {
  userId: string;
  type: NotificationType;
  actorId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  groupKey?: string | null;
  data?: Record<string, unknown> | null;
}

export async function notify(env: Env, n: NotifyInput): Promise<boolean> {
  if (n.actorId && n.actorId === n.userId) return false;
  if (n.actorId && (await blockedEitherWay(env.DB, n.userId, n.actorId))) return false;
  const prefs = (await getPrivacy(env.DB, n.userId)).notification_prefs;
  if (prefs[n.type] === false) return false;
  const id = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO notifications (id, user_id, type, data, created_at, actor_id, target_type, target_id, group_key) VALUES (?,?,?,?,?,?,?,?,?)",
  )
    .bind(id, n.userId, n.type, n.data ? JSON.stringify(n.data) : null, Date.now(), n.actorId ?? null, n.targetType ?? null, n.targetId ?? null, n.groupKey ?? null)
    .run();
  await pushInbox(env, n.userId, { type: "notification.new", id, kind: n.type });
  return true;
}

/** Fire-and-forget event to a user's UserInbox DO (IDs only — clients refetch through the API). */
export async function pushInbox(env: Env, userId: string, event: Record<string, unknown>) {
  if (!env.INBOX) return;
  try {
    const stub = env.INBOX.get(env.INBOX.idFromName(userId));
    await stub.fetch("https://inbox/push", { method: "POST", body: JSON.stringify(event) });
  } catch {
    /* realtime is best-effort; D1 already has the row */
  }
}
