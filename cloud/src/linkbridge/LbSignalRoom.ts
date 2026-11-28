import { checkAuth, hmacHex, randomNonce } from "./crypto";

/**
 * LinkBridge signaling for ONE pair of devices (DO keyed by "<idA>.<idB>", sorted).
 * Both gateways prove their device key (challenge signature) and present a signed "I trust <peer>" statement.
 * Messages are forwarded only once BOTH sides are connected and each trusts the other.
 * Ephemeral: in memory only (candidates, presence); an alarm clears everything 10 minutes after the last activity.
 * It never sees message content or files — only connection candidates.
 */
export class LbSignalRoom {
  private socks = new Map<string, WebSocket>(); // device -> socket (authenticated)
  private trusts = new Set<string>(); // "me>peer"

  constructor(private state: DurableObjectState, private env: { LB_RELAY_SECRET?: string; LB_RELAY_URL?: string }) {}

  async fetch(req: Request): Promise<Response> {
    const room = new URL(req.url).searchParams.get("pair") || "";
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    const nonce = randomNonce();
    let me: string | null = null;
    server.send(JSON.stringify({ t: "challenge", nonce }));
    const deadline = setTimeout(() => !me && server.close(4401, "auth timeout"), 10_000);
    server.addEventListener("message", async (ev) => {
      if (typeof ev.data !== "string" || ev.data.length > 16_384) return server.close(1009, "too large");
      let m: any;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!me) {
        const r = await checkAuth(m, room, nonce);
        if (typeof r === "string") return server.close(4401, r);
        clearTimeout(deadline);
        me = r.device;
        this.socks.get(me)?.close(4000, "replaced");
        this.socks.set(me, server);
        this.trusts.add(`${me}>${r.peer}`);
        await this.touch();
        this.announce();
        return;
      }
      const peer = this.peerOf(me);
      if (m.t === "signal") {
        const ps = peer && this.mutual() ? this.socks.get(peer) : undefined;
        if (!ps) return server.send(JSON.stringify({ t: "error", error: "peer_offline" }));
        ps.send(JSON.stringify({ t: "signal", from: me, data: m.data }));
        await this.touch();
      } else if (m.t === "relay_ticket") {
        // ticket for the self-hosted relay: HMAC over pair + device + expiry (the relay shares LB_RELAY_SECRET)
        if (!this.env.LB_RELAY_SECRET || !this.mutual()) return server.send(JSON.stringify({ t: "relay_ticket", error: "relay_unavailable" }));
        const exp = Date.now() + 10 * 60_000;
        const body = `${room}|${me}|${exp}`;
        server.send(JSON.stringify({ t: "relay_ticket", ticket: `${body}|${await hmacHex(this.env.LB_RELAY_SECRET, body)}`, url: this.env.LB_RELAY_URL || null }));
      } else if (m.t === "ping") {
        server.send(JSON.stringify({ t: "pong" }));
      }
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

  private peerOf(me: string): string | null {
    for (const t of this.trusts) if (t.startsWith(me + ">")) return t.slice(me.length + 1);
    return null;
  }

  private mutual(): boolean {
    const ids = [...this.socks.keys()];
    if (ids.length !== 2) return false;
    return this.trusts.has(`${ids[0]}>${ids[1]}`) && this.trusts.has(`${ids[1]}>${ids[0]}`);
  }

  private announce() {
    const ready = this.mutual();
    for (const [id, s] of this.socks) {
      try {
        s.send(JSON.stringify({ t: "presence", ready, peer_online: this.socks.size === 2, you: id }));
      } catch {
        /* closed */
      }
    }
  }

  private async touch() {
    await this.state.storage.setAlarm(Date.now() + 10 * 60_000);
  }

  async alarm() {
    // 10 minutes without activity: forget everything (no long-lived signaling state)
    for (const s of this.socks.values()) s.close(4000, "idle");
    this.socks.clear();
    this.trusts.clear();
    await this.state.storage.deleteAll();
  }
}
