import { CLOUD_WS } from "@/lib/config";
import { cloudApi } from "@/lib/cloudApi";
import type { Message, OutgoingMessage } from "@/types";
import { Backoff } from "./backoff";

export interface CloudHandlers {
  onRoomState: (cid: string, open: boolean) => void;
  onMessage: (cid: string, m: Message) => void;
  onAck: (id: string, message: Message) => void;
  onReceipt: (cid: string, messageId: string, userId: string, status: "DELIVERED" | "READ") => void;
  onTyping: (cid: string, userId: string, typing: boolean) => void;
  onPresence: (cid: string, userId: string, online: boolean) => void;
  onReaction?: (cid: string, messageId: string, userId: string, emoji: string, removed: boolean) => void;
}

interface Pending {
  resolve: (m: Message) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** One realtime socket to the conversation's Durable Object; reconnects and replays missed events by seq. */
class Room {
  ws: WebSocket | null = null;
  seq = 0;
  open = false;
  private backoff = new Backoff();
  private retry: ReturnType<typeof setTimeout> | null = null;
  private ping: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  pending = new Map<string, Pending>();
  pongWaiters: ((t: number) => void)[] = [];

  constructor(
    public cid: string,
    private h: CloudHandlers,
  ) {
    void this.connect();
  }

  private async connect() {
    if (this.stopped) return;
    let ticket: string;
    try {
      ticket = (await cloudApi.wsTicket(this.cid)).ticket;
    } catch {
      this.schedule();
      return;
    }
    if (this.stopped) return;
    const ws = new WebSocket(`${CLOUD_WS}/api/ws/${this.cid}?ticket=${encodeURIComponent(ticket)}&since=${this.seq}`);
    this.ws = ws;
    ws.onmessage = (e) => this.handle(JSON.parse(e.data));
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.setOpen(false);
      if (this.ping) clearInterval(this.ping);
      for (const [id, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error("connection lost"));
        this.pending.delete(id);
      }
      this.schedule();
    };
  }

  private schedule() {
    if (!this.stopped) this.retry = setTimeout(() => void this.connect(), this.backoff.next());
  }

  private setOpen(v: boolean) {
    this.open = v;
    this.h.onRoomState(this.cid, v);
  }

  private handle(ev: any) {
    if (typeof ev.seq === "number" && ev.seq > this.seq) this.seq = ev.seq;
    switch (ev.type) {
      case "hello":
        this.backoff.reset();
        this.seq = Math.max(this.seq, ev.seq ?? 0);
        for (const m of ev.missed ?? []) this.handle(m);
        for (const u of ev.online ?? []) this.h.onPresence(this.cid, u, true);
        this.setOpen(true);
        this.ping = setInterval(() => this.send({ type: "ping", t: Date.now() }), 25_000);
        break;
      case "message":
        this.h.onMessage(this.cid, ev.message);
        break;
      case "ack": {
        const p = this.pending.get(ev.id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(ev.id);
          p.resolve(ev.message);
        }
        this.h.onAck(ev.id, ev.message);
        break;
      }
      case "nack": {
        const p = this.pending.get(ev.id);
        if (p) {
          clearTimeout(p.timer);
          this.pending.delete(ev.id);
          p.reject(new Error(ev.error));
        }
        break;
      }
      case "receipt":
        this.h.onReceipt(this.cid, ev.message_id, ev.user_id, ev.status);
        break;
      case "typing":
        this.h.onTyping(this.cid, ev.user_id, ev.typing);
        break;
      case "presence":
        this.h.onPresence(this.cid, ev.user_id, ev.online);
        break;
      case "reaction":
        this.h.onReaction?.(this.cid, ev.message_id, ev.user_id, ev.emoji, ev.removed);
        break;
      case "pong":
        for (const w of this.pongWaiters.splice(0)) w(Date.now());
        break;
    }
  }

  send(obj: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(obj));
    return true;
  }

  stop() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    if (this.ping) clearInterval(this.ping);
    this.ws?.close();
    this.ws = null;
  }
}

export class CloudTransport {
  private rooms = new Map<string, Room>();
  constructor(private h: CloudHandlers) {}

  ensure(cid: string) {
    if (!this.rooms.has(cid)) this.rooms.set(cid, new Room(cid, this.h));
  }

  isOpen(cid: string) {
    return this.rooms.get(cid)?.open ?? false;
  }

  /** Over the room socket when open (ack = persisted in D1), else REST. */
  send(cid: string, m: OutgoingMessage, timeoutMs = 8000): Promise<Message> {
    const room = this.rooms.get(cid);
    if (room?.open) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          room.pending.delete(m.id);
          reject(new Error("no ack from cloud"));
        }, timeoutMs);
        room.pending.set(m.id, { resolve, reject, timer });
        if (!room.send({ type: "send", message: m })) {
          clearTimeout(timer);
          room.pending.delete(m.id);
          reject(new Error("socket closed"));
        }
      });
    }
    return cloudApi.sendMessage(cid, m).then((r) => r.message);
  }

  typing(cid: string, typing: boolean) {
    this.rooms.get(cid)?.send({ type: "typing", typing });
  }

  receipt(cid: string, messageId: string, status: "DELIVERED" | "READ") {
    this.rooms.get(cid)?.send({ type: "read", message_id: messageId, status });
  }

  openRooms(): string[] {
    return [...this.rooms.values()].filter((r) => r.open).map((r) => r.cid);
  }

  /** Real round trip over a Durable Object WebSocket. Opens the room if needed (waits up to 6 s). */
  async ping(cid: string): Promise<number> {
    this.ensure(cid);
    const room = this.rooms.get(cid)!;
    for (let i = 0; i < 60 && !room.open; i++) await new Promise((r) => setTimeout(r, 100));
    if (!room.open) throw new Error("realtime socket did not open");
    const t0 = performance.now();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no pong within 5 s")), 5000);
      room.pongWaiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
      room.send({ type: "ping", t: Date.now() });
    });
    return performance.now() - t0;
  }

  stopAll() {
    for (const r of this.rooms.values()) r.stop();
    this.rooms.clear();
  }
}
