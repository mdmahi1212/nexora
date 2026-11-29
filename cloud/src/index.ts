import { Hono } from "hono";
import { cors } from "hono/cors";
import type { AppEnv } from "./lib/types";
import { auth } from "./routes/auth";
import { users } from "./routes/users";
import { conversations } from "./routes/conversations";
import { messages } from "./routes/messages";
import { sync } from "./routes/sync";
import { attachments } from "./routes/attachments";
import { media, mediaPublic } from "./routes/social/media";
import { graph, people } from "./routes/social/people";
import { feed, posts, saved } from "./routes/social/posts";
import { interactions } from "./routes/social/interactions";
import { inbox, notifications } from "./routes/social/notifications";
import { discover, hashtags, reports, search } from "./routes/social/discovery";
import { communities, invites } from "./routes/social/communities";
import { collections, events, market, polls, stories, videos } from "./routes/social/rich";
import { runCron } from "./social/cron";
import { requireAuth } from "./auth/middleware";
import { verifyJwt } from "./auth/crypto";
import { isMember } from "./db/queries";

export { ConversationRoom } from "./do/ConversationRoom";
export { UserInbox } from "./do/UserInbox";
export { LbSignalRoom } from "./linkbridge/LbSignalRoom";
export { LbRelaySession } from "./linkbridge/LbRelaySession";
import linkbridge from "./linkbridge/routes";
import { nearby } from "./routes/social/nearby";
import { live as liveRoutes, e2e } from "./routes/social/live";
import { speed } from "./routes/speed";

const app = new Hono<AppEnv>();

// The gateway serves the app at http://<private LAN IP>:8765, so those origins are allowed too.
const LAN_GATEWAY_ORIGIN = /^http:\/\/(10\.\d+|192\.168|172\.(1[6-9]|2\d|3[01]))\.\d+\.\d+:8765$/;

app.use("/api/*", async (c, next) => {
  const allowed = (c.env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return cors({
    origin: (origin) => (allowed.includes(origin) || LAN_GATEWAY_ORIGIN.test(origin) ? origin : null),
    allowHeaders: ["Authorization", "Content-Type"],
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    maxAge: 600,
  })(c, next);
});

// Fail closed: never sign or verify tokens with a missing/weak secret.
app.use("/api/*", async (c, next) => {
  if (!c.env.JWT_SECRET || c.env.JWT_SECRET.length < 32) return c.json({ error: "server_misconfigured" }, 503);
  await next();
});

app.get("/api/health", async (c) => {
  const t = Date.now();
  let db = "ok";
  try {
    await c.env.DB.prepare("SELECT 1").first();
  } catch {
    db = "error";
  }
  return c.json({
    ok: db === "ok",
    service: "nexora-cloud",
    db,
    files_cloud_enabled: c.env.FILES_CLOUD_ENABLED === "true" && !!c.env.FILES,
    time: t,
    latency_ms: Date.now() - t,
  });
});

app.route("/api/auth", auth);
app.route("/api/linkbridge", linkbridge); // device-key auth inside the DOs (before requireAuth)

// Realtime WebSocket: ticket (60 s JWT) via query param, membership checked BEFORE upgrade.
// Per-user realtime inbox: 60 s ticket, verified BEFORE the upgrade reaches the UserInbox DO.
app.get("/api/ws/inbox", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") return c.json({ error: "expected_websocket" }, 426);
  const payload = await verifyJwt(c.req.query("ticket") ?? "", c.env.JWT_SECRET);
  if (!payload || payload.typ !== "ws" || payload.cid !== `inbox:${payload.sub}` || !c.env.INBOX) return c.json({ error: "unauthorized" }, 401);
  const stub = c.env.INBOX.get(c.env.INBOX.idFromName(payload.sub));
  return stub.fetch("https://inbox/connect", { headers: c.req.raw.headers });
});

app.get("/api/ws/:conversationId", async (c) => {
  const cid = c.req.param("conversationId");
  if (c.req.header("Upgrade") !== "websocket") return c.json({ error: "expected_websocket" }, 426);
  const ticket = c.req.query("ticket") ?? "";
  const payload = await verifyJwt(ticket, c.env.JWT_SECRET);
  if (!payload || payload.typ !== "ws" || payload.cid !== cid) return c.json({ error: "unauthorized" }, 401);
  if (!(await isMember(c.env.DB, cid, payload.sub))) return c.json({ error: "forbidden" }, 403);
  const stub = c.env.ROOMS.get(c.env.ROOMS.idFromName(cid));
  const url = new URL(c.req.url);
  const headers = new Headers(c.req.raw.headers);
  headers.set("x-user-id", payload.sub);
  headers.set("x-username", payload.username);
  headers.set("x-conversation-id", cid);
  return stub.fetch(`https://room/connect?since=${encodeURIComponent(url.searchParams.get("since") ?? "0")}`, { headers });
});

app.route("/api/media", mediaPublic); // GET only: signed URL or Bearer + visibility check

app.use("/api/*", requireAuth);
app.route("/api/users", users);
app.route("/api/users", people);
app.route("/api/conversations", conversations);
app.route("/api/messages", messages);
app.route("/api/sync", sync);
app.route("/api/attachments", attachments);
app.route("/api/media", media);
app.route("/api/posts", posts);
app.route("/api/feed", feed);
app.route("/api/saved", saved);
app.route("/api/notifications", notifications);
app.route("/api/inbox", inbox);
app.route("/api/search", search);
app.route("/api/discover", discover);
app.route("/api/hashtags", hashtags);
app.route("/api/reports", reports);
app.route("/api/communities", communities);
app.route("/api/invites", invites);
app.route("/api/stories", stories);
app.route("/api/videos", videos);
app.route("/api/events", events);
app.route("/api/marketplace", market);
app.route("/api/polls", polls);
app.route("/api/collections", collections);
app.route("/api/nearby", nearby);
app.route("/api/live", liveRoutes);
app.route("/api/e2e", e2e);
app.route("/api/speed", speed);
app.route("/api", graph);
app.route("/api", interactions);

app.notFound((c) => c.json({ error: "not_found" }, 404));
app.onError((err, c) => {
  console.error("unhandled", err);
  return c.json({ error: "internal_error" }, 500);
});

export default {
  fetch: app.fetch,
  async scheduled(_ev: ScheduledController, env: AppEnv["Bindings"], ctx: ExecutionContext) {
    ctx.waitUntil(runCron(env).then((r) => console.log("cron", JSON.stringify(r))));
  },
};
