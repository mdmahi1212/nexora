/**
 * Tiny positional-parameter builder. SQL text is assembled left to right, so every `q.p(v)` call
 * appends its value in the same order its `?` appears in the final string.
 */
export class Q {
  binds: unknown[] = [];
  p(v: unknown): string {
    this.binds.push(v);
    return "?";
  }
  list(vs: unknown[]): string {
    if (vs.length === 0) return "(NULL)";
    return "(" + vs.map((v) => this.p(v)).join(",") + ")";
  }
}

export function encodeCursor(obj: Record<string, unknown>): string {
  return btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeCursor<T>(s: string | undefined | null): T | null {
  if (!s) return null;
  try {
    const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
    return JSON.parse(atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad)) as T;
  } catch {
    return null;
  }
}

export function pageLimit(raw: string | undefined, def = 15, max = 50): number {
  const n = Number(raw ?? def);
  return Number.isFinite(n) ? Math.min(Math.max(Math.floor(n), 1), max) : def;
}

export const now = () => Date.now();
