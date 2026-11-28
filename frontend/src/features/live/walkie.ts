/**
 * Walkie-talkie over UDP: 8 kHz mono, G.711 µ-law, 64 ms frames with a sequence number. The gateway sends each frame
 * to nearby devices as a UDP datagram (no retransmission — late audio is useless), the receiver plays it through a
 * small jitter buffer. Loss shows up as counted gaps in the sequence numbers.
 */
import { onVoice, sendVoice } from "@/lib/live";

const RATE = 8000;
function encodeMuLaw(f: Float32Array): Uint8Array {
  const out = new Uint8Array(f.length);
  for (let i = 0; i < f.length; i++) {
    let s = Math.max(-1, Math.min(1, f[i])) * 32767;
    const sign = s < 0 ? 0x80 : 0;
    if (s < 0) s = -s;
    s = Math.min(s + 132, 32635);
    let exp = 7;
    for (let m = 0x4000; (s & m) === 0 && exp > 0; m >>= 1) exp--;
    const mant = (s >> (exp + 3)) & 0x0f;
    out[i] = ~(sign | (exp << 4) | mant) & 0xff;
  }
  return out;
}
function decodeMuLaw(u: Uint8Array): Float32Array<ArrayBuffer> {
  const out = new Float32Array(u.length);
  for (let i = 0; i < u.length; i++) {
    const v = ~u[i] & 0xff;
    const sign = v & 0x80, exp = (v >> 4) & 7, mant = v & 0x0f;
    let s = ((mant << 3) + 132) << exp;
    s -= 132;
    out[i] = (sign ? -s : s) / 32768;
  }
  return out;
}

let ctx: AudioContext | null = null;
let stream: MediaStream | null = null;
let proc: ScriptProcessorNode | null = null;
let seq = 0;
const playheads = new Map<string, number>();
export const talking = new Map<string, number>(); // sender → last frame time

function audio() {
  if (!ctx) ctx = new AudioContext({ sampleRate: RATE });
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

export async function startTalking(to: string = "*") {
  const c = audio();
  stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, sampleRate: RATE, channelCount: 1 } });
  const src = c.createMediaStreamSource(stream);
  proc = c.createScriptProcessor(512, 1, 1);
  proc.onaudioprocess = (e) => void sendVoice(seq++, encodeMuLaw(e.inputBuffer.getChannelData(0)), to);
  src.connect(proc);
  proc.connect(c.destination);
}

export function stopTalking() {
  proc?.disconnect();
  proc = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

export function installWalkieReceiver() {
  return onVoice((sender, _seq, ulaw) => {
    const c = audio();
    const pcm = decodeMuLaw(ulaw);
    const buf = c.createBuffer(1, pcm.length, RATE);
    buf.copyToChannel(pcm, 0);
    const node = c.createBufferSource();
    node.buffer = buf;
    node.connect(c.destination);
    const at = Math.max(c.currentTime + 0.08, playheads.get(sender) ?? 0); // ~80 ms jitter buffer
    node.start(at);
    playheads.set(sender, at + buf.duration);
    talking.set(sender, Date.now());
  });
}
