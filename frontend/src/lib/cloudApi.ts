import { CLOUD_API } from "./config";
import { HttpError, requestJson } from "./http";
import type { Conversation, Message, User } from "@/types";

export interface AuthResult {
  user: User;
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

type TokenProvider = {
  getAccess: () => string | null;
  refresh: () => Promise<string | null>;
};

let tokens: TokenProvider = { getAccess: () => null, refresh: async () => null };
export function setTokenProvider(p: TokenProvider) {
  tokens = p;
}

export const cloudEnabled = () => !!CLOUD_API;

/** Raw token access for streaming requests that can't go through requestJson (Network Lab speed duel). */
export const cloudAuth = { get: () => tokens.getAccess(), refresh: () => tokens.refresh() };

/** Authenticated request; refreshes the access token once on 401. */
export async function authed<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!CLOUD_API) throw new HttpError(0, "cloud_not_configured");
  try {
    return await requestJson<T>(CLOUD_API + path, { ...init, token: tokens.getAccess() });
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) {
      const fresh = await tokens.refresh();
      if (fresh) return requestJson<T>(CLOUD_API + path, { ...init, token: fresh });
    }
    throw e;
  }
}

type RawConversation = Omit<Conversation, "onCloud" | "onLocal"> & { me?: string };
const tagCloud = (c: RawConversation): Conversation => ({ ...c, onCloud: true, onLocal: false });

export const cloudApi = {
  health: () => requestJson<{ ok: boolean; latency_ms: number }>(CLOUD_API + "/api/health", { timeoutMs: 5000 }),
  register: (username: string, password: string, display_name?: string) =>
    requestJson<AuthResult>(CLOUD_API + "/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ username, password, display_name }),
    }),
  login: (username: string, password: string) =>
    requestJson<AuthResult>(CLOUD_API + "/api/auth/login", { method: "POST", body: JSON.stringify({ username, password }) }),
  refresh: (refresh_token: string) =>
    requestJson<Omit<AuthResult, "user">>(CLOUD_API + "/api/auth/refresh", {
      method: "POST",
      timeoutMs: 6000, // startup waits on this: a slow/unreachable cloud must not hold the splash screen for long
      body: JSON.stringify({ refresh_token }),
    }),
  logout: (refresh_token: string) =>
    requestJson(CLOUD_API + "/api/auth/logout", { method: "POST", body: JSON.stringify({ refresh_token }) }).catch(() => null),
  me: () => authed<{ user: User }>("/api/auth/me"),
  searchUsers: (q: string) => authed<{ users: User[] }>(`/api/users/search?q=${encodeURIComponent(q)}`),
  conversations: async () => (await authed<{ conversations: RawConversation[] }>("/api/conversations")).conversations.map(tagCloud),
  createDirect: async (user_id: string) =>
    tagCloud((await authed<{ conversation: RawConversation }>("/api/conversations", { method: "POST", body: JSON.stringify({ kind: "DIRECT", user_id }) })).conversation),
  createGroup: async (title: string, member_ids: string[]) =>
    tagCloud(
      (await authed<{ conversation: RawConversation }>("/api/conversations", { method: "POST", body: JSON.stringify({ kind: "GROUP", title, member_ids }) })).conversation,
    ),
  messages: (cid: string, before?: number) =>
    authed<{ messages: Message[]; has_more: boolean }>(`/api/conversations/${cid}/messages?limit=50${before ? `&before=${before}` : ""}`),
  sendMessage: (cid: string, m: { id: string; content: string; content_type: string; client_timestamp: number }) =>
    authed<{ message: Message; duplicate: boolean }>(`/api/conversations/${cid}/messages`, { method: "POST", body: JSON.stringify(m) }),
  wsTicket: (cid: string) => authed<{ ticket: string }>(`/api/conversations/${cid}/ws-ticket`, { method: "POST" }),
  react: (messageId: string, emoji: string, remove = false) =>
    authed<{ ok: true }>(`/api/messages/${messageId}/reactions`, { method: "POST", body: JSON.stringify({ emoji, remove }) }),
};
