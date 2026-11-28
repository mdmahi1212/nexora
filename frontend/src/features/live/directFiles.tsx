import { create } from "zustand";
import { Check, X } from "lucide-react";
import { liveSend, onLive, type LiveEvent } from "@/lib/live";
import { toast } from "@/features/social/common/toast";

/**
 * Direct file sending (any size, nothing stored on a server): a WebRTC data channel straight between the two
 * devices. Setup messages ride the live channel (LAN or cloud relay); STUN finds a direct path over the internet.
 * Both people must be online. 64 KB chunks with back-pressure; SHA-256 verified at the end.
 */
type Peer = { id: string; display_name: string };
type Xfer = { id: string; peer: Peer; name: string; size: number; mime: string; dir: "out" | "in"; done: number; state: "offer" | "waiting" | "sending" | "receiving" | "done" | "failed" | "declined"; startedAt: number; via: "lan" | "cloud" | "auto" };
export const useDirect = create<{ xfers: Record<string, Xfer> }>(() => ({ xfers: {} }));
const set = (id: string, p: Partial<Xfer>) => useDirect.setState((s) => (s.xfers[id] ? { xfers: { ...s.xfers, [id]: { ...s.xfers[id], ...p } } } : s));
const ICE: RTCIceServer[] = navigator.onLine ? [{ urls: "stun:stun.cloudflare.com:3478" }, { urls: "stun:stun.l.google.com:19302" }] : [];
const CHUNK = 64 * 1024;
const pcs = new Map<string, RTCPeerConnection>();
const files = new Map<string, File>();
const offers = new Map<string, RTCSessionDescriptionInit>();
const ice = new Map<string, RTCIceCandidateInit[]>();

const hex = async (b: ArrayBuffer) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", b))].map((x) => x.toString(16).padStart(2, "0")).join("");

function newPc(id: string, peer: Peer, via: Xfer["via"]) {
  const pc = new RTCPeerConnection({ iceServers: ICE });
  pc.onicecandidate = (e) => e.candidate && void liveSend(peer.id, "file.ice", { id, cand: e.candidate.toJSON() }, via).catch(() => undefined);
  pc.onconnectionstatechange = () => pc.connectionState === "failed" && (set(id, { state: "failed" }), toast("Direct transfer failed (no direct path between the devices)", "error"));
  pcs.set(id, pc);
  return pc;
}

export async function sendDirect(peer: Peer, file: File, via: Xfer["via"] = "auto") {
  const id = crypto.randomUUID();
  const pc = newPc(id, peer, via);
  const ch = pc.createDataChannel("file", { ordered: true });
  ch.binaryType = "arraybuffer";
  ch.bufferedAmountLowThreshold = 1 << 20;
  files.set(id, file);
  useDirect.setState((s) => ({ xfers: { ...s.xfers, [id]: { id, peer, name: file.name, size: file.size, mime: file.type, dir: "out", done: 0, state: "waiting", startedAt: Date.now(), via } } }));
  ch.onopen = async () => {
    set(id, { state: "sending", startedAt: Date.now() });
    const buf = await file.arrayBuffer();
    for (let off = 0; off < buf.byteLength; off += CHUNK) {
      if (ch.bufferedAmount > 8 << 20) await new Promise<void>((r) => (ch.onbufferedamountlow = () => r()));
      ch.send(buf.slice(off, off + CHUNK));
      if ((off / CHUNK) % 16 === 0) set(id, { done: off });
    }
    ch.send(JSON.stringify({ end: true, sha256: await hex(buf) }));
    set(id, { done: file.size, state: "done" });
  };
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  try {
    const used = await liveSend(peer.id, "file.offer", { id, name: file.name, size: file.size, mime: file.type, sdp: offer }, via);
    set(id, { via: used });
  } catch (e) {
    set(id, { state: "failed" });
    toast(`Can't reach ${peer.display_name}: ${(e as Error).message}`, "error");
  }
}

export async function acceptDirect(id: string) {
  const x = useDirect.getState().xfers[id];
  const offer = offers.get(id);
  if (!x || !offer) return;
  const pc = newPc(id, x.peer, x.via);
  const parts: ArrayBuffer[] = [];
  pc.ondatachannel = (e) => {
    const ch = e.channel;
    ch.binaryType = "arraybuffer";
    set(id, { state: "receiving", startedAt: Date.now() });
    ch.onmessage = async (m) => {
      if (typeof m.data === "string") {
        const { sha256 } = JSON.parse(m.data);
        const blob = new Blob(parts, { type: x.mime || "application/octet-stream" });
        const ok = (await hex(await blob.arrayBuffer())) === sha256;
        set(id, { done: x.size, state: ok ? "done" : "failed" });
        if (!ok) return toast("File arrived corrupted (SHA-256 mismatch)", "error");
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = x.name;
        a.click();
        toast(`Received ${x.name} directly from ${x.peer.display_name}`);
        pc.close();
        return;
      }
      parts.push(m.data);
      if (parts.length % 16 === 0) set(id, { done: parts.length * CHUNK });
    };
  };
  await pc.setRemoteDescription(offer);
  for (const c of ice.get(id) ?? []) await pc.addIceCandidate(c).catch(() => undefined);
  const ans = await pc.createAnswer();
  await pc.setLocalDescription(ans);
  set(id, { state: "receiving" });
  await liveSend(x.peer.id, "file.answer", { id, sdp: ans }, x.via);
}

export function declineDirect(id: string) {
  const x = useDirect.getState().xfers[id];
  if (x) void liveSend(x.peer.id, "file.decline", { id }, x.via).catch(() => undefined);
  set(id, { state: "declined" });
}

export function installDirectFileHandlers() {
  return onLive(async (ev: LiveEvent) => {
    const d = ev.data || {};
    if (ev.kind === "file.offer") {
      offers.set(d.id, d.sdp);
      useDirect.setState((s) => ({ xfers: { ...s.xfers, [d.id]: { id: d.id, peer: ev.from, name: String(d.name).slice(0, 200), size: Number(d.size) || 0, mime: String(d.mime || ""), dir: "in", done: 0, state: "offer", startedAt: Date.now(), via: ev.via } } }));
    } else if (ev.kind === "file.answer") await pcs.get(d.id)?.setRemoteDescription(d.sdp);
    else if (ev.kind === "file.ice") {
      const pc = pcs.get(d.id);
      if (pc?.remoteDescription) await pc.addIceCandidate(d.cand).catch(() => undefined);
      else ice.set(d.id, [...(ice.get(d.id) ?? []), d.cand]);
    } else if (ev.kind === "file.decline") (set(d.id, { state: "declined" }), toast("File declined"));
  });
}

const fmt = (n: number) => (n < 1 << 20 ? `${(n / 1024).toFixed(0)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`);

export function DirectFilesPanel() {
  const xfers = Object.values(useDirect((s) => s.xfers)).filter((x) => x.state !== "declined" && !(x.state === "done" && Date.now() - x.startedAt > 60_000));
  if (!xfers.length) return null;
  return (
    <div className="fixed bottom-24 left-4 z-[75] w-80 space-y-2 lg:bottom-6">
      {xfers.map((x) => {
        const pct = x.size ? Math.min(100, Math.round((100 * x.done) / x.size)) : 0;
        const secs = (Date.now() - x.startedAt) / 1000;
        return (
          <div key={x.id} className="rounded-2xl border border-line bg-[#fff8ef] p-3 text-sm shadow-xl">
            <div className="flex items-center gap-2">
              <span className="truncate font-semibold">{x.name}</span>
              <span className="ml-auto shrink-0 text-xs text-muted">{fmt(x.size)}</span>
              {x.state !== "offer" && <button aria-label="Hide" onClick={() => useDirect.setState((s) => { const n = { ...s.xfers }; delete n[x.id]; return { xfers: n }; })}><X className="h-4 w-4" /></button>}
            </div>
            <div className="text-xs text-muted">{x.dir === "in" ? "from" : "to"} {x.peer.display_name} · direct {x.via === "lan" ? "(nearby)" : "(internet)"} · {x.state}{x.state === "sending" || x.state === "receiving" ? ` · ${fmt(x.done / Math.max(secs, 0.1))}/s` : ""}</div>
            {x.state === "offer" ? (
              <div className="mt-2 flex gap-2">
                <button onClick={() => void acceptDirect(x.id)} className="bg-primary inline-flex h-9 items-center gap-1 rounded-xl px-3 font-semibold text-white"><Check className="h-4 w-4" /> Receive</button>
                <button onClick={() => declineDirect(x.id)} className="h-9 rounded-xl bg-elevated px-3">Decline</button>
              </div>
            ) : (
              <div className="mt-2 h-1.5 overflow-hidden rounded bg-elevated"><div className="h-full bg-primary" style={{ width: `${x.state === "done" ? 100 : pct}%` }} /></div>
            )}
          </div>
        );
      })}
    </div>
  );
}
