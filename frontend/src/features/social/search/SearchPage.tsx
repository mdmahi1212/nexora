import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Clock, Hash, Search, Users, X } from "lucide-react";
import { EmptyState, ErrorState, Spinner, cx } from "@/components/ui";
import { errorText } from "@/lib/http";
import { socialApi, type CommunityHit, type HashtagHit } from "@/services/social/api";
import type { Post, UserBrief } from "@/services/social/types";
import { ListFooter, UserAvatar, useInfinite } from "../common/bits";
import { PostCard } from "../posts/PostCard";

const TABS = ["all", "people", "posts", "hashtags", "communities"] as const;
type Tab = (typeof TABS)[number];
const RECENT = "nexora:recent-searches";

function PersonRow({ u }: { u: UserBrief }) {
  return (
    <Link to={`/u/${u.username}`} className="flex min-h-14 items-center gap-3 rounded-xl px-2 hover:bg-elevated">
      <UserAvatar user={u} size={40} />
      <span className="min-w-0"><span className="block truncate font-medium">{u.display_name}</span><span className="block truncate text-xs text-muted">@{u.username}</span></span>
    </Link>
  );
}
function TagRow({ t }: { t: HashtagHit }) {
  return (
    <Link to={`/hashtag/${t.tag}`} className="flex min-h-12 items-center gap-3 rounded-xl px-2 hover:bg-elevated">
      <Hash className="h-5 w-5 text-primary" /> <span className="flex-1">#{t.tag}</span> <span className="text-xs text-muted">{t.public_posts ?? 0} public posts</span>
    </Link>
  );
}
function CommunityRow({ c }: { c: CommunityHit }) {
  return (
    <Link to={`/communities/${c.slug}`} className="flex min-h-14 items-center gap-3 rounded-xl px-2 hover:bg-elevated">
      <Users className="h-5 w-5 text-secondary" />
      <span className="min-w-0 flex-1"><span className="block truncate font-medium">{c.name}</span><span className="block truncate text-xs text-muted">{c.member_count} members</span></span>
    </Link>
  );
}

/** One box, tabbed results. 300 ms debounce, ≥2 chars, recent searches kept on this device only. */
export default function SearchPage() {
  const [params, setParams] = useSearchParams();
  const [text, setText] = useState(params.get("q") ?? "");
  const q = params.get("q") ?? "";
  const tab = (params.get("type") as Tab) || "all";
  const [recent, setRecent] = useState<string[]>(() => JSON.parse(localStorage.getItem(RECENT) || "[]"));

  useEffect(() => {
    const t = setTimeout(() => {
      const v = text.trim();
      if (v === q) return;
      setParams(v ? { q: v, type: tab } : {}, { replace: true });
      if (v.length >= 2) {
        const next = [v, ...recent.filter((r) => r !== v)].slice(0, 8);
        setRecent(next);
        localStorage.setItem(RECENT, JSON.stringify(next));
      }
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  return (
    <div className="mx-auto w-full max-w-[680px] px-3 py-4 sm:px-4">
      <label className="relative block">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" />
        <input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="Search people, posts, #hashtags, communities" aria-label="Search" className="h-12 w-full rounded-2xl border border-line bg-surface pl-11 pr-10 text-[15px] outline-none focus:border-primary" />
        {text && <button aria-label="Clear search" onClick={() => setText("")} className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full hover:bg-elevated"><X className="h-4 w-4" /></button>}
      </label>
      <div role="tablist" className="mt-3 flex gap-1 overflow-x-auto">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setParams(q ? { q, type: t } : { type: t })} className={cx("h-9 shrink-0 rounded-full px-4 text-sm capitalize", tab === t ? "bg-primary text-white" : "bg-elevated text-muted hover:text-text")}>
            {t}
          </button>
        ))}
      </div>
      <div className="mt-4">
        {q.length < 2 ? (
          recent.length ? (
            <section>
              <div className="mb-1 flex items-center justify-between text-xs text-muted">
                <span>Recent searches</span>
                <button onClick={() => (setRecent([]), localStorage.removeItem(RECENT))} className="text-primary">Clear</button>
              </div>
              {recent.map((r) => (
                <button key={r} onClick={() => setText(r)} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-2 text-left hover:bg-elevated">
                  <Clock className="h-4 w-4 text-muted" /> {r}
                </button>
              ))}
            </section>
          ) : (
            <EmptyState icon={<Search className="h-6 w-6" />} title="Search Nexora" body="Type at least 2 characters." />
          )
        ) : tab === "all" ? (
          <AllResults q={q} onMore={(t) => setParams({ q, type: t })} />
        ) : (
          <TypedResults key={`${q}:${tab}`} q={q} tab={tab} />
        )}
      </div>
    </div>
  );
}

function AllResults({ q, onMore }: { q: string; onMore: (t: Tab) => void }) {
  const [r, setR] = useState<{ people: UserBrief[]; posts: Post[]; hashtags: HashtagHit[]; communities: CommunityHit[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setR(null);
    setErr(null);
    socialApi.searchAll(q).then((x) => setR(x as never)).catch((e) => setErr(errorText(e)));
  }, [q]);
  if (err) return <ErrorState message={err} />;
  if (!r) return <Spinner />;
  const none = !r.people.length && !r.posts.length && !r.hashtags.length && !r.communities.length;
  if (none) return <EmptyState icon={<Search className="h-6 w-6" />} title={`No results for “${q}”`} />;
  const head = (t: string, tab: Tab) => (
    <div className="mb-1 mt-4 flex items-center justify-between"><h2 className="text-xs font-semibold uppercase tracking-wider text-muted">{t}</h2><button onClick={() => onMore(tab)} className="text-xs text-primary">See all</button></div>
  );
  return (
    <div>
      {!!r.people.length && <>{head("People", "people")}{r.people.map((u) => <PersonRow key={u.id} u={u} />)}</>}
      {!!r.hashtags.length && <>{head("Hashtags", "hashtags")}{r.hashtags.map((t) => <TagRow key={t.tag} t={t} />)}</>}
      {!!r.communities.length && <>{head("Communities", "communities")}{r.communities.map((c) => <CommunityRow key={c.id} c={c} />)}</>}
      {!!r.posts.length && <>{head("Posts", "posts")}<div className="space-y-3">{r.posts.map((p) => <PostCard key={p.id} post={p} />)}</div></>}
    </div>
  );
}

function TypedResults({ q, tab }: { q: string; tab: Tab }) {
  const list = useInfinite<any>((c) => socialApi.searchType(q, tab, c), [q, tab]);
  const render = useMemo(
    () => (x: any) => (tab === "people" ? <PersonRow key={x.id} u={x} /> : tab === "hashtags" ? <TagRow key={x.tag} t={x} /> : tab === "communities" ? <CommunityRow key={x.id} c={x} /> : <div key={x.id} className="mb-3"><PostCard post={x} /></div>),
    [tab],
  );
  return (
    <>
      {list.state === "loading" && <Spinner />}
      {list.state !== "loading" && !list.items.length && list.state !== "error" && <EmptyState icon={<Search className="h-6 w-6" />} title={`No ${tab} match “${q}”`} />}
      {list.items.map(render)}
      <div ref={list.sentinel} />
      <ListFooter state={list.state} error={list.error} onRetry={list.retry} empty={!list.items.length} />
    </>
  );
}
