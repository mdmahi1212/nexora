import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Hash, Users } from "lucide-react";
import { authed } from "@/lib/cloudApi";
import { socialApi } from "@/services/social/api";
import type { UserBrief } from "@/services/social/types";
import { UserAvatar } from "./bits";
import { FollowButton } from "./FollowButton";

interface RailData {
  trending: { tag: string; count: number }[];
  communities: { id: string; slug: string; name: string; member_count: number }[];
}

/** Right rail (≥1280 px): suggested people, trending hashtags, your communities. Real data only; empty sections are hidden. */
export default function RightRail() {
  const [people, setPeople] = useState<UserBrief[] | null>(null);
  const [rail, setRail] = useState<RailData | null>(null);
  useEffect(() => {
    socialApi.suggested().then((r) => setPeople(r.items.slice(0, 4))).catch(() => setPeople([]));
    authed<RailData>("/api/discover/rail").then(setRail).catch(() => setRail({ trending: [], communities: [] }));
  }, []);
  return (
    <aside aria-label="Suggestions" className="hidden h-full w-80 shrink-0 space-y-4 overflow-y-auto border-l border-line p-4 xl:block">
      {!!people?.length && (
        <section className="rounded-2xl border border-line bg-surface p-3">
          <h2 className="mb-2 px-1 text-sm font-semibold">People you may know</h2>
          <ul className="space-y-1">
            {people.map((u) => (
              <li key={u.id} className="flex items-center gap-2 rounded-xl px-1 py-1">
                <Link to={`/u/${u.username}`} className="flex min-w-0 flex-1 items-center gap-2">
                  <UserAvatar user={u} size={36} />
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{u.display_name}</span>
                    <span className="block truncate text-xs text-muted">@{u.username}</span>
                  </span>
                </Link>
                <FollowButton userId={u.id} small />
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!rail?.trending.length && (
        <section className="rounded-2xl border border-line bg-surface p-3">
          <h2 className="mb-2 px-1 text-sm font-semibold">Trending (48 h)</h2>
          {rail.trending.slice(0, 6).map((t) => (
            <Link key={t.tag} to={`/hashtag/${t.tag}`} className="flex items-center gap-2 rounded-xl px-2 py-2 text-sm hover:bg-elevated">
              <Hash className="h-4 w-4 text-primary" /> <span className="flex-1 truncate">{t.tag}</span>
              <span className="text-xs text-muted">{t.count} post{t.count === 1 ? "" : "s"}</span>
            </Link>
          ))}
        </section>
      )}
      {!!rail?.communities.length && (
        <section className="rounded-2xl border border-line bg-surface p-3">
          <h2 className="mb-2 px-1 text-sm font-semibold">Your communities</h2>
          {rail.communities.map((c) => (
            <Link key={c.id} to={`/communities/${c.slug}`} className="flex items-center gap-2 rounded-xl px-2 py-2 text-sm hover:bg-elevated">
              <Users className="h-4 w-4 text-secondary" /> <span className="flex-1 truncate">{c.name}</span>
              <span className="text-xs text-muted">{c.member_count}</span>
            </Link>
          ))}
        </section>
      )}
    </aside>
  );
}
