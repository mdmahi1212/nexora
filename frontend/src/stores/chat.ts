import { create } from "zustand";
import type { Conversation, DeliveryStatus, Message, User } from "@/types";

const RANK: Record<DeliveryStatus, number> = {
  PENDING: 0,
  SENDING: 1,
  SENT_TO_GATEWAY: 2,
  PERSISTED: 3,
  DELIVERED: 4,
  READ: 5,
  FAILED: -1,
};

/** Status only moves forward. FAILED can only replace a not-yet-persisted state; anything replaces FAILED. */
export function mergeStatus(a: DeliveryStatus, b: DeliveryStatus): DeliveryStatus {
  if (b === "FAILED") return RANK[a] >= RANK.PERSISTED ? a : "FAILED";
  if (a === "FAILED") return b;
  return RANK[b] > RANK[a] ? b : a;
}

const sortKey = (m: Message) => m.created_at || m.client_timestamp;

export interface HistoryState {
  loading: boolean;
  error: string | null;
  hasMore: boolean;
  loaded: boolean;
}

interface ChatState {
  conversations: Record<string, Conversation>;
  messages: Record<string, Message[]>;
  history: Record<string, HistoryState>;
  typing: Record<string, Record<string, number>>;
  online: Record<string, boolean>;
  listLoading: boolean;
  listError: string | null;
  setAllConversations: (list: Conversation[]) => void;
  upsertConversation: (c: Conversation) => void;
  upsertMessages: (cid: string, msgs: Message[]) => void;
  setDelivery: (messageId: string, status: DeliveryStatus, patch?: Partial<Message>, force?: boolean) => void;
  setHistory: (cid: string, h: Partial<HistoryState>) => void;
  setTyping: (cid: string, userId: string, typing: boolean) => void;
  setOnline: (userId: string, online: boolean) => void;
  setList: (s: { listLoading?: boolean; listError?: string | null }) => void;
  reset: () => void;
}

const initial = {
  conversations: {},
  messages: {},
  history: {},
  typing: {},
  online: {},
  listLoading: false,
  listError: null,
};

export const useChat = create<ChatState>((set) => ({
  ...initial,

  setAllConversations: (list) =>
    set((s) => {
      const next: Record<string, Conversation> = {};
      for (const c of list) {
        const prev = s.conversations[c.id];
        const keepLast = prev?.last_message && (!c.last_message || sortKey(prev.last_message) > sortKey(c.last_message));
        next[c.id] = { ...prev, ...c, last_message: keepLast ? prev!.last_message : c.last_message };
      }
      return { conversations: next };
    }),

  upsertConversation: (c) => set((s) => ({ conversations: { ...s.conversations, [c.id]: { ...s.conversations[c.id], ...c } } })),

  upsertMessages: (cid, msgs) =>
    set((s) => {
      const byId = new Map((s.messages[cid] ?? []).map((m) => [m.id, m]));
      for (const m of msgs) {
        const prev = byId.get(m.id);
        byId.set(m.id, prev ? { ...prev, ...m, delivery_status: mergeStatus(prev.delivery_status, m.delivery_status) } : m);
      }
      const list = [...byId.values()].sort((a, b) => sortKey(a) - sortKey(b));
      const last = list[list.length - 1] ?? null;
      const conv = s.conversations[cid];
      return {
        messages: { ...s.messages, [cid]: list },
        conversations: conv && last && (!conv.last_message || sortKey(last) >= sortKey(conv.last_message))
          ? { ...s.conversations, [cid]: { ...conv, last_message: last } }
          : s.conversations,
      };
    }),

  setDelivery: (id, status, patch, force) =>
    set((s) => {
      for (const [cid, list] of Object.entries(s.messages)) {
        const i = list.findIndex((m) => m.id === id);
        if (i === -1) continue;
        const copy = list.slice();
        copy[i] = { ...copy[i], ...patch, delivery_status: force ? status : mergeStatus(copy[i].delivery_status, status) };
        return { messages: { ...s.messages, [cid]: copy } };
      }
      return {};
    }),

  setHistory: (cid, h) =>
    set((s) => ({
      history: { ...s.history, [cid]: { ...{ loading: false, error: null, hasMore: false, loaded: false }, ...s.history[cid], ...h } },
    })),

  setTyping: (cid, userId, typing) =>
    set((s) => {
      const cur = { ...(s.typing[cid] ?? {}) };
      if (typing) cur[userId] = Date.now();
      else delete cur[userId];
      return { typing: { ...s.typing, [cid]: cur } };
    }),

  setOnline: (userId, online) => set((s) => ({ online: { ...s.online, [userId]: online } })),
  setList: (x) => set(x),
  reset: () => set(initial),
}));

export function conversationTitle(c: Conversation, me: string | null): string {
  if (c.title) return c.title;
  const others = c.members.filter((m) => m.id !== me);
  return others.map((m) => m.display_name).join(", ") || "Just you";
}

export function otherMember(c: Conversation, me: string | null): User | undefined {
  return c.members.find((m) => m.id !== me);
}
