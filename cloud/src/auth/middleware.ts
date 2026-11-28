import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../lib/types";
import { verifyJwt } from "./crypto";

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return c.json({ error: "unauthorized" }, 401);
  const payload = await verifyJwt(token, c.env.JWT_SECRET);
  if (!payload || payload.typ !== "access") return c.json({ error: "unauthorized" }, 401);
  c.set("user", { id: payload.sub, username: payload.username });
  await next();
};
