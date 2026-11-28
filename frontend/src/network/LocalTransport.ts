import { gatewayWsBase } from "@/lib/gatewayApi";
import type { Message, OutgoingMessage } from "@/types";
import { Backoff } from "./backoff";

export type LocalState = "DISCONNECTED" | "CONNECTING" | "READY";

export interface LocalHandlers {
  onState: (s: LocalState, info?: { tcpLocal?: string; broker?: string }) => void;
  onMessage: (m: Message) => void;
  onAck: (id: string, status: Message["delivery_status"], message?: Message, by?: string) => void;
  onPresence: (userId: string, online: boolean) => void;
  onError: (error: string, id?: string) => void;
}

interface Pending {
  resolve: (m: Message) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Browser side of local mode: one WebSocket to the gateway's adapter, which owns a REAL TCP
 * connection to the broker for this session. A socket write is not delivery — only the
 * broker's CHAT_ACK (relayed as {type:"ack"}) resolves a send.
 */
export class LocalTransport {
  private ws: WebSocket | null = null;
  private pending = new Map<string, Pending>();
  private backoff = new Backoff();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = true;
  state: LocalState = "DISCONNECTED";
  lastRttMs: number | null = null;
  private waiters: { match: (ev: any) => boolean; resolve: (ev: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }[] = [];

  constructor(
    private token: string,
    private h: LocalHandlers,
  ) {}

  start() {
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.ws?.close();
    this.ws = null;
    this.failAll("transport stopped");
    this.setState("DISCONNECTED");
  }

  private setState(s: LocalState, info?: { tcpLocal?: string; broker?: string }) {
    this.state = s;
    this.h.onState(s, info);
  }

  private open() {
    this.setState("CONNECTING");
    const ws = new WebSocket(`${gatewayWsBase()}/ws/local?token=${encodeURIComponent(this.token)}`);
    this.ws = ws;
    ws.onmessage = (e) => this.handle(JSON.parse(e.data));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.failAll("connection lost");
      this.setState("DISCONNECTED");
      if (!this.stopped) this.retryTimer = setTimeout(() => this.open(), this.backoff.next());
    };
  }

  private handle(ev: any) {
    if (ev.type === "file_ack" || ev.type === "file_complete" || (ev.type === "error" && ev.transfer_id)) {
      for (const w of [...this.waiters]) {
        if (!w.match(ev)) continue;
        clearTimeout(w.timer);
        this.waiters.splice(this.waiters.indexOf(w), 1);
        if (ev.type === "error") w.reject(Object.assign(new Error(ev.error), { detail: ev.detail }));
        else w.resolve(ev);
        return;
      }
      return;
    }
    switch (ev.type) {
      case "ready":
        this.backoff.reset();
        this.setState("READY", { tcpLocal: ev.tcp?.local, broker: ev.tcp?.broker });
        this.pingTimer = setInterval(() => this.ping(), 20_000);
        this.ping();
        break;
      case "message":
        this.h.onMessage(ev.message);
        break;
      case "ack": {
        const p = this.pending.get(ev.id);
        if (p && ev.status === "PERSISTED") {
          clearTimeout(p.timer);
          this.pending.delete(ev.id);
          p.resolve(ev.message);
        }
        this.h.onAck(ev.id, ev.status, ev.message, ev.by);
        break;
      }
      case "error": {
        const p = ev.id ? this.pending.get(ev.id) : undefined;
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(ev.id);
          p.reject(new Error(ev.error));
        }
        this.h.onError(ev.error, ev.id);
        break;
      }
      case "presence":
        this.h.onPresence(ev.user_id, ev.online);
        break;
      case "pong":
        this.lastRttMs = ev.tcp_rtt_ms;
        break;
    }
  }

  private ping() {
    this.raw({ type: "ping", t: Date.now() });
  }

  private raw(obj: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(obj));
    return true;
  }

  /** Send a file control message (+ optional binary chunk) and wait for the matching file_ack/file_complete. */
  async fileRequest(json: Record<string, unknown>, binary: ArrayBuffer | null, match: (ev: any) => boolean, timeoutMs = 30_000): Promise<any> {
    if (this.state !== "READY" || !this.ws) throw new Error("local transport not ready");
    while (this.ws && this.ws.bufferedAmount > 4 * 1024 * 1024) await new Promise((r) => setTimeout(r, 20)); // backpressure
    const p = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new Error("file transfer timed out"));
      }, timeoutMs);
      this.waiters.push({ match, resolve, reject, timer });
    });
    this.raw(json);
    if (binary) this.ws!.send(binary);
    return p;
  }

  private failAll(reason: string) {
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(new Error(reason));
    }
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  /** Resolves only when the broker has persisted the message to SQLite. */
  send(m: OutgoingMessage, timeoutMs = 8000): Promise<Message> {
    return new Promise((resolve, reject) => {
      if (this.state !== "READY" || !this.raw({ type: "send", message: m })) {
        reject(new Error("local transport not ready"));
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(m.id);
        reject(new Error("no ack from gateway"));
      }, timeoutMs);
      this.pending.set(m.id, { resolve, reject, timer });
    });
  }

  ack(messageId: string, status: "DELIVERED" | "READ") {
    this.raw({ type: status === "READ" ? "read" : "delivered", message_id: messageId });
  }
}
