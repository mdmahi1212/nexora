import { create } from "zustand";
import { LbUnavailable, lbApi, session, wsUrl } from "../services/api";
import type { LbPeer, LbStatus, PairRequest } from "../types";

/** LinkBridge's own store (separate from NEXORA's NetworkManager / route badge). */
interface LbState {
  phase: "loading" | "ready" | "unavailable" | "error";
  reason: string | null;
  status: LbStatus | null;
  peers: LbPeer[];
  requests: PairRequest[];
  live: boolean;
  refresh: () => Promise<void>;
}

let ws: WebSocket | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let users = 0;

export const useLb = create<LbState>((set) => ({
  phase: "loading",
  reason: null,
  status: null,
  peers: [],
  requests: [],
  live: false,
  refresh: async () => {
    try {
      const [status, peers, requests] = await Promise.all([lbApi.status(), lbApi.peers(), lbApi.requests()]);
      set({ status, peers, requests, phase: "ready", reason: null });
    } catch (e) {
      set(e instanceof LbUnavailable ? { phase: "unavailable", reason: e.message } : { phase: "error", reason: String((e as Error).message || e) });
    }
  },
}));

let pending: ReturnType<typeof setTimeout> | null = null;
function refreshSoon() {
  if (pending) return;
  pending = setTimeout(() => {
    pending = null;
    void useLb.getState().refresh();
  }, 150);
}

function connect() {
  ws = new WebSocket(wsUrl());
  ws.onopen = () => useLb.setState({ live: true });
  ws.onmessage = () => refreshSoon(); // every push (connection / discovery / pairing / trust) → re-read the truth
  ws.onclose = () => {
    useLb.setState({ live: false });
    ws = null;
    if (users > 0) timer = setTimeout(connect, 3000);
  };
}

/** Called by the LinkBridge layout while it is mounted. */
export async function startLb() {
  users++;
  if (users > 1) return;
  try {
    await session();
  } catch (e) {
    useLb.setState({ phase: e instanceof LbUnavailable ? "unavailable" : "error", reason: (e as Error).message });
    return;
  }
  await useLb.getState().refresh();
  connect();
  // safety net in case a push is missed (e.g. discovery timeouts don't push)
  const poll = () => {
    if (users === 0) return;
    void useLb.getState().refresh();
    timer = setTimeout(poll, 5000);
  };
  timer = setTimeout(poll, 5000);
}

export function stopLb() {
  users = Math.max(0, users - 1);
  if (users > 0) return;
  if (timer) clearTimeout(timer);
  ws?.close();
  ws = null;
}

export function pillFor(state?: string, relayed?: boolean): [string, string] {
  if (relayed || state === "CONNECTED_RELAY") return ["Relayed", "bg-warn/15 text-warn"];
  if (state === "CONNECTED_DIRECT_QUIC") return ["QUIC direct", "bg-primary/15 text-primary"];
  if (state === "CONNECTED_DIRECT_TCP") return ["LAN · TLS", "bg-secondary/15 text-secondary"];
  if (state === "RECONNECTING" || state === "CONNECTING" || state === "NEGOTIATING") return [state.toLowerCase(), "bg-warn/15 text-warn"];
  if (state === "FAILED") return ["failed", "bg-danger/15 text-danger"];
  if (state === "AVAILABLE") return ["available", "bg-elevated text-text"];
  if (state === "BLOCKED") return ["blocked", "bg-danger/15 text-danger"];
  return [(state || "offline").toLowerCase(), "bg-elevated text-muted"];
}
