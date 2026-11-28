/**
 * Realtime social events via the user's UserInbox Durable Object. Events only say "something changed";
 * the UI refetches through the authorized API. Reconnects with backoff.
 */
import { create } from "zustand";
import { CLOUD_WS } from "@/lib/config";
import { authed } from "@/lib/cloudApi";

interface Live {
  unread: number;
  newPosts: number;
  connected: boolean;
  lastEventAt: number;
}

export const useSocialLive = create<Live>(() => ({ unread: 0, newPosts: 0, connected: false, lastEventAt: 0 }));

let ws: WebSocket | null = null;
/** cloud live-channel events (calls, games, waves) relayed through this inbox socket */
export const cloudLiveListeners = new Set<(ev: { from: { id: string; display_name: string }; kind: string; data: unknown; at: number; via: "cloud" }) => void>();
let stopped = true;
let retry: ReturnType<typeof setTimeout> | null = null;
let attempt = 0;

export async function refreshUnread() {
  try {
    const r = await authed<{ count: number }>("/api/notifications/unread-count");
    useSocialLive.setState({ unread: r.count });
  } catch {
    /* offline or not deployed yet */
  }
}

async function open() {
  if (stopped) return;
  try {
    const { ticket } = await authed<{ ticket: string }>("/api/inbox/ticket", { method: "POST" });
    if (stopped) return;
    const sock = new WebSocket(`${CLOUD_WS}/api/ws/inbox?ticket=${encodeURIComponent(ticket)}`);
    ws = sock;
    sock.onopen = () => {
      attempt = 0;
      useSocialLive.setState({ connected: true });
    };
    sock.onmessage = (e) => {
      const ev = JSON.parse(e.data);
      useSocialLive.setState({ lastEventAt: Date.now() });
      if (ev.type === "notification.new") useSocialLive.setState((s) => ({ unread: s.unread + 1 }));
      if (ev.type === "live") for (const fn of cloudLiveListeners) fn(ev);
      if (ev.type === "feed.new_posts") useSocialLive.setState((s) => ({ newPosts: s.newPosts + (ev.count ?? 1) }));
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      useSocialLive.setState({ connected: false });
      schedule();
    };
  } catch {
    schedule();
  }
}

function schedule() {
  if (stopped) return;
  const delay = Math.min(30_000, 1000 * 2 ** attempt++);
  retry = setTimeout(() => void open(), delay);
}

export function startSocialLive() {
  if (!stopped) return;
  stopped = false;
  void refreshUnread();
  void open();
}

export function stopSocialLive() {
  stopped = true;
  if (retry) clearTimeout(retry);
  ws?.close();
  ws = null;
  useSocialLive.setState({ unread: 0, newPosts: 0, connected: false });
}
