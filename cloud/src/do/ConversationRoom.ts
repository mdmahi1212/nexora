import { DurableObject } from "cloudflare:workers";
import { z } from "zod";
import type { Env } from "../lib/types";
import { insertMessage, toApiMessage } from "../db/queries";
import { sendSchema } from "../routes/conversations";

interface SocketMeta {
  userId: string;
  username: string;
}

const clientEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("send"), message: sendSchema }),
  z.object({ type: z.literal("typing"), typing: z.boolean() }),
  z.object({ type: z.literal("read"), message_id: z.string().uuid(), status: z.enum(["DELIVERED", "READ"]) }),
  z.object({ type: z.literal("ping"), t: z.number().optional() }),
]);

const MAX_EVENTS = 1000;

/**
 * One instance per conversation. Fans out events to connected sockets, keeps an
 * ordered event log (seq) so reconnecting clients can fetch missed events with ?since=.
 * Uses the WebSocket Hibernation API and SQLite-backed storage (free-plan compatible).
 */
export class ConversationRoom extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      "CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, data TEXT NOT NULL, at INTEGER NOT NULL)",
    );
    this.sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)");
  }

  private get conversationId(): string {
    const r = this.sql.exec("SELECT v FROM meta WHERE k = 'cid'").toArray()[0];
    return (r?.v as string) ?? "";
  }

  private rememberConversation(cid: string | null) {
    if (cid) this.sql.exec("INSERT INTO meta (k, v) VALUES ('cid', ?) ON CONFLICT(k) DO NOTHING", cid);
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    this.rememberConversation(req.headers.get("x-conversation-id"));

    if (url.pathname === "/publish" && req.method === "POST") {
      const event = (await req.json()) as Record<string, unknown>;
      this.record(event, null);
      return new Response("ok");
    }

    if (url.pathname === "/connect") {
      if (req.headers.get("Upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
      const userId = req.headers.get("x-user-id");
      const username = req.headers.get("x-username");
      if (!userId || !username) return new Response("forbidden", { status: 403 });
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server, [userId]);
      server.serializeAttachment({ userId, username } satisfies SocketMeta);

      const since = Number(url.searchParams.get("since") ?? "0");
      const latest = this.latestSeq();
      const missed =
        since > 0
          ? this.sql
              .exec("SELECT seq, data FROM events WHERE seq > ? ORDER BY seq LIMIT 500", since)
              .toArray()
              .map((r) => ({ ...JSON.parse(r.data as string), seq: r.seq }))
          : [];
      server.send(JSON.stringify({ type: "hello", seq: latest, online: this.onlineUsers(), missed }));
      this.broadcast({ type: "presence", user_id: userId, online: true }, server);
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response("not found", { status: 404 });
  }

  private latestSeq(): number {
    const r = this.sql.exec("SELECT COALESCE(MAX(seq), 0) AS s FROM events").toArray()[0];
    return Number(r?.s ?? 0);
  }

  private onlineUsers(): string[] {
    const set = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const m = ws.deserializeAttachment() as SocketMeta | null;
      if (m) set.add(m.userId);
    }
    return [...set];
  }

  /** Persist event in the room log and fan out to everyone (except `skip`). */
  private record(event: Record<string, unknown>, skip: WebSocket | null) {
    const cursor = this.sql.exec(
      "INSERT INTO events (data, at) VALUES (?, ?) RETURNING seq",
      JSON.stringify(event),
      Date.now(),
    );
    const seq = Number(cursor.one().seq);
    this.sql.exec("DELETE FROM events WHERE seq <= ?", seq - MAX_EVENTS);
    this.broadcast({ ...event, seq }, skip);
    return seq;
  }

  private broadcast(event: Record<string, unknown>, skip: WebSocket | null) {
    const data = JSON.stringify(event);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === skip) continue;
      try {
        ws.send(data);
      } catch {
        /* socket already closing */
      }
    }
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const meta = ws.deserializeAttachment() as SocketMeta;
    let parsed: z.infer<typeof clientEvent>;
    try {
      const r = clientEvent.safeParse(JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw)));
      if (!r.success) {
        ws.send(JSON.stringify({ type: "error", error: "invalid_event" }));
        return;
      }
      parsed = r.data;
    } catch {
      ws.send(JSON.stringify({ type: "error", error: "invalid_json" }));
      return;
    }
    const cid = this.conversationId;

    switch (parsed.type) {
      case "ping":
        ws.send(JSON.stringify({ type: "pong", t: parsed.t ?? Date.now() }));
        return;
      case "typing":
        this.broadcast({ type: "typing", user_id: meta.userId, typing: parsed.typing }, ws);
        return;
      case "send": {
        const m = parsed.message;
        try {
          const { row, inserted } = await insertMessage(this.env.DB, {
            id: m.id,
            conversation_id: cid,
            sender_id: meta.userId, // bound to the authenticated socket
            content: m.content,
            content_type: m.content_type,
            client_timestamp: m.client_timestamp,
            transport: "CLOUD",
            reply_to_id: m.reply_to_id ?? null,
            metadata: m.metadata ?? null,
          });
          if (row.sender_id !== meta.userId || row.conversation_id !== cid) {
            ws.send(JSON.stringify({ type: "nack", id: m.id, error: "id_conflict" }));
            return;
          }
          const message = toApiMessage(row);
          ws.send(JSON.stringify({ type: "ack", id: m.id, status: "PERSISTED", duplicate: !inserted, message }));
          if (inserted) this.record({ type: "message", message }, null);
        } catch (e) {
          ws.send(JSON.stringify({ type: "nack", id: m.id, error: "persist_failed" }));
        }
        return;
      }
      case "read": {
        const msg = await this.env.DB.prepare("SELECT sender_id FROM messages WHERE id = ? AND conversation_id = ?")
          .bind(parsed.message_id, cid)
          .first<{ sender_id: string }>();
        if (!msg || msg.sender_id === meta.userId) return;
        await this.env.DB.prepare(
          `INSERT INTO message_receipts (message_id, user_id, status, at) VALUES (?,?,?,?)
           ON CONFLICT(message_id, user_id) DO UPDATE SET status = CASE WHEN message_receipts.status = 'READ' THEN 'READ' ELSE excluded.status END, at = excluded.at`,
        )
          .bind(parsed.message_id, meta.userId, parsed.status, Date.now())
          .run();
        this.record({ type: "receipt", message_id: parsed.message_id, user_id: meta.userId, status: parsed.status }, null);
        return;
      }
    }
  }

  async webSocketClose(ws: WebSocket) {
    const meta = ws.deserializeAttachment() as SocketMeta | null;
    try {
      ws.close();
    } catch {
      /* ignore */
    }
    if (meta && !this.onlineUsers().includes(meta.userId))
      this.broadcast({ type: "presence", user_id: meta.userId, online: false }, ws);
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws);
  }
}
