import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowUp, Compass, Sparkles } from "lucide-react";
import { EmptyState, cx } from "@/components/ui";
import { kvGet, kvSet } from "@/lib/db";
import { socialApi, type FeedTab } from "@/services/social/api";
import { useSocialLive } from "@/services/social/live";
import { ListFooter, PostSkeleton, useInfinite } from "../common/bits";
import { PostCard } from "../posts/PostCard";
import { PostComposer } from "../posts/PostComposer";
import { StoryTray } from "../stories/Stories";

const TABS: { id: FeedTab; label: string }[] = [
  { id: "for_you", label: "For you" },
  { id: "following", label: "Following" },
  { id: "latest", label: "Latest" },
];

export default function HomeFeed() {
  const [tab, setTab] = useState<FeedTab | null>(null);
  useEffect(() => void kvGet<FeedTab>("feed:tab").then((t) => setTab(t ?? "for_you")), []);
  const choose = (t: FeedTab) => (setTab(t), void kvSet("feed:tab", t));
  const list = useInfinite((c) => (tab ? socialApi.feed(tab, c) : Promise.resolve({ items: [], nextCursor: null })), [tab]);
  const newPosts = useSocialLive((s) => s.newPosts);
  const compose = (useLocation().state as { compose?: number } | null)?.compose;
  useEffect(() => {
    if (!compose) return;
    document.getElementById("main-scroll")?.scrollTo({ top: 0, behavior: "smooth" });
    (document.querySelector('textarea[aria-label="Post text"]') as HTMLTextAreaElement | null)?.focus();
  }, [compose]);

  return (
    <div className="mx-auto w-full max-w-[680px] space-y-3 px-3 py-4 sm:px-4">
      <div role="tablist" aria-label="Feed" className="sticky top-0 z-10 -mx-3 grid grid-cols-3 border-b border-line bg-bg/90 px-3 backdrop-blur sm:mx-0 sm:rounded-xl sm:border sm:bg-surface sm:px-1">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => choose(t.id)}
            className={cx("h-12 text-sm font-semibold transition-colors", tab === t.id ? "text-text shadow-[inset_0_-2px_0_#D0683A]" : "text-muted hover:text-text")}
          >
            {t.label}
          </button>
        ))}
      </div>

      {newPosts > 0 && (
        <div className="sticky top-14 z-10 flex justify-center">
          <button
            onClick={() => {
              useSocialLive.setState({ newPosts: 0 });
              document.getElementById("main-scroll")?.scrollTo({ top: 0, behavior: "smooth" });
              list.reload();
            }}
            className="flex h-9 items-center gap-1 rounded-full bg-primary px-4 text-sm font-semibold text-white shadow-lg"
          >
            <ArrowUp className="h-4 w-4" /> New posts
          </button>
        </div>
      )}

      <StoryTray />

      <PostComposer onPosted={(p) => list.setItems((xs) => [p, ...xs])} />

      {list.state === "loading" && [0, 1, 2].map((i) => <PostSkeleton key={i} />)}
      {list.state !== "loading" && list.items.length === 0 && list.state !== "error" && (
        <EmptyState
          icon={tab === "following" ? <Sparkles className="h-6 w-6" /> : <Compass className="h-6 w-6" />}
          title={tab === "following" ? "Nothing from people you follow yet" : "Your feed is empty"}
          body="Follow people and join communities to fill it up."
          action={<Link to="/discover" className="text-sm font-semibold text-primary">Go to Discover</Link>}
        />
      )}
      {list.items.map((p) => (
        <PostCard key={p.id} post={p} onRemoved={(id) => list.setItems((xs) => xs.filter((x) => x.id !== id))} />
      ))}
      <div ref={list.sentinel} />
      <ListFooter state={list.state} error={list.error} onRetry={list.retry} empty={!list.items.length} />
    </div>
  );
}
