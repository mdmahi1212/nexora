export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
  ) {
    super(message ?? code);
  }
}

/** fetch + JSON + timeout. Network failure → HttpError(0, "network_error"). */
export async function requestJson<T>(
  url: string,
  init: RequestInit & { token?: string | null; timeoutMs?: number } = {},
): Promise<T> {
  const { token, timeoutMs = 10_000, headers, ...rest } = init;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(url, {
      ...rest,
      signal: ctrl.signal,
      headers: {
        ...(rest.body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
    });
  } catch (e) {
    throw new HttpError(0, ctrl.signal.aborted ? "timeout" : "network_error");
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok) {
    const code = (data && (data.error || data.detail)) || `http_${res.status}`;
    throw new HttpError(res.status, typeof code === "string" ? code : `http_${res.status}`);
  }
  return data as T;
}

function safeJson(t: string) {
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}

export function errorText(e: unknown): string {
  if (e instanceof HttpError) {
    const map: Record<string, string> = {
      network_error: "Can't reach the server.",
      timeout: "The server took too long to respond.",
      invalid_credentials: "Wrong username or password.",
      username_taken: "That username is taken.",
      rate_limited: "Too many attempts. Try again in a few minutes.",
      validation_failed: "Please check the form fields.",
      forbidden: "You don't have access to this.",
    };
    return map[e.code] ?? e.code.replace(/_/g, " ");
  }
  return e instanceof Error ? e.message : String(e);
}
