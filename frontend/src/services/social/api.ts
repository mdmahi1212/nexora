/** Thin typed fetchers for the social API. Components call these, never fetch() directly. */
import { authed } from "@/lib/cloudApi";
import { CLOUD_API } from "@/lib/config";
import { useSession } from "@/stores/session";
import type { Comment, Page, Post, PostAudience, Privacy, Profile, ReactionKind, UserBrief } from "./types";

export interface HashtagHit {
  tag: string;
  public_posts?: number;
  count?: number;
}
export interface CommunityHit {
  id: string;
  slug: string;
  name: string;
  description: string;
  member_count: number;
  visibility?: string;
}
export interface Community {
  id: string;
  slug: string;
  name: string;
  description: string;
  member_count: number;
  created_at: number;
  visibility: "public" | "private";
  join_policy: "open" | "request" | "invite";
  members_can_invite: boolean;
  rules: string[];
  cover_url: string | null;
  membership: { role: "owner" | "admin" | "moderator" | "member"; suspended_until: number | null } | null;
  can: Record<"view_content" | "post" | "announce" | "moderate" | "approve_joins" | "invite" | "edit" | "manage_roles" | "manage_channels" | "ban" | "delete", boolean>;
}
export interface Discover {
  trending_hashtags: { tag: string; count: number }[];
  trending_posts: Post[];
  recommended_communities: CommunityHit[];
  active_discussions: Post[];
  popular_videos: unknown[];
  upcoming_events: unknown[];
}
export interface NotificationItem {
  id: string;
  type: string;
  count: number;
  actors: UserBrief[];
  actor_count: number;
  target_type: string | null;
  target_id: string | null;
  data: Record<string, unknown> | null;
  unread: boolean;
  created_at: number;
}

/** Media URLs come back relative (/api/media/...?s=signature); make them absolute for <img>. */
export const abs = (u: string | null | undefined) => (u ? (u.startsWith("http") ? u : CLOUD_API + u) : null);

const qs = (o: Record<string, string | number | null | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== null && v !== undefined && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

const json = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });

export type FeedTab = "for_you" | "following" | "latest";

export const socialApi = {
  feed: (tab: FeedTab, cursor?: string | null) => authed<Page<Post>>(`/api/feed${qs({ tab, cursor, limit: 15 })}`),
  post: (id: string) => authed<{ post: Post }>(`/api/posts/${id}`),
  createPost: (b: { body: string; audience: PostAudience; media_ids: string[]; link_url?: string | null; location_text?: string | null; community_id?: string | null; post_type?: string | null; poll?: { question: string; options: string[]; multi: boolean; anonymous: boolean; closes_at: number | null } }) =>
    authed<{ post: Post }>("/api/posts", json("POST", b)),
  editPost: (id: string, b: { body?: string; audience?: PostAudience }) => authed<{ post: Post }>(`/api/posts/${id}`, json("PATCH", b)),
  deletePost: (id: string) => authed(`/api/posts/${id}`, json("DELETE")),
  share: (id: string, body: string, audience: PostAudience = "public") => authed<{ post: Post }>(`/api/posts/${id}/share`, json("POST", { body, audience })),
  hide: (id: string) => authed(`/api/posts/${id}/hide`, json("POST")),
  react: (type: "posts" | "comments", id: string, kind: ReactionKind | null) =>
    authed<{ reaction: ReactionKind | null; summary: { kind: ReactionKind; count: number }[]; total: number }>(
      `/api/${type}/${id}/reaction`,
      kind ? json("PUT", { kind }) : json("DELETE"),
    ),
  comments: (postId: string, cursor?: string | null) => authed<Page<Comment>>(`/api/posts/${postId}/comments${qs({ cursor })}`),
  addComment: (postId: string, body: string, parent_id?: string | null) => authed<{ comment: Comment }>(`/api/posts/${postId}/comments`, json("POST", { body, parent_id })),
  editComment: (id: string, body: string) => authed(`/api/comments/${id}`, json("PATCH", { body })),
  deleteComment: (id: string) => authed(`/api/comments/${id}`, json("DELETE")),
  save: (type: string, id: string, on: boolean) => authed(`/api/saved/${type}/${id}`, json(on ? "PUT" : "DELETE")),
  saved: (cursor?: string | null) =>
    authed<Page<{ target_type: string; target_id: string; saved_at: number; item: Post | null; unavailable: boolean }>>(`/api/saved${qs({ cursor })}`),

  profile: (username: string) => authed<Profile>(`/api/users/${encodeURIComponent(username)}`),
  userPosts: (id: string, tab: "posts" | "photos", cursor?: string | null) => authed<Page<Post>>(`/api/users/${id}/${tab}${qs({ cursor })}`),
  userList: (id: string, list: "followers" | "following" | "friends", cursor?: string | null) => authed<Page<UserBrief>>(`/api/users/${id}/${list}${qs({ cursor })}`),
  updateMe: (b: Partial<{ display_name: string; bio: string; website: string | null; interests: string[]; avatar_media_id: string | null; cover_media_id: string | null }>) =>
    authed<{ ok: true; username: string }>("/api/users/me", json("PATCH", b)),
  privacy: () => authed<{ privacy: Privacy }>("/api/users/me/privacy"),
  setPrivacy: (p: Partial<Privacy>) => authed<{ privacy: Privacy }>("/api/users/me/privacy", json("PATCH", p)),
  nearbyShare: (lat: number, lng: number, visibility: "everyone" | "friends") => authed<{ sharing: boolean; expires_at: number }>("/api/nearby/me", json("PUT", { lat, lng, visibility })),
  nearbyStop: () => authed<{ sharing: boolean }>("/api/nearby/me", json("DELETE")),
  nearby: () => authed<{ sharing: boolean; visibility?: string; expires_at?: number; people: { user: UserBrief; distance: string; updated_at: number }[] }>("/api/nearby"),
  friendsMap: () => authed<{ me: { lat: number; lng: number } | null; friends: { user: UserBrief; lat: number; lng: number; updated_at: number }[] }>("/api/nearby/friends-map"),
  follow: (id: string, on: boolean) => authed<{ status?: string }>(`/api/users/${id}/follow`, json(on ? "POST" : "DELETE")),
  block: (id: string, on: boolean) => authed(`/api/users/${id}/block`, json(on ? "POST" : "DELETE")),
  blocked: () => authed<Page<UserBrief>>("/api/users/me/blocked"),
  suggested: () => authed<Page<UserBrief>>("/api/users/suggested"),
  friendRequest: (user_id: string) => authed<{ status: string; id?: string }>("/api/friend-requests", json("POST", { user_id })),
  friendRequestAction: (id: string, action: "accept" | "reject" | "cancel") => authed(`/api/friend-requests/${id}/${action}`, json("POST")),
  friendRequests: () => authed<{ incoming: { id: string; user: UserBrief }[]; outgoing: { id: string; user: UserBrief }[] }>("/api/friend-requests"),
  unfriend: (id: string) => authed(`/api/friends/${id}`, json("DELETE")),
  followRequests: () => authed<Page<{ user: UserBrief; created_at: number }>>("/api/follow-requests"),
  followRequestAction: (userId: string, action: "accept" | "reject") => authed(`/api/follow-requests/${userId}/${action}`, json("POST")),
  report: (target_type: string, target_id: string, reason: string, details?: string) =>
    authed<{ report: { id: string; status: string } }>("/api/reports", json("POST", { target_type, target_id, reason, details })),
  myReports: () => authed<Page<{ id: string; target_type: string; target_id: string; reason: string; status: string; created_at: number }>>("/api/reports/mine"),
  discover: () => authed<Discover>("/api/discover"),
  hashtagPosts: (tag: string, cursor?: string | null) => authed<Page<Post>>(`/api/hashtags/${encodeURIComponent(tag)}/posts${qs({ cursor })}`),
  searchAll: (q: string) => authed<{ people: UserBrief[]; posts: Post[]; hashtags: HashtagHit[]; communities: CommunityHit[] } | Page<never>>(`/api/search${qs({ q })}`),
  searchType: <T>(q: string, type: string, cursor?: string | null) => authed<Page<T>>(`/api/search${qs({ q, type, cursor })}`),
  notifications: (cursor?: string | null) => authed<Page<NotificationItem>>(`/api/notifications${qs({ cursor })}`),
  markRead: (ids: string[] | "all") => authed("/api/notifications/read", json("POST", ids === "all" ? { all: true } : { ids })),
  communities: (filter: "mine" | "discover", cursor?: string | null) => authed<Page<Community>>(`/api/communities${qs({ filter, cursor })}`),
  community: (idOrSlug: string) => authed<{ community: Community & { join_request_pending: boolean; banned: boolean } }>(`/api/communities/${encodeURIComponent(idOrSlug)}`),
  createCommunity: (b: { name: string; description: string; visibility: "public" | "private"; join_policy: "open" | "request" | "invite"; rules: string[] }) =>
    authed<{ community: Community }>("/api/communities", json("POST", b)),
  updateCommunity: (id: string, b: Partial<{ name: string; description: string; visibility: string; join_policy: string; rules: string[]; members_can_invite: boolean }>) =>
    authed<{ community: Community }>(`/api/communities/${id}`, json("PATCH", b)),
  joinCommunity: (id: string, message?: string) => authed<{ status: string }>(`/api/communities/${id}/join`, json("POST", { message })),
  leaveCommunity: (id: string) => authed(`/api/communities/${id}/leave`, json("POST")),
  communityPosts: (id: string, cursor?: string | null) => authed<Page<Post>>(`/api/communities/${id}/posts${qs({ cursor })}`),
  communityMembers: (id: string, cursor?: string | null) => authed<Page<{ user: UserBrief; role: string; joined_at: number; suspended_until?: number | null }>>(`/api/communities/${id}/members${qs({ cursor })}`),
  communityChannels: (id: string) => authed<Page<{ id: string; name: string; kind: string; mods_only_post: boolean }>>(`/api/communities/${id}/channels`),
  openChannel: (id: string, ch: string) => authed<{ conversation_id: string; can_post: boolean }>(`/api/communities/${id}/channels/${ch}/open`, json("POST")),
  createChannel: (id: string, name: string, kind: string) => authed(`/api/communities/${id}/channels`, json("POST", { name, kind })),
  communityFiles: (id: string) => authed<Page<{ id: string; post_id: string; thumb_url: string; url: string; created_at: number }>>(`/api/communities/${id}/files`),
  joinRequests: (id: string) => authed<Page<{ id: string; user: UserBrief; message: string | null }>>(`/api/communities/${id}/join-requests`),
  joinRequestAction: (id: string, rid: string, action: "approve" | "deny") => authed(`/api/communities/${id}/join-requests/${rid}/${action}`, json("POST")),
  communityReports: (id: string) => authed<Page<{ id: string; target_type: string; target_id: string; reason: string; details: string | null; status: string; created_at: number }>>(`/api/communities/${id}/reports`),
  resolveReport: (id: string, rid: string, status: "reviewing" | "actioned" | "dismissed") => authed(`/api/communities/${id}/reports/${rid}/${status}`, json("POST")),
  modPost: (id: string, pid: string, action: "pin" | "unpin" | "lock" | "unlock" | "remove") => authed(`/api/communities/${id}/posts/${pid}/${action}`, json("POST", {})),
  memberAction: (id: string, uid: string, action: "suspend" | "unsuspend" | "ban" | "unban", hours?: number) => authed(`/api/communities/${id}/members/${uid}/${action}`, json("POST", { hours })),
  setRole: (id: string, uid: string, role: "admin" | "moderator" | "member") => authed(`/api/communities/${id}/members/${uid}`, json("PATCH", { role })),
  createInvite: (id: string, max_uses: number, expires_in_hours: number) => authed<{ token: string; path: string; expires_at: number }>(`/api/communities/${id}/invites`, json("POST", { max_uses, expires_in_hours })),
  invite: (token: string) => authed<{ community: CommunityHit & { visibility: string }; uses_left: number }>(`/api/invites/${encodeURIComponent(token)}`),
  acceptInvite: (token: string) => authed<{ status: string; slug: string; community_id: string }>(`/api/invites/${encodeURIComponent(token)}/accept`, json("POST")),
  deleteMedia: (id: string) => authed(`/api/media/${id}`, json("DELETE")),
  searchUsers: (q: string) => authed<{ users: UserBrief[] }>(`/api/users/search${qs({ q })}`),
};

/** Multipart upload with progress (fetch has no upload progress, so XHR). Abortable. */
export function uploadMedia(
  form: FormData,
  onProgress: (fraction: number) => void,
): { promise: Promise<{ media: { id: string; width: number; height: number } }>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<{ media: { id: string; width: number; height: number } }>((resolve, reject) => {
    xhr.open("POST", `${CLOUD_API}/api/media`);
    const token = useSession.getState().access;
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let body: any = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(body);
      else reject(new Error(body?.detail || body?.error || `upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("network error during upload"));
    xhr.onabort = () => reject(new Error("cancelled"));
    xhr.send(form);
  });
  return { promise, abort: () => xhr.abort() };
}
