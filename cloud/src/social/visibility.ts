/**
 * THE visibility predicate. Every feed, profile, search, Discover, saved-items and notification query
 * that touches posts builds its WHERE clause from here — never hand-written elsewhere.
 *
 * A post p is visible to viewer V when:
 *   - it is not deleted, and V and the author have not blocked each other (either direction), and
 *   - V is the author, OR
 *   - community post: V is a member of that community (private) or the community is public, OR
 *   - personal post, by audience:
 *       public        → author's profile_visibility allows V (everyone / follower / friend)
 *       followers     → V follows the author (active) or is a friend
 *       friends       → V and the author are friends
 *       close_friends → V is on the author's close-friends list
 *       custom        → V is a member of the post's audience list
 *       only_me       → nobody but the author
 */
import { Q } from "./sql";

export const blockedBetween = (q: Q, a: string, bCol: string) =>
  `EXISTS (SELECT 1 FROM blocked_users vis_bu WHERE (vis_bu.blocker_id = ${q.p(a)} AND vis_bu.blocked_id = ${bCol}) OR (vis_bu.blocker_id = ${bCol} AND vis_bu.blocked_id = ${q.p(a)}))`;

export const followsSql = (q: Q, follower: string, followeeCol: string) =>
  `EXISTS (SELECT 1 FROM follows vis_fo WHERE vis_fo.follower_id = ${q.p(follower)} AND vis_fo.followee_id = ${followeeCol} AND vis_fo.status = 'active')`;

export const friendsSql = (q: Q, a: string, bCol: string) =>
  `EXISTS (SELECT 1 FROM friendships vis_fr WHERE (vis_fr.user_a = ${q.p(a)} AND vis_fr.user_b = ${bCol}) OR (vis_fr.user_b = ${q.p(a)} AND vis_fr.user_a = ${bCol}))`;

/** Profile visibility gate for user column `col` (profile_visibility, default 'everyone'). */
export function profileVisibleSql(q: Q, viewer: string, col: string): string {
  return `(${col} = ${q.p(viewer)} OR COALESCE((SELECT vis_ps.profile_visibility FROM privacy_settings vis_ps WHERE vis_ps.user_id = ${col}), 'everyone') = 'everyone'
    OR (COALESCE((SELECT vis_ps.profile_visibility FROM privacy_settings vis_ps WHERE vis_ps.user_id = ${col}), 'everyone') = 'followers'
        AND (${followsSql(q, viewer, col)} OR ${friendsSql(q, viewer, col)}))
    OR (COALESCE((SELECT vis_ps.profile_visibility FROM privacy_settings vis_ps WHERE vis_ps.user_id = ${col}), 'everyone') = 'friends'
        AND ${friendsSql(q, viewer, col)}))`;
}

export function communityVisibleSql(q: Q, viewer: string, communityCol: string): string {
  // Unique aliases (vis_cm / vis_co): callers often alias their own communities table as `co`,
  // and a shadowed alias here would silently compare the inner row with itself (privacy leak).
  return `(EXISTS (SELECT 1 FROM community_members vis_cm WHERE vis_cm.community_id = ${communityCol} AND vis_cm.user_id = ${q.p(viewer)})
    OR EXISTS (SELECT 1 FROM communities vis_co WHERE vis_co.id = ${communityCol} AND vis_co.visibility = 'public'))`;
}

export function visibleTo(q: Q, viewer: string, a = "p"): string {
  return `(${a}.deleted_at IS NULL
  AND NOT ${blockedBetween(q, viewer, `${a}.author_id`)}
  AND (
    ${a}.author_id = ${q.p(viewer)}
    OR (${a}.community_id IS NOT NULL AND ${communityVisibleSql(q, viewer, `${a}.community_id`)})
    OR (${a}.community_id IS NULL AND (
         (${a}.audience = 'public' AND ${profileVisibleSql(q, viewer, `${a}.author_id`)})
      OR (${a}.audience = 'followers' AND (${followsSql(q, viewer, `${a}.author_id`)} OR ${friendsSql(q, viewer, `${a}.author_id`)}))
      OR (${a}.audience = 'friends' AND ${friendsSql(q, viewer, `${a}.author_id`)})
      OR (${a}.audience = 'close_friends' AND EXISTS (SELECT 1 FROM close_friends vis_cf WHERE vis_cf.owner_id = ${a}.author_id AND vis_cf.friend_id = ${q.p(viewer)}))
      OR (${a}.audience = 'custom' AND EXISTS (SELECT 1 FROM audience_list_members vis_al WHERE vis_al.list_id = ${a}.audience_list_id AND vis_al.user_id = ${q.p(viewer)}))
    ))
  ))`;
}

/** Convenience: is a single post visible? */
export async function postVisible(db: D1Database, viewer: string, postId: string): Promise<boolean> {
  const q = new Q();
  const sql = `SELECT 1 FROM posts p WHERE p.id = ${q.p(postId)} AND ${visibleTo(q, viewer)}`;
  return !!(await db.prepare(sql).bind(...q.binds).first());
}

/** Is a comment (and therefore the thing it belongs to) visible to the viewer? */
export async function commentVisible(db: D1Database, viewer: string, commentId: string) {
  const c = await db
    .prepare("SELECT id, target_type, target_id, author_id, parent_id, deleted_at FROM comments WHERE id = ?")
    .bind(commentId)
    .first<{ id: string; target_type: string; target_id: string; author_id: string; parent_id: string | null; deleted_at: number | null }>();
  if (!c || c.deleted_at) return null;
  if (c.author_id !== viewer) {
    const blocked = await db
      .prepare("SELECT 1 FROM blocked_users WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)")
      .bind(viewer, c.author_id, c.author_id, viewer)
      .first();
    if (blocked) return null;
  }
  if (!(await targetVisible(db, viewer, c.target_type, c.target_id))) return null;
  return c;
}

export const TARGET_TYPES = ["post", "comment", "video", "story", "event", "listing", "community"] as const;
export type TargetType = (typeof TARGET_TYPES)[number];

/** Single entry point for "can the viewer see this target?" (more types join in later milestones). */
export async function targetVisible(db: D1Database, viewer: string, type: string, id: string): Promise<boolean> {
  if (type === "post") return postVisible(db, viewer, id);
  if (type === "comment") return !!(await commentVisible(db, viewer, id));
  if (type === "story") return storyVisible(db, viewer, id);
  if (type === "video") return videoVisible(db, viewer, id);
  if (type === "event") return eventVisible(db, viewer, id);
  if (type === "listing") return listingVisible(db, viewer, id);
  return false;
}

/** Audience predicate shared by stories and videos (alias a has author_id, audience, audience_list_id). */
function audienceSql(q: Q, viewer: string, a: string, authorCol: string): string {
  return `(${authorCol} = ${q.p(viewer)}
    OR (${a}.audience = 'public' AND ${profileVisibleSql(q, viewer, authorCol)})
    OR (${a}.audience = 'followers' AND (${followsSql(q, viewer, authorCol)} OR ${friendsSql(q, viewer, authorCol)}))
    OR (${a}.audience = 'friends' AND ${friendsSql(q, viewer, authorCol)})
    OR (${a}.audience = 'close_friends' AND EXISTS (SELECT 1 FROM close_friends vis_cf2 WHERE vis_cf2.owner_id = ${authorCol} AND vis_cf2.friend_id = ${q.p(viewer)}))
    OR (${a}.audience = 'custom' AND EXISTS (SELECT 1 FROM audience_list_members vis_al2 WHERE vis_al2.list_id = ${a}.audience_list_id AND vis_al2.user_id = ${q.p(viewer)})))`;
}

export function storyVisibleTo(q: Q, viewer: string, a = "s", now = Date.now()): string {
  return `(${a}.expires_at > ${q.p(now)} AND NOT ${blockedBetween(q, viewer, `${a}.author_id`)} AND ${audienceSql(q, viewer, a, `${a}.author_id`)})`;
}

export function videoVisibleTo(q: Q, viewer: string, a = "v"): string {
  return `(${a}.deleted_at IS NULL AND NOT ${blockedBetween(q, viewer, `${a}.author_id`)} AND ${audienceSql(q, viewer, a, `${a}.author_id`)})`;
}

/** Events: public / followers / friends / private (organizer, invitees and attendees only); community events follow the community. */
export function eventVisibleTo(q: Q, viewer: string, a = "e"): string {
  const org = `${a}.organizer_user_id`;
  return `(${a}.deleted_at IS NULL AND NOT ${blockedBetween(q, viewer, org)} AND (
    ${org} = ${q.p(viewer)}
    OR (${a}.community_id IS NOT NULL AND ${communityVisibleSql(q, viewer, `${a}.community_id`)} AND ${a}.visibility <> 'private')
    OR (${a}.visibility = 'public' AND ${a}.community_id IS NULL)
    OR (${a}.visibility = 'followers' AND (${followsSql(q, viewer, org)} OR ${friendsSql(q, viewer, org)}))
    OR (${a}.visibility = 'friends' AND ${friendsSql(q, viewer, org)})
    OR EXISTS (SELECT 1 FROM event_invites vis_ei WHERE vis_ei.event_id = ${a}.id AND vis_ei.invitee_id = ${q.p(viewer)})
    OR EXISTS (SELECT 1 FROM event_attendees vis_ea WHERE vis_ea.event_id = ${a}.id AND vis_ea.user_id = ${q.p(viewer)} AND vis_ea.status <> 'not_going')))`;
}

export function listingVisibleTo(q: Q, viewer: string, a = "l"): string {
  return `(${a}.deleted_at IS NULL AND NOT ${blockedBetween(q, viewer, `${a}.seller_id`)})`;
}

async function one(db: D1Database, table: string, alias: string, pred: (q: Q) => string, id: string) {
  const q = new Q();
  const sql = `SELECT 1 FROM ${table} ${alias} WHERE ${alias}.id = ${q.p(id)} AND ${pred(q)}`;
  return !!(await db.prepare(sql).bind(...q.binds).first());
}
export const storyVisible = (db: D1Database, v: string, id: string) => one(db, "stories", "s", (q) => storyVisibleTo(q, v), id);
export const videoVisible = (db: D1Database, v: string, id: string) => one(db, "videos", "v", (q) => videoVisibleTo(q, v), id);
export const eventVisible = (db: D1Database, v: string, id: string) => one(db, "events", "e", (q) => eventVisibleTo(q, v), id);
export const listingVisible = (db: D1Database, v: string, id: string) => one(db, "marketplace_listings", "l", (q) => listingVisibleTo(q, v), id);
