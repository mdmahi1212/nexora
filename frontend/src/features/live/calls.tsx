import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff } from "lucide-react";
import { liveSend, onLive, type LiveEvent } from "@/lib/live";
import { toast } from "@/features/social/common/toast";
import { cancelNotice, notifyUser } from "@/lib/native";

/**
 * Voice & video calls (WebRTC). Signalling rides the live channel: on the LAN it goes device-to-device through the
 * gateways (works with NO internet — media flows directly between the two devices on the Wi-Fi/hotspot); online it
 * goes through the cloud relay and media uses STUN to find a direct path.
 */
type Peer = { id: string; display_name: string };
type Phase = "idle" | "calling" | "ringing" | "active";
const ICE: RTCIceServer[] = navigator.onLine ? [{ urls: "stun:stun.cloudflare.com:3478" }, { urls: "stun:stun.l.google.com:19302" }] : [];

interface CallState {
  phase: Phase;
  peer: Peer | null;
  video: boolean;
  via: "lan" | "cloud" | "auto";
  callId: string;
  local: MediaStream | null;
  remote: MediaStream | null;
  muted: boolean;
  camOff: boolean;
  startedAt: number | null;
  path: string | null;
}
export const useCall = create<CallState>(() => ({ phase: "idle", peer: null, video: false, via: "auto", callId: "", local: null, remote: null, muted: false, camOff: false, startedAt: null, path: null }));

let pc: RTCPeerConnection | null = null;
let pendingOffer: RTCSessionDescriptionInit | null = null;
let queuedIce: RTCIceCandidateInit[] = [];
let ringTimer: ReturnType<typeof setTimeout> | null = null;
let ring: { stop: () => void } | null = null;

function ringtone() {
  try {
    const ctx = new AudioContext();
    const g = ctx.createGain();
    g.gain.value = 0.0;
    g.connect(ctx.destination);
    const o = ctx.createOscillator();
    o.frequency.value = 480;
    o.connect(g);
    o.start();
    const iv = setInterval(() => {
      const t = ctx.currentTime;
      g.gain.setValueAtTime(0.08, t);
      g.gain.setValueAtTime(0, t + 0.9);
    }, 2000);
    return { stop: () => (clearInterval(iv), o.stop(), void ctx.close()) };
  } catch {
    return { stop: () => undefined };
  }
}

function newPc(peer: Peer, callId: string, via: "lan" | "cloud" | "auto") {
  const p = new RTCPeerConnection({ iceServers: ICE });
  p.onicecandidate = (e) => e.candidate && void liveSend(peer.id, "call.ice", { callId, cand: e.candidate.toJSON() }, via).catch(() => undefined);
  p.ontrack = (e) => useCall.setState({ remote: e.streams[0] });
  p.onconnectionstatechange = async () => {
    if (p.connectionState === "connected") {
      useCall.setState({ phase: "active", startedAt: Date.now() });
      try {
        const stats = await p.getStats();
        stats.forEach((r) => {
          if (r.type === "candidate-pair" && r.state === "succeeded" && r.nominated) {
            const loc = stats.get(r.localCandidateId);
            useCall.setState({ path: loc?.candidateType === "host" ? "direct on your network" : loc?.candidateType === "srflx" ? "direct over the internet" : "relayed" });
          }
        });
      } catch {
        /* stats are best effort */
      }
    }
    if (["failed", "closed"].includes(p.connectionState)) endCall("connection lost", false);
  };
  return p;
}

async function media(video: boolean) {
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: video ? { width: 640, height: 480 } : false });
}

export async function startCall(peer: Peer, video: boolean, via: "lan" | "cloud" | "auto" = "auto") {
  if (useCall.getState().phase !== "idle") return toast("You're already in a call", "error");
  const callId = crypto.randomUUID();
  try {
    const local = await media(video);
    pc = newPc(peer, callId, via);
    local.getTracks().forEach((t) => pc!.addTrack(t, local));
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    useCall.setState({ phase: "calling", peer, video, callId, local, via, muted: false, camOff: false });
    const used = await liveSend(peer.id, "call.offer", { callId, sdp: offer, video }, via);
    useCall.setState({ via: used });
    ringTimer = setTimeout(() => useCall.getState().phase === "calling" && endCall("no answer"), 40_000);
  } catch (e) {
    cleanup();
    toast(e instanceof DOMException ? "Microphone/camera permission is needed for calls" : `Can't call: ${(e as Error).message}`, "error");
  }
}

export async function acceptCall(withVideo: boolean) {
  const st = useCall.getState();
  if (st.phase !== "ringing" || !st.peer || !pendingOffer) return;
  ring?.stop();
  cancelNotice(`call:${st.callId}`); // the ongoing "Incoming call" notification shouldn't stay up during the call
  try {
    const local = await media(withVideo);
    pc = newPc(st.peer, st.callId, st.via);
    local.getTracks().forEach((t) => pc!.addTrack(t, local));
    await pc.setRemoteDescription(pendingOffer);
    for (const c of queuedIce) await pc.addIceCandidate(c).catch(() => undefined);
    queuedIce = [];
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    useCall.setState({ local, video: withVideo });
    await liveSend(st.peer.id, "call.answer", { callId: st.callId, sdp: answer }, st.via);
  } catch (e) {
    toast(`Couldn't answer: ${(e as Error).message}`, "error");
    endCall("error");
  }
}

export function endCall(reason = "ended", notify = true) {
  const st = useCall.getState();
  if (notify && st.peer && st.phase !== "idle") void liveSend(st.peer.id, "call.end", { callId: st.callId, reason }, st.via).catch(() => undefined);
  if (st.phase !== "idle" && reason !== "ended") toast(`Call ${reason}`);
  cleanup();
}

function cleanup() {
  cancelNotice(`call:${useCall.getState().callId}`);
  ring?.stop();
  ring = null;
  if (ringTimer) clearTimeout(ringTimer);
  const st = useCall.getState();
  st.local?.getTracks().forEach((t) => t.stop());
  pc?.close();
  pc = null;
  pendingOffer = null;
  queuedIce = [];
  useCall.setState({ phase: "idle", peer: null, local: null, remote: null, startedAt: null, path: null, callId: "" });
}

export function installCallHandlers() {
  return onLive(async (ev: LiveEvent) => {
    const st = useCall.getState();
    const d = ev.data || {};
    if (ev.kind === "call.offer") {
      if (st.phase !== "idle") return void liveSend(ev.from.id, "call.end", { callId: d.callId, reason: "busy" }, ev.via).catch(() => undefined);
      pendingOffer = d.sdp;
      queuedIce = [];
      useCall.setState({ phase: "ringing", peer: ev.from, video: !!d.video, callId: d.callId, via: ev.via });
      ring = ringtone();
      notifyUser("call", ev.from.display_name, `Incoming ${d.video ? "video" : "voice"} call${ev.via === "lan" ? " · nearby" : ""}`, `call:${d.callId}`);
      ringTimer = setTimeout(() => useCall.getState().phase === "ringing" && endCall("missed"), 40_000);
      return;
    }
    if (d.callId !== st.callId) return;
    if (ev.kind === "call.answer" && pc) {
      if (ringTimer) clearTimeout(ringTimer);
      await pc.setRemoteDescription(d.sdp);
      for (const c of queuedIce) await pc.addIceCandidate(c).catch(() => undefined);
      queuedIce = [];
    } else if (ev.kind === "call.ice") {
      if (pc?.remoteDescription) await pc.addIceCandidate(d.cand).catch(() => undefined);
      else queuedIce.push(d.cand);
    } else if (ev.kind === "call.end") {
      cleanup();
      toast(d.reason === "busy" ? `${ev.from.display_name} is busy` : d.reason === "declined" ? "Call declined" : "Call ended");
    }
  });
}

function Tile({ stream, muted, className }: { stream: MediaStream | null; muted?: boolean; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return <video ref={ref} autoPlay playsInline muted={muted} className={className} />;
}

export function CallOverlay() {
  const s = useCall();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (s.phase !== "active") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [s.phase]);
  if (s.phase === "idle" || !s.peer) return null;
  const secs = s.startedAt ? Math.floor((now - s.startedAt) / 1000) : 0;
  const toggleMute = () => {
    s.local?.getAudioTracks().forEach((t) => (t.enabled = s.muted));
    useCall.setState({ muted: !s.muted });
  };
  const toggleCam = () => {
    s.local?.getVideoTracks().forEach((t) => (t.enabled = s.camOff));
    useCall.setState({ camOff: !s.camOff });
  };
  const showVideo = s.video && s.phase === "active" && s.remote?.getVideoTracks().length;
  return (
    <div className="fixed inset-0 z-[90] flex flex-col items-center justify-center bg-[radial-gradient(circle_at_30%_20%,#5a3a2a,#1f1712_70%)] text-white" role="dialog" aria-label="Call">
      {showVideo ? <Tile stream={s.remote} className="absolute inset-0 h-full w-full object-cover" /> : <Tile stream={s.remote} className="hidden" />}
      {s.video && s.local && <Tile stream={s.local} muted className="absolute right-4 top-4 h-40 w-28 rounded-2xl border-2 border-white/40 object-cover shadow-xl sm:h-48 sm:w-36" />}
      {!showVideo && (
        <div className="relative mb-6 h-36 w-36">
          <div className="orb absolute inset-0" />
          <div className="absolute inset-0 flex items-center justify-center text-5xl font-black">{s.peer.display_name.slice(0, 1).toUpperCase()}</div>
          {s.phase !== "active" && <div className="absolute -inset-6 animate-ping rounded-full border-2 border-white/30" />}
        </div>
      )}
      <div className="relative z-10 text-center drop-shadow">
        <div className="text-2xl font-bold">{s.peer.display_name}</div>
        <div className="mt-1 text-sm text-white/80">
          {s.phase === "calling" && "Calling…"}
          {s.phase === "ringing" && `Incoming ${s.video ? "video" : "voice"} call`}
          {s.phase === "active" && `${String(Math.floor(secs / 60)).padStart(2, "0")}:${String(secs % 60).padStart(2, "0")}${s.path ? ` · ${s.path}` : ""}`}
          {` · ${s.via === "lan" ? "nearby (no internet needed)" : "over the internet"}`}
        </div>
      </div>
      <div className="absolute bottom-10 z-10 flex gap-4">
        {s.phase === "ringing" ? (
          <>
            <button aria-label="Decline" onClick={() => endCall("declined")} className="flex h-16 w-16 items-center justify-center rounded-full bg-[#cf4b45] shadow-lg"><PhoneOff /></button>
            <button aria-label="Answer with voice" onClick={() => void acceptCall(false)} className="flex h-16 w-16 animate-bounce items-center justify-center rounded-full bg-[#4f8062] shadow-lg"><Phone /></button>
            {s.video && <button aria-label="Answer with video" onClick={() => void acceptCall(true)} className="flex h-16 w-16 items-center justify-center rounded-full bg-[#4f8062] shadow-lg"><Video /></button>}
          </>
        ) : (
          <>
            <button aria-label={s.muted ? "Unmute" : "Mute"} onClick={toggleMute} className="flex h-14 w-14 items-center justify-center rounded-full bg-white/15 backdrop-blur">{s.muted ? <MicOff /> : <Mic />}</button>
            {s.video && <button aria-label="Camera" onClick={toggleCam} className="flex h-14 w-14 items-center justify-center rounded-full bg-white/15 backdrop-blur">{s.camOff ? <VideoOff /> : <Video />}</button>}
            <button aria-label="Hang up" onClick={() => endCall()} className="flex h-14 w-14 items-center justify-center rounded-full bg-[#cf4b45] shadow-lg"><PhoneOff /></button>
          </>
        )}
      </div>
    </div>
  );
}
