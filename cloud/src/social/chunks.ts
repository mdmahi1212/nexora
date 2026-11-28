/** Chunked blob store in D1 (free alternative to R2): 1 MB rows, streamed out with HTTP Range support. */
import type { Env } from "../lib/types";

export const CHUNK = 1024 * 1024;
export const D1_FILE_MAX = 25 * 1024 * 1024;

export async function putChunks(env: Env, blobId: string, body: ReadableStream<Uint8Array> | ArrayBuffer, max = D1_FILE_MAX): Promise<number> {
  let buf = new Uint8Array(0);
  let idx = 0;
  let total = 0;
  const flush = async (part: Uint8Array) => {
    await env.DB.prepare("INSERT OR REPLACE INTO blob_chunks (blob_id, idx, data) VALUES (?,?,?)").bind(blobId, idx++, part).run();
  };
  const feed = async (u: Uint8Array) => {
    total += u.length;
    if (total > max) throw new Error("too_large");
    const merged = new Uint8Array(buf.length + u.length);
    merged.set(buf);
    merged.set(u, buf.length);
    buf = merged;
    while (buf.length >= CHUNK) {
      await flush(buf.slice(0, CHUNK));
      buf = buf.slice(CHUNK);
    }
  };
  try {
    if (body instanceof ArrayBuffer) await feed(new Uint8Array(body));
    else {
      const r = body.getReader();
      for (;;) {
        const { value, done } = await r.read();
        if (done) break;
        if (value) await feed(value);
      }
    }
    if (buf.length || idx === 0) await flush(buf);
  } catch (e) {
    await deleteChunks(env, blobId);
    throw e;
  }
  return total;
}

export async function deleteChunks(env: Env, blobId: string) {
  await env.DB.prepare("DELETE FROM blob_chunks WHERE blob_id = ?").bind(blobId).run();
}

/** Response streaming the blob (whole or a byte range) chunk by chunk. */
export function chunkResponse(env: Env, blobId: string, size: number, rangeHeader: string | null, headers: Record<string, string>): Response {
  let start = 0, end = size - 1, status = 200;
  const m = rangeHeader?.match(/^bytes=(\d*)-(\d*)$/);
  if (m && size > 0) {
    if (m[1] === "" && m[2] !== "") start = Math.max(0, size - Number(m[2]));
    else {
      start = Number(m[1] || 0);
      if (m[2] !== "") end = Math.min(size - 1, Number(m[2]));
    }
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    status = 206;
    headers = { ...headers, "Content-Range": `bytes ${start}-${end}/${size}` };
  }
  let pos = start;
  const stream = new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      if (pos > end) return ctrl.close();
      const idx = Math.floor(pos / CHUNK);
      const row = await env.DB.prepare("SELECT data FROM blob_chunks WHERE blob_id = ? AND idx = ?").bind(blobId, idx).first<{ data: ArrayBuffer | number[] }>();
      if (!row) return ctrl.close();
      const data = row.data instanceof ArrayBuffer ? new Uint8Array(row.data) : new Uint8Array(row.data);
      const from = pos - idx * CHUNK;
      const to = Math.min(data.length, end - idx * CHUNK + 1);
      ctrl.enqueue(data.slice(from, to));
      pos = idx * CHUNK + to;
    },
  });
  return new Response(stream, { status, headers: { ...headers, "Accept-Ranges": "bytes", "Content-Length": String(end - start + 1) } });
}
