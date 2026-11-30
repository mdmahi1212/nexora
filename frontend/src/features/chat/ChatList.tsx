import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Activity, MessageSquarePlus, MessagesSquare, Search, Settings } from "lucide-react";
import { Avatar, Button, EmptyState, ErrorState, Spinner, cx } from "@/components/ui";
import { conversationTitle, otherMember, useChat } from "@/stores/chat";
import { myId, useSession } from "@/stores/session";
import { listTime } from "@/lib/format";
import { refreshConversations, useNet } from "@/network/chatService";
import { APP_NAME } from "@/lib/config";
import { NewChatDialog } from "./NewChatDialog";

export function ChatList() {
  const { id: activeId } = useParams();
  const conversations = useChat((s) => s.conversations);
  const online = useChat((s) => s.online);
  const loading = useChat((s) => s.listLoading);
  const error = useChat((s) => s.listError);
  const user = useSession((s) => s.cloudUser ?? s.localUser);
  const [query, setQuery] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const queued = useNet((s) => s.outbox);
  const needsRelogin = useSession((s) => s.needsRelogin);
  const me = myId();

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return Object.values(conversations)
      .filter((c) => !q || conversationTitle(c, me).toLowerCase().includes(q))
      .sort((a, b) => (b.last_message?.created_at || b.last_message?.client_timestamp || 0) - (a.last_message?.created_at || a.last_message?.client_timestamp || 0));
  }, [conversations, query, me]);

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center gap-3 px-4 pb-3 pt-4">
        <div className="min-w-0 flex-1">
          <div className="text-lg font-bold tracking-tight">{APP_NAME}</div>
          <div className="truncate text-xs text-muted">{user?.display_name}</div>
        </div>
        <Button size="icon" variant="ghost" aria-label="New chat" onClick={() => setNewOpen(true)}>
          <MessageSquarePlus className="h-5 w-5" />
        </Button>
        <Link to="/diagnostics" aria-label="Diagnostics" className="flex h-11 w-11 items-center justify-center rounded-xl text-muted hover:bg-elevated hover:text-text">
          <Activity className="h-5 w-5" />
        </Link>
        <Link to="/settings" aria-label="Settings and devices" className="flex h-11 w-11 items-center justify-center rounded-xl text-muted hover:bg-elevated hover:text-text">
          <Settings className="h-5 w-5" />
        </Link>
      </header>

      <div className="px-4 pb-3">
        <label className="relative block">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search chats"
            aria-label="Search chats"
            className="h-10 w-full rounded-xl bg-bg pl-9 pr-3 text-sm outline-none placeholder:text-muted/60 focus:ring-1 focus:ring-primary"
          />
        </label>
      </div>

      {needsRelogin && <ErrorState message="Cloud session expired — LAN keeps working and messages stay queued. Sign in again from Settings." />}
      {error && <ErrorState message={error} onRetry={() => void refreshConversations(true)} />}

      <nav className="flex-1 overflow-y-auto px-2 pb-2" aria-label="Conversations">
        {loading && list.length === 0 ? (
          <Spinner label="Loading chats…" />
        ) : list.length === 0 ? (
          <EmptyState
            icon={<MessagesSquare className="h-6 w-6" />}
            title={query ? "No matches" : "No chats yet"}
            body={query ? undefined : "Start a conversation with someone on the cloud or on this network."}
            action={!query && <Button onClick={() => setNewOpen(true)}>New chat</Button>}
          />
        ) : (
          list.map((c) => {
            const other = c.kind === "DIRECT" ? otherMember(c, me) : undefined;
            const title = conversationTitle(c, me);
            const last = c.last_message;
            return (
              <Link
                key={c.id}
                to={`/c/${c.id}`}
                className={cx(
                  "flex min-h-[64px] items-center gap-3 rounded-xl px-3 py-2.5 transition-colors",
                  activeId === c.id ? "bg-elevated" : "hover:bg-elevated/60",
                )}
              >
                <Avatar id={other?.id ?? c.id} name={title} size={46} online={other ? online[other.id] : undefined} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="truncate font-medium">{title}</span>
                    <span
                      className={cx(
                        "shrink-0 rounded px-1 text-[10px] font-semibold",
                        c.onLocal && c.onCloud ? "bg-warn/15 text-warn" : c.onLocal ? "bg-secondary/15 text-secondary" : "bg-primary/15 text-primary",
                      )}
                      title={c.onLocal && c.onCloud ? "Cloud conversation mirrored on this LAN gateway" : undefined}
                    >
                      {c.onLocal && c.onCloud ? "HYBRID" : c.onLocal ? "LAN" : "CLOUD"}
                    </span>
                    {(queued[c.id] ?? 0) > 0 && <span className="shrink-0 rounded bg-danger/15 px-1 text-[10px] font-semibold text-danger">{queued[c.id]} queued</span>}
                    {last && <span className="ml-auto shrink-0 text-xs text-muted">{listTime(last.created_at || last.client_timestamp)}</span>}
                  </div>
                  <div className="truncate text-sm text-muted">
                    {last ? `${last.sender_id === me ? "You: " : ""}${last.content.startsWith("🔒e2e1:") ? "Message unavailable" : last.content_type === "STICKER" ? `${last.content} Sticker` : last.content}` : c.kind === "GROUP" ? `${c.members.length} members` : "Say hi 👋"}
                  </div>
                </div>
              </Link>
            );
          })
        )}
      </nav>
      {newOpen && <NewChatDialog onClose={() => setNewOpen(false)} />}
    </div>
  );
}
