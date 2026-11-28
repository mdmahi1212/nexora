// Mirrors gateway/app/linkbridge/protocol.py (lb/1) — keep in sync.
export const LB_TYPES = [
  "HELLO", "PAIR_REQUEST", "PAIR_RESPONSE", "AUTH_CHALLENGE", "AUTH_RESPONSE", "HEARTBEAT", "CHAT_MESSAGE", "CHAT_ACK",
  "FILE_OFFER", "FILE_ACCEPT", "FILE_REJECT", "FILE_PAUSE", "FILE_RESUME", "FILE_START", "FILE_CHUNK", "FILE_ACK", "FILE_COMPLETE", "FILE_CANCEL",
  "SYNC_INDEX", "SYNC_PULL", "SYNC_PUSH", "CONNECTION_REQUEST", "CONNECTION_RESPONSE", "ERROR", "DISCONNECT",
] as const;
export type LbType = (typeof LB_TYPES)[number];

export type ConnState =
  | "DISCOVERING" | "AVAILABLE" | "NEGOTIATING" | "CONNECTING" | "CONNECTED_DIRECT_TCP" | "CONNECTED_DIRECT_QUIC"
  | "CONNECTED_RELAY" | "RECONNECTING" | "FAILED" | "OFFLINE" | "BLOCKED" | "UNKNOWN";

export interface Connection {
  state: ConnState;
  transport?: string | null;
  direct?: boolean | null;
  relayed?: boolean;
  rtt_ms?: number | null;
  setup_ms?: number | null;
  last_error?: string | null;
  since?: number;
  attempts?: number;
  next_retry_in_s?: number | null;
}

export interface LbPeer {
  device_id: string;
  name: string;
  fingerprint: string;
  trusted: boolean;
  blocked: boolean;
  verified: boolean;
  auto_accept: boolean;
  discovered: boolean;
  online: boolean;
  via?: "lan" | "manual";
  host?: string | null;
  last_seen?: number | null;
  connection: Connection;
  pairing?: { state: "WAITING_APPROVAL" | "PAIRED" | "FAILED"; sas: string; error?: string };
}

export interface LbStatus {
  running: boolean;
  device: { id: string; name: string; fingerprint: string };
  ports: { peer_tcp: number; udp: number | null };
  uptime_s: number;
  counts: { discovered: number; trusted: number; connected: number; pending_pair_requests: number };
  discovery: { enabled: boolean; multicast: boolean; interfaces: { name: string; ip: string; broadcast: string | null }[]; stats: Record<string, number> };
}

export interface PairRequest {
  id: string;
  device_id: string;
  name: string;
  fingerprint: string;
  host: string;
  sas: string;
  created_at: number;
}

export interface AuditEvent {
  id: number;
  ts: number;
  kind: string;
  peer_id: string | null;
  detail: Record<string, unknown>;
}

export interface LbConversation {
  id: string;
  title: string | null;
  members: string[];
  updated_at: number;
  last_body?: string | null;
}

export interface LbMessage {
  id: string;
  conversation_id: string;
  sender_id: string;
  body: string;
  created_at: number;
  attachment?: { names: string[]; batches: Record<string, string> } | null;
  deliveries?: { peer_id: string; status: "queued" | "sent" | "delivered" | "failed"; attempts: number }[];
}

export interface LbTransfer {
  id: string;
  direction: "in" | "out";
  peer_id: string;
  name: string;
  rel_path: string;
  batch_id: string;
  size: number;
  bytes_done: number;
  state: "offered" | "queued" | "active" | "paused" | "interrupted" | "completed" | "failed" | "cancelled" | "rejected";
  error: string | null;
  dest_path: string | null;
  speed_bps: number;
  eta_s: number | null;
  created_at: number;
}

export interface SyncFolder {
  id: string;
  path: string;
  peer_id: string;
  mode: "two-way" | "send-only" | "receive-only";
  paused: number;
  status: string;
  conflicts: number;
  files: number;
  created_at: number;
}

export interface SyncConflict {
  id: string;
  folder_id: string;
  rel_path: string;
  conflict_path: string;
  from_device: string;
  created_at: number;
}

export interface NatInfo {
  type: string;
  note: string;
  mappings: { server: string; mapped: string | null }[];
  udp_ok: boolean;
  measured_at: number;
  took_ms: number;
}

export interface NetworkInfo {
  measured_at: number;
  interfaces: { name: string; up: boolean; speed_mbps: number | null; mtu: number | null; ipv4: { address: string; netmask: string }[]; ipv6: string[] }[];
  default_gateway: { gateway: string; source: string; interface_ip?: string; interface?: string };
  chosen_interfaces: { name: string; ip: string; broadcast: string | null }[];
  nat: NatInfo | null;
  signal_url: string | null;
  relay_mode: string;
  show_peer_ips: boolean;
}

export interface PeerTestResult {
  device_id: string;
  measured_at: number;
  path: { state: string; label: string | null; rtt_ms: number | null };
  tcp_connect: { target?: string; ms?: number | null; error?: string | null };
  udp_probe: { target?: string; rtt_ms?: number | null; error?: string | null; note?: string };
  packet_loss?: { sent: number; received: number; loss_pct: number; rtt_ms: { min: number; avg: number; max: number } | null };
  throughput?: { ok: boolean; bytes?: number; seconds?: number; mb_per_s?: number; path?: string; method?: string; error?: string };
  classification?: string;
}

export interface PathInfo {
  device_id: string;
  state: string;
  kind: "TCP" | "QUIC" | "RELAY" | null;
  label: string | null;
  rtt_ms: number | null;
  endpoint: string | null;
  nat: string | null;
  last_attempt: { at: number; steps: { step: string; ok: boolean; detail: string; ms: number }[] } | null;
}

export interface LbSettings {
  device_name: string;
  discovery: boolean;
  multicast: boolean;
  peer_port: number;
  udp_port: number;
  transfer_dir: string;
  relay_mode: "off" | "worker" | "selfhosted";
  relay_url: string;
  bandwidth_kbps: number;
  show_peer_ips: boolean;
  notify_messages: boolean;
  notify_transfers: boolean;
  notify_pairing: boolean;
}
