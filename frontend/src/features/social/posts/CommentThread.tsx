import { useState, type FormEvent } from "react";
import { Loader2, SendHorizontal } from "lucide-react";
import { Button, cx } from "@/components/ui";
import { errorText } from "@/lib/http";
import { socialApi } from "@/services/social/api";
import type { Comment } from "@/services/social/types";
import { ListFooter, RichText, UserAvatar, UserName, relTime, useInfinite } from "../common/bits";
import { toast } from "../common/toast";

/** Paginated comments (20, oldest first, "load more"), replies 1 level deep. */
export function CommentThread({ postId, onCountChange, locked }: { postId: string; onCountChange: (delta: number) => void; locked?: boolean }) {
  const list = useInfinite((cursor) => socialApi.comments(postId, cursor), [postId]);
  const [replyTo, setReplyTo] = useState<Comment | null>(null);

  const addLocal = (c: Comment) => {
    onCountChange(1);
    if (c.parent_id) list.setItems((xs) => xs.map((x) => (x.id === c.parent_id ? { ...x, replies: [...(x.replies ?? []), c] } : x)));
    else list.setItems((xs) => [...xs, { ...c, replies: [] }]);
  };
  const removeLocal = (id: string) => {
    onCountChange(-1);
    list.setItems((xs) => xs.filter((x) => x.id !== id).map((x) => ({ ...x, replies: x.replies?.filter((r) => r.id !== id) })));
  };

  return (
    <div className="border-t border-line px-4 pb-3 pt-2">
      {list.state === "loading" && <div className="flex justify-center p-3"><Loader2 className="h-5 w-5 animate-spin text-muted" /></div>}
      <ul className="space-y-3">
        {list.items.map((c) => (
          <li key={c.id}>
            <CommentItem c={c} postId={postId} onReply={() => setReplyTo(c)} onDeleted={removeLocal} />
            {!!c.replies?.length && (
              <ul className="ml-11 mt-2 space-y-2">
                {c.replies.map((r) => (
                  <li key={r.id}>
                    <CommentItem c={r} postId={postId} onDeleted={removeLocal} />
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      {list.state === "idle" && (
        <button className="mt-2 text-sm font-medium text-primary" onClick={() => list.sentinel.current?.scrollIntoView()}>
          Load more comments
        </button>
      )}
      <div ref={list.sentinel} />
      <ListFooter state={list.state === "end" ? "idle" : list.state} error={list.error} onRetry={list.retry} empty={!list.items.length} />
      {locked ? (
        <p className="mt-2 text-xs text-muted">Comments are locked by the moderators.</p>
      ) : (
        <CommentInput postId={postId} replyTo={replyTo} onCancelReply={() => setReplyTo(null)} onAdded={(c) => (addLocal(c), setReplyTo(null))} />
      )}
    </div>
  );
}

function CommentItem({ c, postId, onReply, onDeleted }: { c: Comment; postId: string; onReply?: () => void; onDeleted: (id: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(c.body);
  const [text, setText] = useState(c.body);
  if (c.deleted) return <p className="pl-11 text-sm italic text-muted">Comment deleted</p>;
  return (
    <div className="flex gap-2" data-comment-id={c.id}>
      <UserAvatar user={c.author} size={34} />
      <div className="min-w-0 flex-1">
        <div className="rounded-2xl bg-elevated px-3 py-2">
          <UserName user={c.author} className="text-sm" />
          {editing ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await socialApi.editComment(c.id, text);
                  setBody(text);
                  setEditing(false);
                } catch (x) {
                  toast(errorText(x), "error");
                }
              }}
            >
              <textarea value={text} onChange={(e) => setText(e.target.value)} aria-label="Edit comment" className="mt-1 w-full resize-none rounded-lg bg-bg p-2 text-sm outline-none" rows={2} maxLength={2000} />
              <div className="flex gap-2 text-xs">
                <button type="submit" className="font-semibold text-primary">Save</button>
                <button type="button" onClick={() => setEditing(false)} className="text-muted">Cancel</button>
              </div>
            </form>
          ) : (
            <RichText text={body} className="text-sm" />
          )}
        </div>
        <div className="mt-0.5 flex gap-3 px-2 text-xs text-muted">
          <span>{relTime(c.created_at)}{c.edited_at ? " · edited" : ""}</span>
          {onReply && <button onClick={onReply} className="font-semibold hover:text-text">Reply</button>}
          {c.can_edit && !editing && <button onClick={() => setEditing(true)} className="hover:text-text">Edit</button>}
          {c.can_delete && (
            <button
              className="hover:text-danger"
              onClick={async () => {
                if (!confirm("Delete this comment?")) return;
                try {
                  await socialApi.deleteComment(c.id);
                  onDeleted(c.id);
                } catch (x) {
                  toast(errorText(x), "error");
                }
              }}
            >
              Delete
            </button>
          )}
        </div>
      </div>
      <span className="sr-only">{postId}</span>
    </div>
  );
}

function CommentInput({ postId, replyTo, onCancelReply, onAdded }: { postId: string; replyTo: Comment | null; onCancelReply: () => void; onAdded: (c: Comment) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    try {
      const r = await socialApi.addComment(postId, text.trim(), replyTo?.id ?? null);
      onAdded(r.comment);
      setText("");
    } catch (x) {
      toast(errorText(x), "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="mt-3">
      {replyTo && (
        <div className="mb-1 flex items-center gap-2 text-xs text-muted">
          Replying to {replyTo.author?.display_name}
          <button type="button" onClick={onCancelReply} className="text-primary">Cancel</button>
        </div>
      )}
      <div className="flex items-end gap-2">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && !e.shiftKey && (e.preventDefault(), void submit(e))}
          rows={1}
          maxLength={2000}
          placeholder={replyTo ? "Write a reply…" : "Write a comment…"}
          aria-label="Write a comment"
          className={cx("min-h-11 flex-1 resize-none rounded-2xl bg-bg px-4 py-3 text-sm outline-none focus:ring-1 focus:ring-primary")}
        />
        <Button size="icon" type="submit" aria-label="Post comment" disabled={!text.trim()} loading={busy} className="rounded-full">
          {!busy && <SendHorizontal className="h-4 w-4" />}
        </Button>
      </div>
    </form>
  );
}
