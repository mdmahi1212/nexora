import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Flame, Hash, MessagesSquare, Search, UserPlus, Users } from "lucide-react";
import { ErrorState } from "@/components/ui";
import { errorText } from "@/lib/http";
import { socialApi, type Discover } from "@/services/social/api";
import type { UserBrief } from "@/services/social/types";
import { PostSkeleton, UserAvatar } from "../common/bits";
import { FollowButton } from "../common/FollowButton";
import { PostCard } from "../posts/PostCard";

function Section({ title, icon, empty, children, show }: { title: string; icon: React.ReactNode; empty: string; children: React.ReactNode; show: boolean }) {
  return (
    <section>
      <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted">{icon} {title}</h2>
      {show ? children : <p className="rounded-2xl border border-dashed border-line p-4 text-sm text-muted">{empty}</p>}
    </section>
  );
}

/** Every number here is a real count from D1; empty sections say so instead of showing filler. */
export default function DiscoverPage() {
  const [d, setD] = useState<Discover | null>(null);
  const [people, setPeople] = useState<UserBrief[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const load = () => {
    setErr(null);
    socialApi.discover().then(setD).catch((e) => setErr(errorText(e)));
    socialApi.suggested().then((r) => setPeople(r.items)).catch(() => setPeople([]));
  };
  useEffect(load, []);

  return (
    <div className="mx-auto w-full max-w-[680px] space-y-6 px-3 py-4 sm:px-4">
      <div className="flex items-center gap-2">
        <h1 className="flex-1 text-xl font-bold">Discover</h1>
        <Link to="/search" className="flex h-11 items-center gap-2 rounded-xl bg-elevated px-3 text-sm"><Search className="h-4 w-4" /> Search</Link>
      </div>
      {err && <ErrorState message={err} onRetry={load} />}
      {!d && !err && <PostSkeleton />}
      {d && (
        <>
          <Section title="Trending hashtags · 48 h" icon={<Hash className="h-4 w-4" />} empty="No public hashtags in the last 48 hours." show={d.trending_hashtags.length > 0}>
            <div className="flex flex-wrap gap-2">
              {d.trending_hashtags.map((t) => (
                <Link key={t.tag} to={`/hashtag/${t.tag}`} className="flex h-10 items-center gap-1.5 rounded-full border border-line bg-surface px-3 text-sm hover:border-primary">
                  <span className="text-primary">#</span>{t.tag} <span className="text-xs text-muted">{t.count}</span>
                </Link>
              ))}
            </div>
          </Section>
          <Section title="Suggested people" icon={<UserPlus className="h-4 w-4" />} empty="No suggestions yet — follow a few people or join communities first." show={people.length > 0}>
            <ul className="grid gap-2 sm:grid-cols-2">
              {people.map((u) => (
                <li key={u.id} className="flex items-center gap-3 rounded-2xl border border-line bg-surface p-3">
                  <Link to={`/u/${u.username}`} className="flex min-w-0 flex-1 items-center gap-3">
                    <UserAvatar user={u} size={44} />
                    <span className="min-w-0"><span className="block truncate font-medium">{u.display_name}</span><span className="block truncate text-xs text-muted">@{u.username}</span></span>
                  </Link>
                  <FollowButton userId={u.id} small />
                </li>
              ))}
            </ul>
          </Section>
          <Section title="Recommended communities" icon={<Users className="h-4 w-4" />} empty="No public communities to recommend yet." show={d.recommended_communities.length > 0}>
            <ul className="grid gap-2 sm:grid-cols-2">
              {d.recommended_communities.map((c) => (
                <li key={c.id}>
                  <Link to={`/communities/${c.slug}`} className="block rounded-2xl border border-line bg-surface p-3 hover:border-primary">
                    <div className="font-medium">{c.name}</div>
                    <div className="line-clamp-2 text-xs text-muted">{c.description || "No description"}</div>
                    <div className="mt-1 text-xs text-muted">{c.member_count} member{c.member_count === 1 ? "" : "s"}</div>
                  </Link>
                </li>
              ))}
            </ul>
          </Section>
          <Section title="Trending posts · 48 h" icon={<Flame className="h-4 w-4" />} empty="No public posts with engagement in the last 48 hours." show={d.trending_posts.length > 0}>
            <div className="space-y-3">{d.trending_posts.map((p) => <PostCard key={p.id} post={p} />)}</div>
          </Section>
          <Section title="Active discussions" icon={<MessagesSquare className="h-4 w-4" />} empty="No community discussions with new comments yet." show={d.active_discussions.length > 0}>
            <div className="space-y-3">{d.active_discussions.map((p) => <PostCard key={p.id} post={p} />)}</div>
          </Section>
        </>
      )}
    </div>
  );
}
