import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { BadgeCheck, Loader2 } from "lucide-react";
import { Avatar, cx } from "@/components/ui";
import { errorText } from "@/lib/http";
import { abs } from "@/services/social/api";
import type { Page, UserBrief } from "@/services/social/types";

export function relTime(ms: number): string {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 45) return "now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)}d`;
  return new Date(ms).toLocaleDateString([], { day: "numeric", month: "short", year: new Date(ms).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

export function UserAvatar({ user, size = 40 }: { user: UserBrief | null; size?: number }) {
  if (!user) return <Avatar id="?" name="?" size={size} />;
  return <Avatar id={user.id} name={user.display_name} size={size} src={abs(user.avatar_url)} />;
}

export function UserName({ user, className }: { user: UserBrief | null; className?: string }) {
  if (!user) return <span className="text-muted">Unknown</span>;
  return (
    <Link to={`/u/${user.username}`} className={cx("inline-flex items-center gap-1 font-semibold hover:underline", className)}>
      <span className="truncate">{user.display_name}</span>
      {user.verified && <BadgeCheck className="h-4 w-4 shrink-0 text-primary" aria-label="verified" />}
    </Link>
  );
}

const TOKEN = /(#[\p{L}\p{N}_]{1,50})|((?:^|(?<=\s))@[a-zA-Z0-9_.]{3,32})|(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/gu;

/** Linkifies #hashtags, @mentions and URLs. Everything else is rendered as plain text (no HTML). */
export function RichText({ text, className }: { text: string; className?: string }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    const i = m.index ?? 0;
    if (i > last) parts.push(text.slice(last, i));
    const t = m[0];
    if (t.startsWith("#")) parts.push(<Link key={i} to={`/hashtag/${encodeURIComponent(t.slice(1).toLowerCase())}`} className="text-primary hover:underline">{t}</Link>);
    else if (t.startsWith("@")) parts.push(<Link key={i} to={`/u/${t.slice(1)}`} className="text-secondary hover:underline">{t}</Link>);
    else parts.push(<a key={i} href={t} target="_blank" rel="noopener noreferrer nofollow ugc" className="break-all text-primary underline-offset-2 hover:underline">{t}</a>);
    last = i + t.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <p className={cx("whitespace-pre-wrap break-words", className)}>{parts.map((p, i) => <Fragment key={i}>{p}</Fragment>)}</p>;
}

export function PostSkeleton() {
  return (
    <div className="animate-pulse rounded-2xl border border-line bg-surface p-4 motion-reduce:animate-none" aria-hidden>
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-full bg-elevated" />
        <div className="space-y-2">
          <div className="h-3 w-32 rounded bg-elevated" />
          <div className="h-2.5 w-20 rounded bg-elevated" />
        </div>
      </div>
      <div className="mt-4 space-y-2">
        <div className="h-3 w-full rounded bg-elevated" />
        <div className="h-3 w-4/5 rounded bg-elevated" />
      </div>
      <div className="mt-4 h-40 rounded-xl bg-elevated" />
    </div>
  );
}

/** Cursor pagination + IntersectionObserver sentinel. Exposes skeleton/empty/error/end states. */
export function useInfinite<T>(load: (cursor: string | null) => Promise<Page<T>>, deps: unknown[]) {
  const [items, setItems] = useState<T[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "idle" | "more" | "error" | "end">("loading");
  const [error, setError] = useState<string | null>(null);
  const gen = useRef(0);
  const busy = useRef(false);

  const fetchPage = useCallback(
    async (cur: string | null, reset: boolean) => {
      if (busy.current) return;
      busy.current = true;
      const g = gen.current;
      setState(reset ? "loading" : "more");
      try {
        const page = await load(cur);
        if (g !== gen.current) return;
        setItems((prev) => {
          const merged = reset ? page.items : [...prev, ...page.items];
          const seen = new Set<string>();
          return merged.filter((x) => {
            const k = (x as { id?: string; target_id?: string }).id ?? (x as { target_id?: string }).target_id ?? JSON.stringify(x);
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          });
        });
        setCursor(page.nextCursor);
        setState(page.nextCursor ? "idle" : "end");
      } catch (e) {
        if (g !== gen.current) return;
        setError(errorText(e));
        setState("error");
      } finally {
        busy.current = false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    deps,
  );

  useEffect(() => {
    gen.current++;
    busy.current = false;
    setItems([]);
    setCursor(null);
    void fetchPage(null, true);
  }, [fetchPage]);

  const sentinel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => {
      if (es[0].isIntersecting && state === "idle" && cursor) void fetchPage(cursor, false);
    }, { rootMargin: "600px" });
    io.observe(el);
    return () => io.disconnect();
  }, [state, cursor, fetchPage]);

  return {
    items,
    setItems,
    state,
    error,
    reload: () => {
      gen.current++;
      busy.current = false;
      void fetchPage(null, true);
    },
    retry: () => void fetchPage(cursor, cursor === null),
    sentinel,
  };
}

export function ListFooter({ state, error, onRetry, empty }: { state: string; error: string | null; onRetry: () => void; empty: boolean }) {
  if (state === "more") return <div className="flex justify-center p-4 text-muted"><Loader2 className="h-5 w-5 animate-spin" /></div>;
  if (state === "error")
    return (
      <div className="m-3 rounded-xl border border-danger/30 bg-danger/10 p-3 text-center text-sm">
        {error} <button className="ml-2 font-semibold text-primary" onClick={onRetry}>Retry</button>
      </div>
    );
  if (state === "end" && !empty) return <p className="py-6 text-center text-xs text-muted">You're all caught up.</p>;
  return null;
}
