import { memo, useState } from "react";
import { Link } from "react-router-dom";
import { Bookmark, BookmarkCheck, Globe2, Info, Lock, MapPin, MessageCircle, MoreHorizontal, Pin, Repeat2, Star, UserCheck, Users } from "lucide-react";
import { cx } from "@/components/ui";
import { errorText } from "@/lib/http";
import { socialApi } from "@/services/social/api";
import { AUDIENCE_LABEL, type Post, type PostAudience, type ReactionKind } from "@/services/social/types";
import { RichText, UserAvatar, UserName, relTime } from "../common/bits";
import { toast } from "../common/toast";
import { MediaGrid } from "./MediaGrid";
import { ReactionButton, ReactionSummary } from "./Reactions";
import { CommentThread } from "./CommentThread";
import { ContentMenu, ShareSheet } from "./PostMenus";
import { PollCard } from "../polls/PollCard";

const AUD_ICON: Record<PostAudience, typeof Globe2> = { public: Globe2, followers: UserCheck, friends: Users, close_friends: Star, custom: Users, only_me: Lock };

function AudienceIcon({ a }: { a: PostAudience }) {
  const I = AUD_ICON[a] ?? Globe2;
  return <I className="h-3.5 w-3.5" aria-label={AUDIENCE_LABEL[a]} />;
}

function isPost(x: Post["shared"]): x is Post {
  return !!x && !("unavailable" in x);
}

export const PostCard = memo(function PostCard({
  post: initial,
  onRemoved,
  openComments = false,
  compact = false,
}: {
  post: Post;
  onRemoved?: (id: string) => void;
  openComments?: boolean;
  compact?: boolean;
}) {
  const [post, setPost] = useState(initial);
  const [comments, setComments] = useState(openComments);
  const [menu, setMenu] = useState(false);
  const [share, setShare] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(post.body);

  /** Optimistic reaction with rollback + toast. */
  async function react(kind: ReactionKind | null) {
    const prev = post;
    const had = post.viewer.reaction;
    const reactions = Math.max(0, post.counts.reactions - (had ? 1 : 0) + (kind ? 1 : 0));
    setPost({ ...post, viewer: { ...post.viewer, reaction: kind }, counts: { ...post.counts, reactions } });
    try {
      const r = await socialApi.react("posts", post.id, kind);
      setPost((p) => ({ ...p, viewer: { ...p.viewer, reaction: r.reaction }, reaction_summary: r.summary, counts: { ...p.counts, reactions: r.total } }));
    } catch (e) {
      setPost(prev);
      toast(`Couldn't react: ${errorText(e)}`, "error");
    }
  }

  async function saveToCollection() {
    const { richApi } = await import("@/services/social/rich");
    const cols = (await richApi.collections()).items;
    if (!cols.length) return toast("Create a collection on the Saved page first", "error");
    const pick = prompt(["Save to which collection? (number)", ...cols.map((c, i) => `${i + 1}. ${c.name}`)].join(String.fromCharCode(10)));
    const col = cols[Number(pick) - 1];
    if (!col) return;
    try {
      await richApi.saveTo(post.id, col.id);
      setPost((p) => ({ ...p, viewer: { ...p.viewer, saved: true } }));
      toast(`Saved to ${col.name}`);
    } catch (e) {
      toast(errorText(e), "error");
    }
  }

  async function toggleSave() {
    const on = !post.viewer.saved;
    setPost((p) => ({ ...p, viewer: { ...p.viewer, saved: on } }));
    try {
      await socialApi.save("post", post.id, on);
      toast(on ? "Saved" : "Removed from saved");
    } catch (e) {
      setPost((p) => ({ ...p, viewer: { ...p.viewer, saved: !on } }));
      toast(`Couldn't save: ${errorText(e)}`, "error");
    }
  }

  return (
    <article className="rounded-2xl border border-line bg-surface" data-post-id={post.id} aria-label={`Post by ${post.author?.display_name ?? "unknown"}`}>
      <header className="flex items-start gap-3 px-4 pt-4">
        <Link to={post.author ? `/u/${post.author.username}` : "#"} aria-label={post.author?.display_name}>
          <UserAvatar user={post.author} size={42} />
        </Link>
        <div className="min-w-0 flex-1">
          <UserName user={post.author} />
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
            <span>@{post.author?.username}</span>·
            <Link to={`/post/${post.id}`} className="hover:underline" title={new Date(post.created_at).toLocaleString()}>
              {relTime(post.created_at)}
            </Link>
            {post.edited_at && <span>· edited</span>}·
            <AudienceIcon a={post.audience} />
            {post.pinned && <Pin className="h-3.5 w-3.5 text-secondary" aria-label="pinned" />}
            {post.location_text && (
              <span className="inline-flex items-center gap-0.5">
                · <MapPin className="h-3 w-3" /> {post.location_text}
              </span>
            )}
          </div>
        </div>
        <div className="relative">
          <button aria-label="Post options" aria-haspopup="menu" onClick={() => setMenu((m) => !m)} className="flex h-11 w-11 items-center justify-center rounded-full text-muted hover:bg-elevated">
            <MoreHorizontal className="h-5 w-5" />
          </button>
          {menu && (
            <ContentMenu
              post={post}
              onClose={() => setMenu(false)}
              onEdit={() => (setEditing(true), setDraft(post.body))}
              onRemoved={() => onRemoved?.(post.id)}
            />
          )}
        </div>
      </header>

      <div className="px-4">
        {post.why && (
          <p className="mt-2 inline-flex items-center gap-1 rounded-full bg-elevated px-2 py-0.5 text-[11px] text-muted" title="Why am I seeing this?">
            <Info className="h-3 w-3" /> {post.why}
          </p>
        )}
        {editing ? (
          <form
            className="mt-2"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const r = await socialApi.editPost(post.id, { body: draft });
                setPost(r.post);
                setEditing(false);
              } catch (x) {
                toast(errorText(x), "error");
              }
            }}
          >
            <textarea value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={5000} rows={4} aria-label="Edit post" className="w-full resize-y rounded-xl bg-bg p-3 text-[15px] outline-none focus:ring-1 focus:ring-primary" />
            <div className="mt-1 flex gap-3 text-sm">
              <button type="submit" className="font-semibold text-primary">Save</button>
              <button type="button" onClick={() => setEditing(false)} className="text-muted">Cancel</button>
            </div>
          </form>
        ) : (
          post.body && <RichText text={post.body} className={cx("mt-2 text-[15px] leading-relaxed", compact && "line-clamp-4")} />
        )}
        {post.link_url && (
          <a href={post.link_url} target="_blank" rel="noopener noreferrer nofollow ugc" className="mt-2 block truncate rounded-xl border border-line bg-bg px-3 py-2 text-sm text-primary">
            {post.link_url}
          </a>
        )}
        <MediaGrid media={post.media} />
        {post.poll_id && <PollCard pollId={post.poll_id} />}
        {post.kind === "share" &&
          (isPost(post.shared) ? (
            <div className="mt-3 rounded-2xl border border-line">
              <PostCard post={post.shared} compact />
            </div>
          ) : (
            <div className="mt-3 rounded-2xl border border-dashed border-line p-4 text-sm text-muted">This content isn't available.</div>
          ))}
      </div>

      {!compact && (
        <>
          <div className="flex items-center justify-between px-4 pb-1 pt-3 text-sm text-muted">
            <ReactionSummary summary={post.reaction_summary} total={post.counts.reactions} />
            <span className="flex gap-3">
              {post.counts.comments > 0 && <button onClick={() => setComments(true)} className="hover:underline">{post.counts.comments} comment{post.counts.comments === 1 ? "" : "s"}</button>}
              {post.counts.shares > 0 && <span>{post.counts.shares} share{post.counts.shares === 1 ? "" : "s"}</span>}
            </span>
          </div>
          <div className="mx-2 flex border-t border-line py-1">
            <ReactionButton value={post.viewer.reaction} onChange={(k) => void react(k)} />
            <button onClick={() => setComments((c) => !c)} aria-expanded={comments} className="flex h-11 flex-1 items-center justify-center gap-2 rounded-xl text-sm font-medium text-muted hover:bg-elevated">
              <MessageCircle className="h-5 w-5" /> Comment
            </button>
            <button onClick={() => setShare(true)} className="flex h-11 flex-1 items-center justify-center gap-2 rounded-xl text-sm font-medium text-muted hover:bg-elevated">
              <Repeat2 className="h-5 w-5" /> Share
            </button>
            <button onClick={() => void toggleSave()} onContextMenu={(e) => (e.preventDefault(), void saveToCollection())} title="Save (right-click / long-press: choose collection)" aria-pressed={post.viewer.saved} aria-label={post.viewer.saved ? "Unsave" : "Save"} className={cx("flex h-11 w-12 items-center justify-center rounded-xl hover:bg-elevated", post.viewer.saved ? "text-secondary" : "text-muted")}>
              {post.viewer.saved ? <BookmarkCheck className="h-5 w-5" /> : <Bookmark className="h-5 w-5" />}
            </button>
          </div>
          {comments && <CommentThread postId={post.id} locked={post.locked} onCountChange={(d) => setPost((p) => ({ ...p, counts: { ...p.counts, comments: Math.max(0, p.counts.comments + d) } }))} />}
        </>
      )}
      {share && <ShareSheet post={post} onClose={() => setShare(false)} onShared={() => setPost((p) => ({ ...p, counts: { ...p.counts, shares: p.counts.shares + 1 } }))} />}
    </article>
  );
});
