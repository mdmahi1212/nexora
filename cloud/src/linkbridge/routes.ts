import { Hono } from "hono";
import type { AppEnv } from "../lib/types";
import { PAIR_RE } from "./crypto";

/** /api/linkbridge/* — device-key authenticated (inside the DOs), no user accounts involved. */
const lb = new Hono<AppEnv>();

function pairOf(c: any): string | null {
  const p = c.req.query("pair") || "";
  if (!PAIR_RE.test(p)) return null;
  const [a, b] = p.split(".");
  return a < b ? p : null; // canonical (sorted) form only
}

lb.get("/signal", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") return c.json({ error: "expected_websocket" }, 426);
  const pair = pairOf(c);
  if (!pair || !c.env.LB_SIGNAL) return c.json({ error: "bad_pair" }, 400);
  const stub = c.env.LB_SIGNAL.get(c.env.LB_SIGNAL.idFromName(pair));
  return stub.fetch(`https://lb/signal?pair=${pair}`, { headers: c.req.raw.headers });
});

lb.get("/relay", async (c) => {
  if (c.req.header("Upgrade") !== "websocket") return c.json({ error: "expected_websocket" }, 426);
  const pair = pairOf(c);
  if (!pair || !c.env.LB_RELAY) return c.json({ error: "bad_pair" }, 400);
  const stub = c.env.LB_RELAY.get(c.env.LB_RELAY.idFromName(pair));
  return stub.fetch(`https://lb/relay?pair=${pair}`, { headers: c.req.raw.headers });
});

lb.get("/relay/stats", async (c) => {
  const pair = pairOf(c);
  if (!pair || !c.env.LB_RELAY) return c.json({ error: "bad_pair" }, 400);
  const stub = c.env.LB_RELAY.get(c.env.LB_RELAY.idFromName(pair));
  return stub.fetch(`https://lb/relay/stats?pair=${pair}`);
});

lb.get("/health", (c) => c.json({ ok: true, signal: !!c.env.LB_SIGNAL, relay: !!c.env.LB_RELAY }));

export default lb;
