import { useEffect, useRef, useState } from "react";
import { Ban, EyeOff, Flag, Link2, Pencil, Repeat2, Trash2, X } from "lucide-react";
import { Button, cx } from "@/components/ui";
import { errorText } from "@/lib/http";
import { socialApi } from "@/services/social/api";
import type { Post, PostAudience } from "@/services/social/types";
import { toast } from "../common/toast";
import { AudienceSelector } from "./AudienceSelector";
import { ReportDialog } from "../moderation/ReportDialog";

export const postLink = (id: string) => `${window.location.origin}/post/${id}`;

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Link copied");
  } catch {
    // clipboard API needs a secure context; fall back to a prompt the user can copy from
    window.prompt("Copy this link:", text);
  }
}

/** ⋯ menu: Edit/Delete for the author; Report/Hide/Block for others; Copy link for all. */
export function ContentMenu({ post, onClose, onEdit, onRemoved }: { post: Post; onClose: () => void; onEdit: () => void; onRemoved: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [report, setReport] = useState(false);
  useEffect(() => {
    const away = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && !report && onClose();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    (ref.current?.querySelector("button") as HTMLElement | null)?.focus();
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [onClose, report]);

  const item = (icon: React.ReactNode, label: string, fn: () => void, danger = false) => (
    <button role="menuitem" onClick={fn} className={cx("flex h-11 w-full items-center gap-3 px-4 text-left text-sm hover:bg-elevated", danger && "text-danger")}>
      {icon}
      {label}
    </button>
  );
  const mine = post.viewer.is_author;
  return (
    <div ref={ref} role="menu" className="absolute right-0 top-12 z-30 w-56 overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-xl">
      {item(<Link2 className="h-4 w-4" />, "Copy link", () => (void copy(postLink(post.id)), onClose()))}
      {mine && item(<Pencil className="h-4 w-4" />, "Edit post", () => (onEdit(), onClose()))}
      {mine &&
        item(<Trash2 className="h-4 w-4" />, "Delete post", async () => {
          if (!confirm("Delete this post?")) return;
          try {
            await socialApi.deletePost(post.id);
            onRemoved();
            toast("Post deleted");
          } catch (e) {
            toast(errorText(e), "error");
          }
          onClose();
        }, true)}
      {!mine &&
        item(<EyeOff className="h-4 w-4" />, "Hide post", async () => {
          try {
            await socialApi.hide(post.id);
            onRemoved();
            toast("Post hidden from your feeds");
          } catch (e) {
            toast(errorText(e), "error");
          }
          onClose();
        })}
      {!mine && item(<Flag className="h-4 w-4" />, "Report post", () => setReport(true))}
      {!mine &&
        post.author &&
        item(<Ban className="h-4 w-4" />, `Block @${post.author.username}`, async () => {
          if (!confirm(`Block ${post.author!.display_name}? You won't see each other's posts, profiles or messages.`)) return;
          try {
            await socialApi.block(post.author!.id, true);
            onRemoved();
            toast(`Blocked @${post.author!.username}`);
          } catch (e) {
            toast(errorText(e), "error");
          }
          onClose();
        }, true)}
      {report && <ReportDialog targetType="post" targetId={post.id} onClose={() => (setReport(false), onClose())} />}
    </div>
  );
}

export function ShareSheet({ post, onClose, onShared }: { post: Post; onClose: () => void; onShared: () => void }) {
  const [text, setText] = useState("");
  const [aud, setAud] = useState<PostAudience>("public");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Share post" className="w-full rounded-t-2xl border border-line bg-surface p-4 sm:max-w-md sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-center">
          <h2 className="flex-1 font-semibold">Share</h2>
          <button aria-label="Close" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-elevated"><X className="h-5 w-5" /></button>
        </div>
        <textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} maxLength={5000} rows={3} placeholder="Say something about this… (optional)" aria-label="Share text" className="w-full resize-none rounded-xl bg-bg p-3 text-sm outline-none focus:ring-1 focus:ring-primary" />
        <div className="mt-2 flex items-center justify-between gap-2">
          <AudienceSelector value={aud} onChange={setAud} allowCustom={false} />
          <Button
            loading={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await socialApi.share(post.id, text, aud);
                onShared();
                toast("Shared to your profile");
                onClose();
              } catch (e) {
                toast(errorText(e), "error");
              } finally {
                setBusy(false);
              }
            }}
          >
            <Repeat2 className="h-4 w-4" /> Share now
          </Button>
        </div>
        <button onClick={() => (void copy(postLink(post.id)), onClose())} className="mt-3 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-elevated text-sm font-medium hover:bg-elevated/70">
          <Link2 className="h-4 w-4" /> Copy link
        </button>
      </div>
    </div>
  );
}
