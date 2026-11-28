import { authed } from "@/lib/cloudApi";
import type { Page, UserBrief } from "./types";

const json = (method: string, body?: unknown): RequestInit => ({ method, body: body === undefined ? undefined : JSON.stringify(body) });
const qs = (o: Record<string, unknown>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

export interface StoryTrayItem { author: UserBrief; count: number; unseen: number; latest_at: number; mine: boolean }
export interface Story { id: string; kind: "image" | "text" | "video"; text: string | null; bg: string; font_size: number; overlays: { emoji: string; x: number; y: number; scale?: number }[]; created_at: number; expires_at: number; seen: boolean; media_url: string | null; view_count?: number }
export interface EventItem {
  id: string; title: string; description: string; starts_at: string; ends_at: string; timezone: string; format: "in_person" | "online" | "hybrid";
  venue: string | null; meeting_url: string | null; meeting_url_hidden: boolean; visibility: string; capacity: number | null; cover_url: string | null;
  organizer: UserBrief; counts: { going: number; interested: number; waitlist: number }; my_status: string | null; is_organizer: boolean; google_calendar_url: string; community_id: string | null;
}
export interface Listing {
  id: string; seller_id: string; seller: UserBrief; title: string; description: string; category: string; price_minor: number; currency: string; condition: string;
  availability: "available" | "reserved" | "sold"; location_text: string | null; created_at: number; images: { id: string; url: string; thumb_url: string }[]; is_seller: boolean; saved: boolean;
}
export interface Poll { id: string; question: string; multi: boolean; anonymous: boolean; closes_at: number | null; closed: boolean; my_votes: string[]; total_voters: number; options: { id: string; label: string; votes: number | null; voters?: UserBrief[] }[] }
export interface Collection { id: string; name: string; is_private: number | boolean; item_count?: number }

export const richApi = {
  tray: () => authed<{ items: StoryTrayItem[] }>("/api/stories/tray"),
  userStories: (id: string) => authed<{ author: UserBrief; items: Story[] }>(`/api/stories/user/${id}`),
  createStory: (b: Record<string, unknown>) => authed<{ story: { id: string } }>("/api/stories", json("POST", b)),
  viewStory: (id: string) => authed(`/api/stories/${id}/view`, json("POST")),
  storyViewers: (id: string) => authed<Page<{ user: UserBrief; viewed_at: number }>>(`/api/stories/${id}/viewers`),
  replyStory: (id: string, text: string) => authed<{ conversation_id: string }>(`/api/stories/${id}/reply`, json("POST", { text })),
  deleteStory: (id: string) => authed(`/api/stories/${id}`, json("DELETE")),
  videoFeed: (cursor?: string | null) => authed<Page<{ id: string; caption: string; url: string; poster_url: string; author: UserBrief; view_count: number }> & { storage_available: boolean }>(`/api/videos/feed${qs({ cursor })}`),
  createVideo: (media_id: string, caption: string, audience: "public" | "followers" | "friends") => authed<{ video: { id: string } }>("/api/videos", json("POST", { media_id, caption, audience })),
  viewVideo: (id: string) => authed(`/api/videos/${id}/view`, json("POST")),
  events: (list: string, cursor?: string | null) => authed<Page<EventItem>>(`/api/events${qs({ list, cursor })}`),
  event: (id: string) => authed<{ event: EventItem }>(`/api/events/${id}`),
  createEvent: (b: Record<string, unknown>) => authed<{ event: EventItem }>("/api/events", json("POST", b)),
  rsvp: (id: string, status: string) => authed<{ status: string; event: EventItem }>(`/api/events/${id}/rsvp`, json("PUT", { status })),
  inviteToEvent: (id: string, user_ids: string[]) => authed(`/api/events/${id}/invite`, json("POST", { user_ids })),
  attendees: (id: string, status: string) => authed<Page<UserBrief>>(`/api/events/${id}/attendees${qs({ status })}`),
  listings: (f: Record<string, unknown>, cursor?: string | null) => authed<Page<Listing>>(`/api/marketplace/listings${qs({ ...f, cursor })}`),
  listing: (id: string) => authed<{ listing: Listing }>(`/api/marketplace/listings/${id}`),
  createListing: (b: Record<string, unknown>) => authed<{ listing: Listing }>("/api/marketplace/listings", json("POST", b)),
  updateListing: (id: string, b: Record<string, unknown>) => authed<{ listing: Listing }>(`/api/marketplace/listings/${id}`, json("PATCH", b)),
  deleteListing: (id: string) => authed(`/api/marketplace/listings/${id}`, json("DELETE")),
  messageSeller: (id: string) => authed<{ conversation_id: string }>(`/api/marketplace/listings/${id}/message`, json("POST")),
  poll: (id: string) => authed<{ poll: Poll }>(`/api/polls/${id}/results`),
  vote: (id: string, option_ids: string[]) => authed<{ poll: Poll }>(`/api/polls/${id}/vote`, json("PUT", { option_ids })),
  collections: () => authed<{ items: Collection[] }>("/api/collections"),
  createCollection: (name: string) => authed<{ collection: Collection }>("/api/collections", json("POST", { name })),
  deleteCollection: (id: string) => authed(`/api/collections/${id}`, json("DELETE")),
  collection: (id: string) => authed<{ collection: { id: string; name: string; is_owner: boolean }; items: { target_id: string; item: unknown; unavailable: boolean }[] }>(`/api/collections/${id}`),
  saveTo: (postId: string, collection_id: string | null) => authed(`/api/saved/post/${postId}`, json("PUT", { collection_id })),
};

export const money = (minor: number, cur: string) => {
  const digits = ["KRW", "JPY"].includes(cur) ? 0 : 2;
  try {
    return new Intl.NumberFormat(undefined, { style: "currency", currency: cur, maximumFractionDigits: digits }).format(digits ? minor / 100 : minor);
  } catch {
    return `${minor} ${cur}`;
  }
};
