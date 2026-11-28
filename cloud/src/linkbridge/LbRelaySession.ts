import { checkAuth, randomNonce } from "./crypto";

const MAX_MSG = 64 * 1024;
const MAX_SESSION = 25 * 1024 * 1024;
const IDLE_MS = 10 * 60_000;
const DAILY_CAP = 200 * 1024 * 1024; // per device per day

/**
 * LinkBridge Worker relay for ONE pair: pipes opaque binary WebSocket messages between the two authenticated gateways.
 * The payload is end-to-end encrypted by the gateways (X25519 + ChaCha20-Poly1305) — the relay only ever sees ciphertext.
 * Limits: 64 KB/message, 25 MB/session, 10-minute idle, per-device daily byte cap (DO storage).
 */
export class LbRelaySession {
  private socks = new Map<string, WebSocket>();
  private trusts = new Set<string>();
  private sessionBytes = 0;

  constructor(private state: DurableObjectState) {}

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const room = url.searchParams.get("pair") || "";
    if (url.pathname.endsWith("/stats")) {
      const day = new Date().toISOString().slice(0, 10);
      const stats: Record<string, number> = {};
      for (const id of room.split(".")) stats[id] = (await this.state.storage.get<number>(`bytes:${day}:${id}`)) || 0;
      return Response.json({ day, bytes: stats, cap: DAILY_CAP, session_bytes: this.sessionBytes, session_cap: MAX_SESSION, connected: [...this.socks.keys()] });
    }
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    const nonce = randomNonce();
    let me: string | null = null;
    server.send(JSON.stringify({ t: "challenge", nonce }));
    const deadline = setTimeout(() => !me && server.close(4401, "auth timeout"), 10_000);
    server.addEventListener("message", async (ev) => {
      if (!me) {
        if (typeof ev.data !== "string") return server.close(4401, "auth first");
        let m: any;
        try {
          m = JSON.parse(ev.data);
        } catch {
          return server.close(4401, "bad auth");
        }
        const r = await checkAuth(m, room, nonce);
        if (typeof r === "string") return server.close(4401, r);
        clearTimeout(deadline);
        me = r.device;
        this.socks.get(me)?.close(4000, "replaced");
        this.socks.set(me, server);
        this.trusts.add(`${me}>${r.peer}`);
        await this.state.storage.setAlarm(Date.now() + IDLE_MS);
        this.announce();
        return;
      }
      const data: ArrayBuffer | null = ev.data instanceof ArrayBuffer ? ev.data : typeof ev.data === "string" ? (new TextEncoder().encode(ev.data).buffer as ArrayBuffer) : null;
      if (!data) return;
      if (data.byteLength > MAX_MSG) return server.close(1009, "message over 64 KB");
      const day = new Date().toISOString().slice(0, 10);
      const key = `bytes:${day}:${me}`;
      const used = ((await this.state.storage.get<number>(key)) || 0) + data.byteLength;
      if (used > DAILY_CAP) return server.close(4429, "daily relay cap reached");
      if (this.sessionBytes + data.byteLength > MAX_SESSION) return server.close(4413, "relay session cap (25 MB) reached — use the self-hosted relay for big files");
      const ids = [...this.socks.keys()];
      const peer = ids.find((x) => x !== me);
      if (!peer || !this.trusts.has(`${me}>${peer}`) || !this.trusts.has(`${peer}>${me}`)) return;
      this.sessionBytes += data.byteLength;
      await this.state.storage.put(key, used);
      await this.state.storage.setAlarm(Date.now() + IDLE_MS);
      this.socks.get(peer)!.send(data);
    });
    const gone = () => {
      if (me && this.socks.get(me) === server) {
        this.socks.delete(me);
        this.announce();
      }
    };
    server.addEventListener("close", gone);
    server.addEventListener("error", gone);
    return new Response(null, { status: 101, webSocket: client });
  }

  private announce() {
    const ids = [...this.socks.keys()];
    const ready = ids.length === 2 && this.trusts.has(`${ids[0]}>${ids[1]}`) && this.trusts.has(`${ids[1]}>${ids[0]}`);
    for (const s of this.socks.values()) {
      try {
        s.send(JSON.stringify({ t: "presence", ready }));
      } catch {
        /* closed */
      }
    }
  }

  async alarm() {
    for (const s of this.socks.values()) s.close(4000, "idle");
    this.socks.clear();
    this.trusts.clear();
    this.sessionBytes = 0;
    // keep only today's byte counters
    const day = new Date().toISOString().slice(0, 10);
    const all = await this.state.storage.list<number>({ prefix: "bytes:" });
    for (const k of all.keys()) if (!k.startsWith(`bytes:${day}:`)) await this.state.storage.delete(k);
  }
}
