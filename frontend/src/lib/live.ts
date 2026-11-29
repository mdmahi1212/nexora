/**
 * Live channel client: instant, unstored events between people — call signalling, game moves, waves, locations —
 * plus walkie-talkie voice. LAN first (gateway WebSocket → mesh TCP / UDP between devices), cloud as fallback
 * (POST /api/live/send → recipient's realtime inbox).
 */
import { authed, cloudEnabled } from "./cloudApi";
import { gatewayBase, getLocalToken } from "./gatewayApi";
import { cloudLiveListeners } from "@/services/social/live";
import { useSession } from "@/stores/session";

export type LiveEvent = { from: { id: string; display_name: string }; kind: string; data: any; at: number; via: "lan" | "cloud"; from_device?: string };
type Listener = (ev: LiveEvent) => void;
type VoiceListener = (sender: string, seq: number, audio: Uint8Array) => void;

const listeners = new Set<Listener>();
const voiceListeners = new Set<VoiceListener>();
let ws: WebSocket | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let started = false;

cloudLiveListeners.add((ev) => listeners.forEach((fn) => fn(ev as LiveEvent)));

export function startLive() {
  if (started) return;
  started = true;
  connect();
}

function connect() {
  const token = getLocalToken();
  const base = gatewayBase();
  if (!token || base === null) {
    timer = setTimeout(connect, 3000);
    return;
  }
  const u = (base || location.origin).replace(/^http/, "ws") + `/ws/live?token=${encodeURIComponent(token)}`;
  const s = new WebSocket(u);
  s.binaryType = "arraybuffer";
  s.onopen = () => (ws = s);
  s.onmessage = (e) => {
    if (typeof e.data === "string") {
      const ev = JSON.parse(e.data);
      if (ev.kind) listeners.forEach((fn) => fn(ev));
    } else {
      const b = new Uint8Array(e.data as ArrayBuffer);
      if (b.length < 21) return;
      const hex = [...b.slice(0, 16)].map((x) => x.toString(16).padStart(2, "0")).join("");
      const sender = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
      const seq = new DataView(b.buffer, b.byteOffset + 16, 4).getUint32(0);
      voiceListeners.forEach((fn) => fn(sender, seq, b.slice(20)));
    }
  };
  s.onclose = () => {
    if (ws === s) ws = null;
    timer = setTimeout(connect, 3000);
  };
}

export const lanLive = () => !!ws && ws.readyState === WebSocket.OPEN;

export function onLive(fn: Listener) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
export function onVoice(fn: VoiceListener) {
  voiceListeners.add(fn);
  return () => void voiceListeners.delete(fn);
}

/** Send to one person (or "*" = everyone nearby, LAN only). via: "lan" | "cloud" | "auto" (LAN if connected). */
export async function liveSend(to: string, kind: string, data: unknown, via: "lan" | "cloud" | "auto" = "auto"): Promise<"lan" | "cloud"> {
  const useLan = via === "lan" || (via === "auto" && lanLive() && !!useSession.getState().localUser);
  if (useLan && lanLive()) {
    ws!.send(JSON.stringify({ to, kind, data }));
    return "lan";
  }
  if (to === "*") throw new Error("broadcast needs the Nexora app on a local network");
  if (!cloudEnabled() || !useSession.getState().cloudUser) throw new Error("not connected");
  await authed("/api/live/send", { method: "POST", body: JSON.stringify({ to, kind, data }) });
  return "cloud";
}

/** Walkie-talkie frame: [u32 seq][µ-law] to everyone nearby ("*") or one user. Travels device-to-device over UDP. */
export function sendVoice(seq: number, ulaw: Uint8Array, to: string = "*") {
  if (!lanLive()) return false;
  const head = to === "*" ? new Uint8Array(0) : new TextEncoder().encode("@" + to);
  const b = new Uint8Array(head.length + 4 + ulaw.length);
  b.set(head, 0);
  new DataView(b.buffer).setUint32(head.length, seq);
  b.set(ulaw, head.length + 4);
  ws!.send(b);
  return true;
}

export function stopLive() {
  if (timer) clearTimeout(timer);
  ws?.close();
  ws = null;
  started = false;
}
