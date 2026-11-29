import { gatewayBase } from "@/lib/gatewayApi";
import type { AuditEvent, LbConversation, LbMessage, LbPeer, LbStatus, LbTransfer, PairRequest, SyncConflict, SyncFolder, NetworkInfo, NatInfo, PeerTestResult, PathInfo, LbSettings } from "../types";

/** LinkBridge API (loopback-only on the gateway). The control token comes from /session and lives in memory only. */
let token: string | null = null;

export class LbUnavailable extends Error {}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!token && path !== "/session") await session();
  let r: Response;
  try {
    r = await fetch(`${gatewayBase()}/api/linkbridge${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(token ? { "X-LinkBridge-Token": token } : {}), ...(init.headers || {}) },
    });
  } catch {
    throw new LbUnavailable("The Nexora gateway is not reachable from this page.");
  }
  if (r.status === 404) throw new LbUnavailable("LinkBridge is turned off on this gateway (NEXORA_LINKBRIDGE_ENABLED=false).");
  if (r.status === 403 && path === "/session") throw new LbUnavailable("LinkBridge only works on the computer running the gateway.");
  if (r.status === 403 && token) {
    token = null; // gateway restarted → new token
    return call(path, init);
  }
  if (!(r.headers.get("content-type") || "").includes("application/json"))
    throw new LbUnavailable("web"); // the website (or anything without a Nexora gateway) answered with a page, not the LinkBridge API
  if (r.status === 503) throw new LbUnavailable((await r.json().catch(() => ({})))?.detail || "LinkBridge is not running.");
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json() as Promise<T>;
}

export async function session() {
  const s = await call<{ token: string; device: LbStatus["device"] }>("/session");
  token = s.token;
  return s;
}

export const wsUrl = () => {
  const b = gatewayBase() || window.location.origin;
  return `${b.replace(/^http/, "ws")}/api/linkbridge/ws?token=${encodeURIComponent(token || "")}`;
};

const post = <T,>(path: string, body: unknown = {}) => call<T>(path, { method: "POST", body: JSON.stringify(body) });

export const lbApi = {
  status: () => call<LbStatus>("/status"),
  peers: () => call<{ peers: LbPeer[] }>("/peers").then((r) => r.peers),
  connect: (host: string, port?: number) => post<{ ok: boolean; trusted?: boolean; error?: string; name?: string }>("/peers/connect", { host, port }),
  pair: (id: string) => post<{ ok: boolean; sas?: string; error?: string }>(`/peers/${id}/pair`),
  revoke: (id: string) => post(`/peers/${id}/revoke`),
  block: (id: string) => post(`/peers/${id}/block`),
  unblock: (id: string) => post(`/peers/${id}/unblock`),
  autoAccept: (id: string, on: boolean) => post(`/peers/${id}/auto-accept`, { on }),
  requests: () => call<{ requests: PairRequest[] }>("/pairing/requests").then((r) => r.requests),
  decide: (rid: string, approve: boolean) => post(`/pairing/requests/${rid}/${approve ? "approve" : "reject"}`),
  pairCode: () => post<{ code: string; qr_svg: string; expires_in_s: number }>("/pairing/code"),
  useCode: (code: string) => post<{ ok: boolean; error?: string; sas?: string }>("/pairing/use-code", { code }),
  conversations: () => call<{ conversations: LbConversation[] }>("/conversations").then((r) => r.conversations),
  createConversation: (members: string[], title?: string) => post<{ ok: boolean; conversation?: LbConversation; error?: string }>("/conversations", { members, title }),
  messages: (cid: string) => call<{ messages: LbMessage[] }>(`/conversations/${cid}/messages`).then((r) => r.messages),
  send: (cid: string, body: string, staged?: string) => post<{ ok: boolean; error?: string }>(`/conversations/${cid}/messages`, { body, staged }),
  retry: (mid: string) => post(`/messages/${mid}/retry`),
  search: (q: string) => call<{ results: (LbMessage & { conversation_id: string })[] }>(`/search?q=${encodeURIComponent(q)}`).then((r) => r.results),
  transfers: () => call<{ transfers: LbTransfer[] }>("/transfers").then((r) => r.transfers),
  sendFiles: (peer_id: string, opts: { staged?: string; paths?: string[] }) => post<{ ok: boolean; batch_id: string }>("/transfers", { peer_id, ...opts }),
  accept: (ids: string[], dest?: string) => post<{ accepted: number; errors: Record<string, string> }>("/transfers/accept", { ids, dest }),
  reject: (ids: string[]) => post("/transfers/reject", { ids }),
  transferAction: (id: string, action: "pause" | "resume" | "cancel" | "retry") => post(`/transfers/${id}/${action}`),
  roots: () => call<{ received: string; roots: string[] }>("/roots"),
  /** Stream files (with folder-relative paths) to the gateway's staging area; returns the batch id. */
  stage: async (files: { file: File; path: string }[]) => {
    if (!token) await session();
    const batch = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
    for (const f of files) {
      const r = await fetch(`${gatewayBase()}/api/linkbridge/stage/${batch}?path=${encodeURIComponent(f.path)}`, { method: "POST", body: f.file, headers: { "X-LinkBridge-Token": token || "" } });
      if (!r.ok) throw new Error(`upload failed: ${r.status}`);
    }
    return batch;
  },
  syncFolders: () => call<{ folders: SyncFolder[] }>("/sync/folders").then((r) => r.folders),
  addSyncFolder: (path: string, peer_id: string, mode: "two-way" | "send-only") => post<{ ok: boolean }>("/sync/folders", { path, peer_id, mode }),
  syncAction: (id: string, action: "pause" | "resume" | "sync-now" | "remove") => post(`/sync/folders/${id}/${action}`),
  conflicts: (id: string) => call<{ conflicts: SyncConflict[] }>(`/sync/folders/${id}/conflicts`).then((r) => r.conflicts),
  resolve: (cid: string, keep: "mine" | "theirs" | "both") => post(`/sync/conflicts/${cid}/resolve`, { keep }),
  history: (id: string, path: string) => call<{ versions: { file: string; size: number; saved: number }[] }>(`/sync/folders/${id}/history?path=${encodeURIComponent(path)}`).then((r) => r.versions),
  network: () => call<NetworkInfo>("/network"),
  natCheck: () => post<NatInfo>("/network/nat-check"),
  peerTests: (id: string, throughput: boolean, seconds = 5) => post<PeerTestResult>(`/peers/${id}/tests?throughput=${throughput}&seconds=${seconds}`),
  path: (id: string) => call<PathInfo>(`/peers/${id}/path`),
  connectInternet: (id: string) => post<{ ok: boolean; state: string; error?: string; attempt?: PathInfo["last_attempt"] }>(`/peers/${id}/connect-internet`),
  relayStats: () => call<{ relay_mode: string; stats: { device_id: string; name: string; day?: string; bytes?: Record<string, number>; cap?: number; error?: string }[] }>("/relay/stats"),
  settings: () => call<{ settings: LbSettings; identity: { device_id: string; fingerprint: string } }>("/settings"),
  saveSettings: (patch: Partial<LbSettings>) => call<{ ok: boolean; restart_required: string[] }>("/settings", { method: "PUT", body: JSON.stringify(patch) }),
  regenerateIdentity: () => post<{ ok: boolean; fingerprint?: string; error?: string }>("/settings/regenerate-identity", { confirm: "UNPAIR-EVERYONE" }),
  audit: (kind = "", limit = 200) => call<{ events: AuditEvent[] }>(`/audit?kind=${encodeURIComponent(kind)}&limit=${limit}`).then((r) => r.events),
};
