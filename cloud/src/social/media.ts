/**
 * Media storage + delivery.
 *  - Storage: R2 when bound and FILES_CLOUD_ENABLED="true"; otherwise the D1 fallback (`media_blobs`),
 *    capped at 1.5 MB per image and 200 KB per thumbnail (D1's value limit is 2 MB). Video needs R2.
 *  - Delivery: GET /api/media/:id. <img> tags can't send an Authorization header, so URLs carry a
 *    short-lived HMAC signature minted only AFTER the API checked the viewer may see the content.
 *    Raw storage keys/URLs are never exposed.
 *  - processor: pass-through hook (no transcoding on the free plan).
 */
import type { Env } from "../lib/types";
import { b64url } from "../auth/crypto";

export const LIMITS = { imageFull: 1_500_000, imageThumb: 200_000, imageMaxPx: 4096, videoBytes: 50 * 1024 * 1024 } as const;
export const IMAGE_MIMES = ["image/webp", "image/jpeg", "image/png"] as const;
export const VIDEO_MIMES = ["video/mp4", "video/webm"] as const;

export const r2Enabled = (env: Env) => env.FILES_CLOUD_ENABLED === "true" && !!env.FILES;

/** Check the real bytes, not just the declared MIME. */
export function sniffImage(buf: ArrayBuffer): (typeof IMAGE_MIMES)[number] | null {
  const b = new Uint8Array(buf.slice(0, 12));
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "image/webp";
  return null;
}

/** Pass-through processor interface; a real image/video processor can be plugged in later. */
export const processor = {
  async process(data: ArrayBuffer, _mime: string): Promise<ArrayBuffer> {
    return data;
  },
};

export async function putBlob(env: Env, mediaId: string, variant: "full" | "thumb", data: ArrayBuffer, mime: string) {
  if (r2Enabled(env)) {
    await env.FILES!.put(`media/${mediaId}/${variant}`, data, { httpMetadata: { contentType: mime } });
    return "r2" as const;
  }
  await env.DB.prepare("INSERT OR REPLACE INTO media_blobs (media_id, variant, data) VALUES (?,?,?)").bind(mediaId, variant, data).run();
  return "d1" as const;
}

export async function getBlob(env: Env, storage: string, mediaId: string, variant: "full" | "thumb"): Promise<ArrayBuffer | ReadableStream | null> {
  if (storage === "r2") {
    if (!env.FILES) return null;
    const o = await env.FILES.get(`media/${mediaId}/${variant}`);
    return o?.body ?? null;
  }
  const r = await env.DB.prepare("SELECT data FROM media_blobs WHERE media_id = ? AND variant = ?").bind(mediaId, variant).first<{ data: ArrayBuffer | number[] }>();
  if (!r) return null;
  return r.data instanceof ArrayBuffer ? r.data : new Uint8Array(r.data as number[]).buffer;
}

export async function deleteBlobs(env: Env, storage: string, mediaId: string) {
  if (storage === "r2" && env.FILES) await env.FILES.delete([`media/${mediaId}/full`, `media/${mediaId}/thumb`]);
  await env.DB.prepare("DELETE FROM media_blobs WHERE media_id = ?").bind(mediaId).run();
}

// ---- signed delivery URLs ------------------------------------------------------------
const enc = new TextEncoder();
async function hmac(secret: string, msg: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(await crypto.subtle.sign("HMAC", key, enc.encode(msg))).slice(0, 32);
}

const TTL = 3600;

/** Relative URL, e.g. /api/media/<id>?v=thumb&e=<exp>&s=<sig>. Caller must already have checked visibility. */
export async function signedMediaUrl(env: Env, mediaId: string | null | undefined, variant: "full" | "thumb" = "full"): Promise<string | null> {
  if (!mediaId) return null;
  // round expiry to the hour so URLs are cacheable for a while and stable across a page of results
  const exp = (Math.floor(Date.now() / 1000 / TTL) + 2) * TTL;
  return `/api/media/${mediaId}?v=${variant}&e=${exp}&s=${await hmac(env.JWT_SECRET, `${mediaId}.${variant}.${exp}`)}`;
}

export async function verifyMediaSig(env: Env, mediaId: string, variant: string, exp: string, sig: string): Promise<boolean> {
  const e = Number(exp);
  if (!Number.isFinite(e) || e < Date.now() / 1000) return false;
  const expected = await hmac(env.JWT_SECRET, `${mediaId}.${variant}.${e}`);
  if (expected.length !== sig.length) return false;
  let d = 0;
  for (let i = 0; i < sig.length; i++) d |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  return d === 0;
}
