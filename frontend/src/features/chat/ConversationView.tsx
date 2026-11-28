import { Fragment, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Gamepad2, Info, MessageCircle, Phone, Send, Video } from "lucide-react";
import { sendDirect } from "@/features/live/directFiles";
import { startCall } from "@/features/live/calls";
import { inviteGame } from "@/features/live/games";
import { Avatar, Button, EmptyState, ErrorState, Spinner } from "@/components/ui";
import { conversationTitle, otherMember, useChat } from "@/stores/chat";
import { myId } from "@/stores/session";
import { dayLabel } from "@/lib/format";
import { loadHistory, markRead, retry, setActiveConversation, toggleReaction } from "@/network/chatService";
import { MessageBubble } from "./MessageBubble";
import { Composer } from "./Composer";
import { RouteBadge } from "./RouteBadge";

const EMPTY: never[] = [];

export function ConversationView({ onToggleDetails }: { onToggleDetails: () => void }) {
  const { id = "" } = useParams();
  const conv = useChat((s) => s.conversations[id]);
  const messages = useChat((s) => s.messages[id] ?? EMPTY);
  const history = useChat((s) => s.history[id]);
  const typingMap = useChat((s) => s.typing[id]);
  const online = useChat((s) => s.online);
  const listLoading = useChat((s) => s.listLoading);
  const me = myId();
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    if (!conv) return;
    setActiveConversation(id);
    if (!history?.loaded) void loadHistory(id);
    return () => setActiveConversation(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, !!conv]);

  // mark new incoming messages read while the conversation is open
  useEffect(() => {
    if (conv && document.visibilityState === "visible") markRead(id);
  }, [messages.length, id, conv]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, typingMap]);

  const typingNames = useMemo(() => {
    if (!conv || !typingMap) return [];
    const now = Date.now();
    return Object.entries(typingMap)
      .filter(([uid, t]) => uid !== me && now - t < 6000)
      .map(([uid]) => conv.members.find((m) => m.id === uid)?.display_name ?? "Someone");
  }, [typingMap, conv, me]);

  if (!conv) {
    return listLoading ? (
      <Spinner label="Loading…" />
    ) : (
      <div className="flex h-full items-center justify-center">
        <EmptyState icon={<MessageCircle className="h-6 w-6" />} title="Conversation not found" action={<Link to="/messages" className="text-sm text-primary">Back to chats</Link>} />
      </div>
    );
  }

  const title = conversationTitle(conv, me);
  const other = conv.kind === "DIRECT" ? otherMember(conv, me) : undefined;
  const isOnline = other ? online[other.id] : undefined;
  const nameOf = (uid: string) => conv.members.find((m) => m.id === uid)?.display_name;

  return (
    <div className="flex h-full min-w-0 flex-col">
      <header className="flex min-h-16 items-center gap-2 border-b border-line bg-surface px-2 py-2 sm:px-4">
        <Link to="/messages" className="md:hidden" aria-label="Back to chats">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl text-muted hover:bg-elevated">
            <ArrowLeft className="h-5 w-5" />
          </span>
        </Link>
        <Avatar id={other?.id ?? conv.id} name={title} size={40} online={isOnline} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold">{title}</div>
          <div className="truncate text-xs text-muted">
            {typingNames.length
              ? `${typingNames.join(", ")} typing…`
              : conv.kind === "GROUP"
                ? `${conv.members.length} members`
                : isOnline
                  ? "online"
                  : "offline"}
          </div>
        </div>
        {other && (
          <>
            <Button size="icon" variant="ghost" aria-label="Voice call" onClick={() => void startCall({ id: other.id, display_name: title }, false, conv.onLocal && !conv.onCloud ? "lan" : "auto")}><Phone className="h-5 w-5" /></Button>
            <Button size="icon" variant="ghost" aria-label="Video call" onClick={() => void startCall({ id: other.id, display_name: title }, true, conv.onLocal && !conv.onCloud ? "lan" : "auto")}><Video className="h-5 w-5" /></Button>
            <label className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl text-muted hover:bg-elevated" title="Send a file directly (any size, both online, nothing stored)">
              <Send className="h-5 w-5" />
              <input type="file" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void sendDirect({ id: other.id, display_name: title }, f, conv.onLocal && !conv.onCloud ? "lan" : "auto"); e.target.value = ""; }} />
            </label>
            <Button size="icon" variant="ghost" aria-label="Play a game" onClick={() => void inviteGame({ id: other.id, display_name: title }, "ttt", conv.onLocal && !conv.onCloud ? "lan" : "auto")}><Gamepad2 className="h-5 w-5" /></Button>
          </>
        )}
        <RouteBadge conversation={conv} />
        <span className="hidden lg:block">
          <Button size="icon" variant="ghost" aria-label="Conversation details" onClick={onToggleDetails}>
            <Info className="h-5 w-5" />
          </Button>
        </span>
      </header>

      <div
        ref={scroller}
        className="flex-1 overflow-y-auto px-3 py-4 sm:px-6"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          if (el.scrollTop < 40 && history?.hasMore && !history.loading) void loadHistory(id, true);
        }}
      >
        {history?.error && <ErrorState message={history.error} onRetry={() => void loadHistory(id)} />}
        {history?.loading && <Spinner />}
        {history?.loaded && messages.length === 0 && (
          <EmptyState
            icon={<MessageCircle className="h-6 w-6" />}
            title="No messages yet"
            body={conv.onLocal && conv.onCloud ? "Messages use the LAN (TCP) when you're together and the cloud when you're not." : conv.onLocal ? "Messages here travel over the gateway's TCP broker." : "Messages here travel through the cloud."}
          />
        )}
        <div className="mx-auto flex max-w-3xl flex-col gap-1.5">
          {messages.map((m, i) => {
            const prev = messages[i - 1];
            const ts = m.created_at || m.client_timestamp;
            const prevTs = prev ? prev.created_at || prev.client_timestamp : 0;
            const newDay = !prev || new Date(ts).toDateString() !== new Date(prevTs).toDateString();
            return (
              <Fragment key={m.id}>
                {newDay && (
                  <div className="my-3 flex justify-center">
                    <span className="rounded-full bg-elevated px-3 py-1 text-[11px] font-medium text-muted">{dayLabel(ts)}</span>
                  </div>
                )}
                <MessageBubble
                  peerId={other?.id}
                  m={m}
                  mine={m.sender_id === me}
                  senderName={nameOf(m.sender_id)}
                  showSender={conv.kind === "GROUP" && (!prev || prev.sender_id !== m.sender_id || newDay)}
                  onRetry={() => void retry(id, m.id)}
                  canReact={conv.onCloud}
                  me={me}
                  onReact={(emoji) => void toggleReaction(id, m.id, emoji)}
                />
              </Fragment>
            );
          })}
        </div>
      </div>

      <Composer conversationId={id} />
    </div>
  );
}
