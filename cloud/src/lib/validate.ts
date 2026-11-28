import type { Context } from "hono";
import type { ZodTypeAny, output } from "zod";

/** Parse JSON body with Zod. Returns the parsed (defaults applied) data or a 400 Response. */
export async function parseBody<S extends ZodTypeAny>(c: Context, schema: S): Promise<output<S> | Response> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: "invalid_json" }, 400);
  }
  const r = schema.safeParse(raw);
  if (!r.success) return c.json({ error: "validation_failed", issues: r.error.flatten() }, 400);
  return r.data;
}

export const isResponse = (x: unknown): x is Response => x instanceof Response;
