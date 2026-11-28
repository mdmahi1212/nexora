/**
 * Community permission matrix (expansion §5.7). Single source of truth for every community route.
 *
 * | Action                                   | Owner | Admin     | Mod          | Member             |
 * | edit community                           |  ✅   |  ✅       |  —           |  —                 |
 * | delete community, transfer ownership     |  ✅   |  —        |  —           |  —                 |
 * | manage roles                             |  ✅   | up to mod |  —           |  —                 |
 * | create/edit channels                     |  ✅   |  ✅       |  —           |  —                 |
 * | approve joins                            |  ✅   |  ✅       |  ✅          |  —                 |
 * | invite                                   |  ✅   |  ✅       |  ✅          | if members_can_invite |
 * | remove posts/comments, lock, pin, reports|  ✅   |  ✅       |  ✅          |  —                 |
 * | suspend (time-limited)                   |  ✅   |  ✅       |  ✅          |  —                 |
 * | ban / unban                              |  ✅   |  ✅       |  —           |  —                 |
 * | post / comment / vote                    |  ✅   |  ✅       |  ✅          |  ✅ unless suspended |
 */
export const ROLES = ["owner", "admin", "moderator", "member"] as const;
export type Role = (typeof ROLES)[number];
export const RANK: Record<Role, number> = { owner: 4, admin: 3, moderator: 2, member: 1 };

export type CommunityAction =
  | "edit"
  | "delete"
  | "transfer"
  | "manage_roles"
  | "manage_channels"
  | "approve_joins"
  | "invite"
  | "moderate"
  | "suspend"
  | "ban"
  | "post";

export interface MemberState {
  role: Role;
  suspended_until: number | null;
}

export function can(m: MemberState | null, action: CommunityAction, opts: { membersCanInvite?: boolean; now?: number } = {}): boolean {
  if (!m) return false;
  const r = RANK[m.role];
  switch (action) {
    case "delete":
    case "transfer":
      return m.role === "owner";
    case "edit":
    case "manage_roles":
    case "manage_channels":
    case "ban":
      return r >= RANK.admin;
    case "approve_joins":
    case "moderate":
    case "suspend":
      return r >= RANK.moderator;
    case "invite":
      return r >= RANK.moderator || !!opts.membersCanInvite;
    case "post":
      return !(m.suspended_until && m.suspended_until > (opts.now ?? Date.now()));
  }
}

/** Admins may assign roles up to moderator; only the owner may create admins. Nobody assigns 'owner' here. */
export function canAssignRole(actor: MemberState, target: MemberState, newRole: Role): boolean {
  if (newRole === "owner") return false;
  if (actor.role === "owner") return target.role !== "owner";
  if (actor.role === "admin") return RANK[target.role] < RANK.admin && RANK[newRole] <= RANK.moderator;
  return false;
}

/** A moderator can act on members below their own rank only. */
export const outranks = (actor: MemberState, target: MemberState) => RANK[actor.role] > RANK[target.role];

export async function memberState(db: D1Database, communityId: string, userId: string): Promise<MemberState | null> {
  return db
    .prepare("SELECT role, suspended_until FROM community_members WHERE community_id = ? AND user_id = ?")
    .bind(communityId, userId)
    .first<MemberState>();
}
