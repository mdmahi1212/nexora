import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Check, Cloud, Users, Wifi, X } from "lucide-react";
import { Avatar, Button, EmptyState, ErrorState, Input, Spinner, cx } from "@/components/ui";
import { cloudApi, cloudEnabled } from "@/lib/cloudApi";
import { errorText } from "@/lib/http";
import { listLocalPeople, startDirect, startGroup } from "@/network/chatService";
import { useSession } from "@/stores/session";
import type { User } from "@/types";

type Tab = "CLOUD" | "LOCAL";

export function NewChatDialog({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const hasCloud = !!useSession((s) => s.cloudUser) && cloudEnabled();
  const hasLocal = !!useSession((s) => s.localToken);
  const gatewayId = useSession((s) => s.gateway?.gateway_id);
  const [tab, setTab] = useState<Tab>(hasCloud ? "CLOUD" : "LOCAL");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<User[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<User[]>([]);
  const [title, setTitle] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    if (tab === "LOCAL") {
      setLoading(true);
      listLocalPeople()
        .then((u) => !cancelled && setResults(u))
        .catch((e) => !cancelled && setError(errorText(e)))
        .finally(() => !cancelled && setLoading(false));
    } else {
      const q = query.trim();
      if (!q) {
        setResults([]);
        return;
      }
      setLoading(true);
      const t = setTimeout(() => {
        cloudApi
          .searchUsers(q)
          .then((r) => !cancelled && setResults(r.users))
          .catch((e) => !cancelled && setError(errorText(e)))
          .finally(() => !cancelled && setLoading(false));
      }, 250);
      return () => {
        cancelled = true;
        clearTimeout(t);
      };
    }
    return () => {
      cancelled = true;
    };
  }, [tab, query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const shown = tab === "LOCAL" && query ? results.filter((u) => u.display_name.toLowerCase().includes(query.toLowerCase())) : results;
  const toggle = (u: User) => setSelected((s) => (s.some((x) => x.id === u.id) ? s.filter((x) => x.id !== u.id) : [...s, u]));

  async function create() {
    setCreating(true);
    setError(null);
    try {
      const id = selected.length === 1 ? await startDirect(selected[0], tab) : await startGroup(title.trim(), selected, tab);
      onClose();
      navigate(`/c/${id}`);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="New chat"
        className="flex max-h-[90vh] w-full flex-col rounded-t-2xl border border-line bg-surface sm:max-w-md sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-line p-4">
          <h2 className="flex-1 text-base font-semibold">New chat</h2>
          <Button size="icon" variant="ghost" onClick={onClose} aria-label="Close">
            <X className="h-5 w-5" />
          </Button>
        </div>

        <div className="space-y-3 p-4">
          <div className="grid grid-cols-2 gap-1 rounded-xl bg-bg p-1">
            {(["CLOUD", "LOCAL"] as const).map((t) => (
              <button
                key={t}
                disabled={t === "CLOUD" ? !hasCloud : !hasLocal}
                onClick={() => {
                  setTab(t);
                  setSelected([]);
                }}
                className={cx(
                  "flex h-9 items-center justify-center gap-1.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-40",
                  tab === t ? "bg-elevated text-text" : "text-muted hover:text-text",
                )}
              >
                {t === "CLOUD" ? <Cloud className="h-4 w-4" /> : <Wifi className="h-4 w-4" />}
                {t === "CLOUD" ? "Cloud" : "This network"}
              </button>
            ))}
          </div>
          <Input
            autoFocus
            name="people_search"
            aria-label="Search people"
            placeholder={tab === "CLOUD" ? "Search by username" : "Filter people on this network"}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {error && <ErrorState message={error} />}

        <div className="min-h-[160px] flex-1 overflow-y-auto px-2">
          {loading ? (
            <Spinner />
          ) : shown.length === 0 ? (
            <EmptyState
              icon={tab === "CLOUD" ? <Cloud className="h-6 w-6" /> : <Wifi className="h-6 w-6" />}
              title={tab === "CLOUD" ? (query ? "Nobody found" : "Find people") : "Nobody else here yet"}
              body={tab === "LOCAL" ? "People appear once they open Nexora through this gateway." : undefined}
            />
          ) : (
            shown.map((u) => {
              const on = selected.some((x) => x.id === u.id);
              return (
                <button
                  key={u.id}
                  onClick={() => toggle(u)}
                  className={cx("flex min-h-[56px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left", on ? "bg-primary/15" : "hover:bg-elevated")}
                >
                  <Avatar id={u.id} name={u.display_name} size={38} online={tab === "LOCAL" ? !!u.online : undefined} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{u.display_name}</div>
                    {u.username && <div className="truncate text-xs text-muted">@{u.username}</div>}
                    {tab === "LOCAL" && (u as any).home_gateway && (u as any).home_gateway !== gatewayId && <div className="text-[11px] text-secondary">via mesh (another gateway)</div>}
                  </div>
                  {on && <Check className="h-5 w-5 text-primary" />}
                </button>
              );
            })
          )}
        </div>

        <div className="safe-bottom space-y-3 border-t border-line p-4">
          {selected.length > 1 && (
            <Input name="group_title" aria-label="Group name" placeholder="Group name" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={64} />
          )}
          <Button className="w-full" disabled={selected.length === 0 || (selected.length > 1 && !title.trim())} loading={creating} onClick={() => void create()}>
            {selected.length > 1 ? (
              <>
                <Users className="h-4 w-4" /> Create group ({selected.length + 1})
              </>
            ) : (
              "Start chat"
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
