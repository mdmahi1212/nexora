import { DEV_GATEWAY } from "./config";
import { requestJson } from "./http";
import type { Conversation, Message, User } from "@/types";

export interface GatewayHealth {
  ok: boolean;
  service: string;
  gateway_id: string;
  gateway_name: string;
  lan_url: string;
  ports: { http: number; tcp: number; udp: number };
  tcp_listening: boolean;
  udp_running: boolean;
  pairing_required: boolean;
  cloud_sync_configured: boolean;
}

export interface SyncReport {
  pushed: number;
  inserted: number;
  duplicate: number;
  rejected: number;
  pulled: number;
  relogin_needed: boolean;
  error: string | null;
  pending: number;
  skipped?: string;
}

export interface Device {
  id: string;
  name: string;
  ip: string | null;
  paired_via: string;
  created_at: number;
  last_seen_at: number | null;
  revoked_at: number | null;
  current: boolean;
}

export interface Pairing {
  url: string;
  code: string;
  expires_at: number;
  qr_svg: string;
}

let base: string | null = null;
export const gatewayBase = () => base;
export const gatewayWsBase = () => (base ?? "").replace(/^http/, "ws");

/**
 * Find the local gateway. Same origin first (the gateway serves this app on the LAN),
 * then the dev URL. Returns null if no gateway is reachable from this origin.
 */
export async function detectGateway(): Promise<GatewayHealth | null> {
  const candidates = [window.location.origin, DEV_GATEWAY].filter(Boolean);
  for (const c of [...new Set(candidates)]) {
    try {
      const h = await requestJson<GatewayHealth>(c + "/api/health", { timeoutMs: 2500 });
      if (h?.service === "nexora-gateway") {
        base = c;
        return h;
      }
    } catch {
      /* try next */
    }
  }
  base = null;
  return null;
}

let localToken: string | null = null;
export const setLocalToken = (t: string | null) => {
  localToken = t;
};
export const getLocalToken = () => localToken;

const url = (p: string) => {
  if (!base) throw new Error("gateway not available");
  return base + p;
};
type RawConv = { id: string; kind: "DIRECT" | "GROUP"; title: string | null; members: string[]; last_message: Message | null; cloud_linked: number };

export const gatewayApi = {
  health: () => requestJson<GatewayHealth>(url("/api/health"), { timeoutMs: 3000 }),
  createSession: (display_name: string, cloud_access_token?: string | null, pairing_secret?: string | null) =>
    requestJson<{ token: string; user: User }>(url("/api/local/session"), {
      method: "POST",
      body: JSON.stringify({
        display_name,
        cloud_access_token: cloud_access_token ?? undefined,
        pairing_secret: pairing_secret ?? undefined,
        device_name: deviceName(),
      }),
    }),
  sync: (cloud_access_token: string) =>
    requestJson<SyncReport>(url("/api/local/sync"), { method: "POST", token: localToken, body: JSON.stringify({ cloud_access_token }), timeoutMs: 30_000 }),
  syncStatus: () => requestJson<{ pending: number }>(url("/api/local/sync/status"), { token: localToken }),
  devices: () => requestJson<{ devices: Device[] }>(url("/api/local/devices"), { token: localToken }),
  revokeDevice: (id: string) => requestJson<{ ok: true }>(url(`/api/local/devices/${id}`), { method: "DELETE", token: localToken }),
  createPairing: () => requestJson<Pairing>(url("/api/local/pairing"), { method: "POST", token: localToken }),
  diagStatus: () => requestJson<any>(url("/diagnostics/status"), { timeoutMs: 4000 }),
  diagEvents: (since: number) => requestJson<{ events: DiagEvent[] }>(url(`/diagnostics/events?since=${since}`), { timeoutMs: 4000 }),
  testTcp: () => requestJson<any>(url("/diagnostics/test/tcp"), { method: "POST" }),
  testUdp: () => requestJson<any>(url("/diagnostics/test/udp?wait=2"), { method: "POST", timeoutMs: 6000 }),
  testMesh: () => requestJson<any>(url("/diagnostics/test/mesh"), { method: "POST", timeoutMs: 6000 }),
  testFile: () => requestJson<any>(url("/diagnostics/test/file"), { method: "POST", timeoutMs: 30_000 }),
  me: () => requestJson<{ user: User }>(url("/api/local/me"), { token: localToken }),
  users: () => requestJson<{ users: User[] }>(url("/api/local/users"), { token: localToken }),
  nearby: () =>
    requestJson<{ people: { user: User; device: string; rtt_ms: number | null; since: number | null; via: "lan" | "this-gateway" }[]; me: { device: string; mode: string; linked_devices: number } }>(
      url("/api/local/nearby"), { token: localToken, timeoutMs: 4000 }),
  conversations: async (people: Map<string, User>): Promise<Conversation[]> => {
    const r = await requestJson<{ conversations: RawConv[] }>(url("/api/local/conversations"), { token: localToken });
    return r.conversations.map((c) => toConversation(c, people));
  },
  createConversation: async (member_ids: string[], people: Map<string, User>, opts: { id?: string; title?: string; cloud_linked?: boolean } = {}) => {
    const r = await requestJson<{ conversation: RawConv }>(url("/api/local/conversations"), {
      method: "POST",
      token: localToken,
      body: JSON.stringify({ member_ids, ...opts }),
    });
    return toConversation({ ...r.conversation, last_message: null }, people);
  },
  messages: (cid: string, before?: number) =>
    requestJson<{ messages: Message[]; has_more: boolean }>(url(`/api/local/conversations/${cid}/messages?limit=50${before ? `&before=${before}` : ""}`), {
      token: localToken,
    }),
};

export interface DiagEvent {
  seq: number;
  at: number;
  source: string;
  kind: string;
  message: string;
}

function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "Device";
  const br = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${br} on ${os}`;
}

function toConversation(c: RawConv, people: Map<string, User>): Conversation {
  return {
    id: c.id,
    onLocal: true,
    onCloud: !!c.cloud_linked,
    kind: c.kind,
    title: c.title,
    members: c.members.map((id) => people.get(id) ?? { id, display_name: "Unknown" }),
    last_message: c.last_message,
  };
}
