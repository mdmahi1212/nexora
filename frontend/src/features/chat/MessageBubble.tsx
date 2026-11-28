import { useEffect, useState } from "react";
import { E2E_PREFIX, decryptFrom } from "@/lib/e2e";
import { AlertCircle, Check, CheckCheck, Clock, CloudUpload, SmilePlus } from "lucide-react";
import { cx } from "@/components/ui";
import { timeShort } from "@/lib/format";
import type { Message, Reaction } from "@/types";
import { FileAttachment } from "./FileAttachment";

const EMOJI = ["👍", "❤️", "😂", "😮", "😢", "🎉"];

function StatusIcon({ status }: { status: Message["delivery_status"] }) {
  switch (status) {
    case "PENDING":
      return <Clock className="h-3.5 w-3.5" aria-label="queued" />;
    case "SENDING":
    case "SENT_TO_GATEWAY":
      return <Clock className="h-3.5 w-3.5 animate-pulse" aria-label="sending" />;
    case "PERSISTED":
      return <Check className="h-3.5 w-3.5" aria-label="sent" />;
    case "DELIVERED":
      return <CheckCheck className="h-3.5 w-3.5" aria-label="delivered" />;
    case "READ":
      return <CheckCheck className="h-3.5 w-3.5 text-secondary" aria-label="read" />;
    case "FAILED":
      return <AlertCircle className="h-3.5 w-3.5 text-danger" aria-label="failed" />;
  }
}

export function MessageBubble({
  m,
  mine,
  senderName,
  showSender,
  onRetry,
  canReact,
  me,
  onReact,
  peerId,
}: {
  m: Message & { reactions?: Reaction[] };
  mine: boolean;
  senderName?: string;
  showSender: boolean;
  onRetry: () => void;
  canReact: boolean;
  me: string | null;
  onReact: (emoji: string) => void;
  peerId?: string;
}) {
  const [picker, setPicker] = useState(false);
  const [text, setText] = useState(m.content);
  const encrypted = m.content.startsWith(E2E_PREFIX);
  useEffect(() => {
    if (!encrypted || !peerId) return setText(m.content);
    let alive = true;
    void decryptFrom(peerId, m.content).then((t) => alive && setText(t));
    return () => void (alive = false);
  }, [m.content, peerId, encrypted]);
  if (m.content_type === "STICKER")
    return (
      <div className={mine ? "ml-auto w-fit" : "w-fit"}>
        <div className="animate-[pop_0.5s_cubic-bezier(.2,1.4,.4,1)_both] select-none text-7xl drop-shadow-md" aria-label={`Sticker ${m.content}`}>{text}{encrypted && <span title="End-to-end encrypted" className="ml-1 align-middle text-[10px] opacity-70">🔒</span>}</div>
      </div>
    );
  const failed = m.delivery_status === "FAILED";
  const queued = m.delivery_status === "PENDING";
  const grouped = Object.entries(
    (m.reactions ?? []).reduce<Record<string, string[]>>((acc, r) => ((acc[r.emoji] ??= []).push(r.user_id), acc), {}),
  );

  return (
    <div className={cx("group flex items-end gap-1", mine ? "justify-end" : "justify-start")} data-message-id={m.id}>
      {mine && canReact && <ReactButton open={picker} setOpen={setPicker} onReact={onReact} />}
      <div className="flex max-w-[82%] flex-col sm:max-w-[70%]">
        <div
          className={cx(
            "rounded-2xl px-3.5 py-2 shadow-sm",
            mine ? "rounded-br-md bg-primary text-white" : "rounded-bl-md bg-elevated text-text",
            failed && "opacity-80 ring-1 ring-danger",
            queued && "opacity-75",
          )}
        >
          {showSender && !mine && senderName && <div className="mb-0.5 text-xs font-semibold text-secondary">{senderName}</div>}
          {m.content_type === "FILE" && m.metadata ? (
            <FileAttachment meta={m.metadata as any} mine={mine} />
          ) : (
            <>
              {!!(m.metadata as any)?.listing && (
                <a href={`/marketplace/${(m.metadata as any).listing.id}`} className="mb-1 block rounded-lg bg-black/20 px-2 py-1 text-xs">🛍️ {(m.metadata as any).listing.title} · {(m.metadata as any).listing.availability}</a>
              )}
              {!!(m.metadata as any)?.story_reply && <div className="mb-1 rounded-lg bg-black/20 px-2 py-1 text-xs">↩ Replied to a story{(m.metadata as any).story_reply.preview ? `: “${(m.metadata as any).story_reply.preview}”` : ""}</div>}
              <div className="whitespace-pre-wrap break-words text-[15px] leading-snug">{m.content}</div>
            </>
          )}
          <div className={cx("mt-1 flex items-center justify-end gap-1 text-[11px]", mine ? "text-white/70" : "text-muted")}>
            {m.transport === "LOCAL" && m.created_at > 0 && <span className="rounded bg-black/15 px-1 font-semibold tracking-wide">TCP</span>}
            {m.transport === "LOCAL" && m.sync_status === "PENDING_SYNC" && (
              <CloudUpload className="h-3.5 w-3.5" aria-label="waiting to sync to cloud" />
            )}
            {queued && <span>queued</span>}
            <span>{timeShort(m.created_at || m.client_timestamp)}</span>
            {mine && <StatusIcon status={m.delivery_status} />}
          </div>
          {failed && mine && (
            <button onClick={onRetry} className="mt-1 text-xs font-semibold text-white underline underline-offset-2">
              Not sent — tap to retry
            </button>
          )}
        </div>
        {grouped.length > 0 && (
          <div className={cx("-mt-1.5 flex flex-wrap gap-1 px-2", mine ? "justify-end" : "justify-start")}>
            {grouped.map(([emoji, users]) => (
              <button
                key={emoji}
                onClick={() => canReact && onReact(emoji)}
                className={cx(
                  "flex h-6 items-center gap-1 rounded-full border px-1.5 text-xs",
                  me && users.includes(me) ? "border-primary bg-primary/20" : "border-line bg-surface",
                )}
                aria-label={`${emoji} ${users.length}`}
              >
                {emoji} {users.length > 1 && <span className="text-muted">{users.length}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      {!mine && canReact && <ReactButton open={picker} setOpen={setPicker} onReact={onReact} />}
    </div>
  );
}

function ReactButton({ open, setOpen, onReact }: { open: boolean; setOpen: (v: boolean) => void; onReact: (e: string) => void }) {
  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        aria-label="React"
        className="flex h-8 w-8 items-center justify-center rounded-full text-muted opacity-0 transition-opacity hover:bg-elevated focus:opacity-100 group-hover:opacity-100 max-md:opacity-60"
      >
        <SmilePlus className="h-4 w-4" />
      </button>
      {open && (
        <div className="absolute bottom-9 left-1/2 z-10 flex -translate-x-1/2 gap-0.5 rounded-full border border-line bg-surface p-1 shadow-lg">
          {EMOJI.map((e) => (
            <button
              key={e}
              onClick={() => {
                onReact(e);
                setOpen(false);
              }}
              className="flex h-9 w-9 items-center justify-center rounded-full text-lg hover:bg-elevated"
            >
              {e}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
