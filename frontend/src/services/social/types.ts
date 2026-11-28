export type ReactionKind = "like" | "love" | "haha" | "wow" | "sad" | "angry";
export type PostAudience = "public" | "followers" | "friends" | "close_friends" | "custom" | "only_me";
export type PrivacyAudience = "everyone" | "followers" | "friends" | "nobody";

export interface UserBrief {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  verified: boolean;
}

export interface MediaItem {
  id: string;
  kind: "image" | "video";
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  url: string | null;
  thumb_url: string | null;
}

export interface Post {
  id: string;
  kind: string;
  body: string;
  link_url: string | null;
  location_text: string | null;
  audience: PostAudience;
  community_id: string | null;
  post_type: string | null;
  poll_id?: string | null;
  pinned: boolean;
  locked: boolean;
  created_at: number;
  edited_at: number | null;
  author: UserBrief | null;
  media: MediaItem[];
  counts: { reactions: number; comments: number; shares: number };
  reaction_summary: { kind: ReactionKind; count: number }[];
  viewer: { reaction: ReactionKind | null; saved: boolean; is_author: boolean };
  shared?: Post | { unavailable: true };
  why?: string;
}

export interface Comment {
  id: string;
  parent_id: string | null;
  author: UserBrief | null;
  body: string;
  deleted: boolean;
  created_at: number;
  edited_at: number | null;
  reaction_count: number;
  viewer_reaction: ReactionKind | null;
  can_edit: boolean;
  can_delete: boolean;
  replies?: Comment[];
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Relationship {
  self: boolean;
  following: boolean;
  follow_pending: boolean;
  followed_by: boolean;
  friends: boolean;
  friend_request_sent: string | null;
  friend_request_received: string | null;
  blocked_by_me: boolean;
  blocked_me: boolean;
}

export interface Privacy {
  profile_visibility: PrivacyAudience;
  who_can_follow: PrivacyAudience;
  who_can_message: PrivacyAudience;
  who_can_comment: PrivacyAudience;
  who_can_friend_request: PrivacyAudience;
  default_post_audience: PostAudience;
  notification_prefs: Record<string, boolean>;
}

export interface Profile {
  user: UserBrief & {
    avatar_full_url: string | null;
    cover_url: string | null;
    bio: string;
    website: string | null;
    interests: string[];
    created_at: number;
  };
  private: boolean;
  counts: { followers: number; following: number; friends: number; posts: number } | null;
  mutual_friends: number;
  relationship: Relationship;
  can: { follow: boolean; friend_request: boolean; message: boolean };
  privacy?: Privacy;
}

export const REACTIONS: { kind: ReactionKind; emoji: string; label: string }[] = [
  { kind: "like", emoji: "👍", label: "Like" },
  { kind: "love", emoji: "❤️", label: "Love" },
  { kind: "haha", emoji: "😂", label: "Haha" },
  { kind: "wow", emoji: "😮", label: "Wow" },
  { kind: "sad", emoji: "😢", label: "Sad" },
  { kind: "angry", emoji: "😠", label: "Angry" },
];

export const AUDIENCE_LABEL: Record<PostAudience, string> = {
  public: "Public",
  followers: "Followers",
  friends: "Friends",
  close_friends: "Close friends",
  custom: "Custom list",
  only_me: "Only me",
};
