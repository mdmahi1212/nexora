/** Relationship + privacy helpers. Every write route asks these before acting. */

export type Audience = "everyone" | "followers" | "friends" | "nobody";

export interface Privacy {
  profile_visibility: Audience;
  who_can_follow: Audience;
  who_can_message: Audience;
  who_can_comment: Audience;
  default_post_audience: string;
  who_can_friend_request: Audience;
  notification_prefs: Record<string, boolean>;
}

export const DEFAULT_PRIVACY: Privacy = {
  profile_visibility: "everyone",
  who_can_follow: "everyone",
  who_can_message: "everyone",
  who_can_comment: "everyone",
  default_post_audience: "public",
  who_can_friend_request: "everyone",
  notification_prefs: {},
};

export async function getPrivacy(db: D1Database, userId: string): Promise<Privacy> {
  const r = await db.prepare("SELECT * FROM privacy_settings WHERE user_id = ?").bind(userId).first<Record<string, string>>();
  if (!r) return { ...DEFAULT_PRIVACY };
  return { ...(r as unknown as Privacy), notification_prefs: JSON.parse(r.notification_prefs || "{}") };
}

export interface Relationship {
  self: boolean;
  following: boolean; // viewer → target active
  follow_pending: boolean; // viewer → target pending
  followed_by: boolean; // target → viewer active
  friends: boolean;
  friend_request_sent: string | null; // request id
  friend_request_received: string | null;
  blocked_by_me: boolean;
  blocked_me: boolean;
}

export const pair = (a: string, b: string) => (a < b ? [a, b] : [b, a]);

export async function relationship(db: D1Database, viewer: string, target: string): Promise<Relationship> {
  if (viewer === target)
    return { self: true, following: false, follow_pending: false, followed_by: false, friends: false, friend_request_sent: null, friend_request_received: null, blocked_by_me: false, blocked_me: false };
  const [a, b] = pair(viewer, target);
  const res = await db.batch([
    db.prepare("SELECT status FROM follows WHERE follower_id = ? AND followee_id = ?").bind(viewer, target),
    db.prepare("SELECT status FROM follows WHERE follower_id = ? AND followee_id = ?").bind(target, viewer),
    db.prepare("SELECT 1 FROM friendships WHERE user_a = ? AND user_b = ?").bind(a, b),
    db.prepare("SELECT id, from_id FROM friend_requests WHERE status = 'pending' AND ((from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?))").bind(viewer, target, target, viewer),
    db.prepare("SELECT blocker_id FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)").bind(viewer, target, target, viewer),
  ]);
  const f1 = res[0].results[0] as { status: string } | undefined;
  const f2 = res[1].results[0] as { status: string } | undefined;
  const reqs = res[3].results as { id: string; from_id: string }[];
  const blocks = res[4].results as { blocker_id: string }[];
  return {
    self: false,
    following: f1?.status === "active",
    follow_pending: f1?.status === "pending",
    followed_by: f2?.status === "active",
    friends: res[2].results.length > 0,
    friend_request_sent: reqs.find((r) => r.from_id === viewer)?.id ?? null,
    friend_request_received: reqs.find((r) => r.from_id === target)?.id ?? null,
    blocked_by_me: blocks.some((x) => x.blocker_id === viewer),
    blocked_me: blocks.some((x) => x.blocker_id === target),
  };
}

export const isBlocked = (r: Relationship) => r.blocked_by_me || r.blocked_me;

/** Does `setting` (owned by the target) allow the viewer, given their relationship? */
export function allows(setting: Audience, r: Relationship): boolean {
  if (r.self) return true;
  if (isBlocked(r)) return false;
  switch (setting) {
    case "everyone":
      return true;
    case "followers":
      return r.following || r.friends;
    case "friends":
      return r.friends;
    default:
      return false;
  }
}

export async function blockedEitherWay(db: D1Database, a: string, b: string): Promise<boolean> {
  if (a === b) return false;
  return !!(await db
    .prepare("SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)")
    .bind(a, b, b, a)
    .first());
}
