import { DurableObject } from "cloudflare:workers";
import type { Env } from "../lib/types";

/**
 * One instance per user (idFromName(userId)). Carries that user's realtime social events only:
 * notification.new, feed.new_posts (count), message.new (badge), story.reply.
 * Events carry IDs/counts — never content; clients refetch through the authorized API.
 * Auth is checked by the Worker BEFORE the upgrade is forwarded here.
 * SQLite-backed class (free plan) using the WebSocket Hibernation API.
 */
export class UserInbox extends DurableObject<Env> {
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === "/push" && req.method === "POST") {
      const data = await req.text();
      let sent = 0;
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.send(data);
          sent++;
        } catch {
          /* closing */
        }
      }
      return Response.json({ sent });
    }
    if (url.pathname === "/connect") {
      if (req.headers.get("Upgrade") !== "websocket") return new Response("expected websocket", { status: 426 });
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ type: "hello", at: Date.now() }));
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response("not found", { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (typeof raw === "string" && raw.includes('"ping"')) ws.send(JSON.stringify({ type: "pong", at: Date.now() }));
  }

  async webSocketClose(ws: WebSocket) {
    try {
      ws.close();
    } catch {
      /* already closed */
    }
  }
}
