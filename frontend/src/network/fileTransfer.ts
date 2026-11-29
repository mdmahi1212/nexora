/**
 * File sending.
 *  LOCAL: browser → WS adapter → REAL TCP frames (FILE_START / 256 KB FILE_CHUNK + per-chunk SHA-256 /
 *         FILE_COMPLETE) → gateway disk. Resumable: the transfer id is derived from the file hash,
 *         so re-sending the same file skips chunks the gateway already has.
 *  CLOUD: streamed to the Worker → R2, only when the account has R2 enabled (else an honest error).
 */
import { create } from "zustand";
import { CLOUD_API } from "@/lib/config";
import { gatewayBase } from "@/lib/gatewayApi";
import { HttpError, requestJson } from "@/lib/http";
import { Sha256, sha256Hex } from "@/lib/sha256";
import { uuidv4 } from "@/lib/uuid";
import { useChat } from "@/stores/chat";
import { myId, useSession } from "@/stores/session";
import type { FileMeta } from "@/features/chat/FileAttachment";
import { getLocalTransport, sendText } from "./chatService";

export const CHUNK = 256 * 1024;
const MAX_LOCAL = 500 * 1024 * 1024;
const MAX_CLOUD = 25 * 1024 * 1024;
const WINDOW = 4;

export interface TransferUI {
  key: string;
  conversation_id: string;
  name: string;
  size: number;
  route: "LOCAL" | "CLOUD";
  phase: "hashing" | "sending" | "verifying" | "done" | "error" | "cancelled" | "waiting";
  done: number; // bytes hashed / chunks acked
  total: number;
  error?: string;
  resumedFrom?: number;
}

export const useTransfers = create<{ items: Record<string, TransferUI> }>(() => ({ items: {} }));
const patch = (key: string, p: Partial<TransferUI>) =>
  useTransfers.setState((s) => ({ items: { ...s.items, [key]: { ...s.items[key], ...p } } }));

const files = new Map<string, { file: File; cid: string; cancelled: boolean }>();

export async function sendFile(cid: string, file: File) {
  const conv = useChat.getState().conversations[cid];
  if (!conv) return;
  const key = uuidv4();
  const local = getLocalTransport();
  const route: "LOCAL" | "CLOUD" | null = conv.onLocal && local?.state === "READY" ? "LOCAL" : conv.onCloud ? "CLOUD" : null;
  patch(key, { key, conversation_id: cid, name: file.name, size: file.size, route: route ?? "LOCAL", phase: "hashing", done: 0, total: file.size });
  if (!route) return patch(key, { phase: "error", error: "No route: the gateway is not connected and this is a LAN-only chat." });
  files.set(key, { file, cid, cancelled: false });
  try {
    if (route === "LOCAL") await sendLocal(key);
    else await sendCloud(key);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (files.get(key)?.cancelled) return;
    // connection loss → keep the File in memory and resume when the gateway socket is back
    if (route === "LOCAL" && /not ready|connection lost|timed out/.test(msg)) patch(key, { phase: "waiting", error: "Connection lost — will resume automatically." });
    else patch(key, { phase: "error", error: friendly(msg) });
  }
}

function friendly(code: string) {
  const map: Record<string, string> = {
    invalid_filename: "File name not allowed (no paths, '..', or hidden names).",
    file_too_large: "Over 25 MB for cloud storage — use the ➤ Send directly button in the chat header (any size, both online)",
    forbidden: "You're not a member of this conversation.",
    file_hash_mismatch: "File corrupted in transit (SHA-256 mismatch).",
    cloud_files_disabled: "Cloud file storage is unavailable right now. Use LAN mode to send files.",
  };
  return map[code] ?? code.replace(/_/g, " ");
}

async function hashFile(key: string, file: File): Promise<string> {
  const h = new Sha256();
  for (let off = 0; off < file.size; off += 4 * 1024 * 1024) {
    h.update(new Uint8Array(await file.slice(off, off + 4 * 1024 * 1024).arrayBuffer()));
    patch(key, { done: Math.min(file.size, off + 4 * 1024 * 1024) });
    if (files.get(key)?.cancelled) throw new Error("cancelled");
  }
  return h.hex();
}

async function sendLocal(key: string) {
  const entry = files.get(key)!;
  const { file, cid } = entry;
  if (file.size > MAX_LOCAL) throw new Error("file_too_large");
  const local = getLocalTransport();
  if (!local) throw new Error("local transport not ready");

  const sha = await hashFile(key, file);
  const tid = sha256Hex(new TextEncoder().encode(`${sha}:${cid}:${myId()}`)).slice(0, 32);
  const total = Math.max(1, Math.ceil(file.size / CHUNK));
  const meta = { transfer_id: tid, conversation_id: cid, name: file.name, size: file.size, sha256: sha, total_chunks: total, chunk_size: CHUNK, mime: file.type || "application/octet-stream" };

  const ready = await local.fileRequest({ type: "file_start", meta }, null, (ev) => ev.transfer_id === tid && (ev.status === "ready" || ev.type === "error"));
  const have = new Set<number>(ready.received ?? []);
  patch(key, { phase: "sending", done: have.size, total, resumedFrom: have.size || undefined, error: undefined });

  const todo = [...Array(total).keys()].filter((i) => !have.has(i));
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      if (entry.cancelled) throw new Error("cancelled");
      const i = todo[next++];
      const buf = await file.slice(i * CHUNK, (i + 1) * CHUNK).arrayBuffer();
      const chunkSha = sha256Hex(new Uint8Array(buf));
      await local.fileRequest({ type: "file_chunk", transfer_id: tid, index: i, sha256: chunkSha }, buf, (ev) => ev.transfer_id === tid && ev.index === i);
      have.add(i);
      patch(key, { done: have.size });
    }
  };
  await Promise.all(Array.from({ length: Math.min(WINDOW, todo.length || 1) }, worker));

  patch(key, { phase: "verifying" });
  const done = await local.fileRequest(
    { type: "file_complete", transfer_id: tid, message_id: uuidv4() },
    null,
    (ev) => ev.transfer_id === tid && (ev.type === "file_complete" || ev.type === "error"),
    120_000,
  );
  if (done.message) useChat.getState().upsertMessages(cid, [done.message]);
  patch(key, { phase: "done", done: total });
  files.delete(key);
  setTimeout(() => useTransfers.setState((s) => ({ items: Object.fromEntries(Object.entries(s.items).filter(([k]) => k !== key)) })), 4000);
}

async function sendCloud(key: string) {
  const { file, cid } = files.get(key)!;
  if (file.size > MAX_CLOUD) throw new Error("File is larger than the 25 MB cloud limit. Send it over the LAN instead.");
  patch(key, { phase: "sending", done: 0, total: 1 });
  const token = useSession.getState().access;
  const qs = new URLSearchParams({ conversation_id: cid, name: file.name, mime: file.type || "application/octet-stream" });
  let r: { attachment: { id: string; size: number; mime: string; file_name: string } };
  try {
    r = await requestJson(`${CLOUD_API}/api/attachments/upload?${qs}`, {
      method: "POST",
      body: file,
      token,
      headers: { "Content-Type": "application/octet-stream" },
      timeoutMs: 120_000,
    });
  } catch (e) {
    throw new Error(e instanceof HttpError ? e.code : String(e));
  }
  const meta: FileMeta = { source: "CLOUD", attachment_id: r.attachment.id, name: file.name, size: file.size, mime: r.attachment.mime };
  await sendText(cid, file.name, { content_type: "FILE", metadata: meta as unknown as Record<string, unknown> });
  patch(key, { phase: "done", done: 1 });
  files.delete(key);
}

export function cancelTransfer(key: string) {
  const e = files.get(key);
  if (e) e.cancelled = true;
  patch(key, { phase: "cancelled" });
  files.delete(key);
}

/** Called when the gateway socket comes back: resume interrupted LAN transfers from the File still in memory. */
export function resumeTransfers() {
  for (const [key, t] of Object.entries(useTransfers.getState().items)) {
    if (t.phase === "waiting" && files.has(key)) void sendLocal(key).catch((e) => patch(key, { phase: "waiting", error: String(e?.message ?? e) }));
  }
}

const blobCache = new Map<string, Promise<Blob>>();
/** Fetch an attachment (LAN gateway or cloud), SHA-256-checked for LAN files. Cached per message. */
export function fetchFileBlob(meta: FileMeta): Promise<Blob> {
  const key = meta.transfer_id || meta.attachment_id || meta.name;
  if (!blobCache.has(key)) blobCache.set(key, fetchBlob(meta).catch((e) => (blobCache.delete(key), Promise.reject(e))));
  return blobCache.get(key)!;
}

async function fetchBlob(meta: FileMeta): Promise<Blob> {
  let blob: Blob;
  if (meta.source === "LOCAL") {
    if (!gatewayBase()) throw new Error("This file is on the LAN gateway — open Nexora on the same network to download it.");
    const res = await fetch(`${gatewayBase()}/api/local/files/${meta.transfer_id}`, { headers: { Authorization: `Bearer ${useSession.getState().localToken}` } });
    if (!res.ok) throw new HttpError(res.status, res.status === 404 ? "file not on this gateway" : `http_${res.status}`);
    const buf = new Uint8Array(await res.arrayBuffer());
    if (meta.sha256 && sha256Hex(buf) !== meta.sha256) throw new Error("SHA-256 mismatch — download corrupted");
    blob = new Blob([buf], { type: meta.mime || "application/octet-stream" });
  } else {
    const res = await fetch(`${CLOUD_API}/api/attachments/${meta.attachment_id}`, { headers: { Authorization: `Bearer ${useSession.getState().access}` } });
    if (!res.ok) throw new HttpError(res.status, `http_${res.status}`);
    blob = await res.blob();
  }
  return blob;
}

export async function downloadFile(meta: FileMeta) {
  const blob = await fetchFileBlob(meta);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = meta.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

