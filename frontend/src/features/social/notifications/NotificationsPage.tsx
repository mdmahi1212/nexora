import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { Bell, CheckCheck } from "lucide-react";
import { Button, EmptyState, Spinner, cx } from "@/components/ui";
import { errorText } from "@/lib/http";
import { socialApi, type NotificationItem } from "@/services/social/api";
import { refreshUnread, useSocialLive } from "@/services/social/live";
import { ListFooter, UserAvatar, relTime, useInfinite } from "../common/bits";
import { toast } from "../common/toast";

const VERB: Record<string, string> = {
  new_follower: "started following you",
  follow_request: "asked to follow you",
  friend_request: "sent you a friend request",
  friend_accepted: "accepted your friend request",
  post_reaction: "reacted to your post",
  comment: "commented on your post",
  comment_reply: "replied to your comment",
  mention: "mentioned you",
  post_share: "shared your post",
  community_invite: "invited you to a community",
  community_announcement: "posted an announcement",
  join_request: "asked to join your community",
  report_update: "updated your report",
};

function sentence(n: NotificationItem) {
  const first = n.actors[0]?.display_name ?? "Someone";
  const others = n.actor_count - 1;
  return `${first}${others > 0 ? ` and ${others} other${others === 1 ? "" : "s"}` : ""} ${VERB[n.type] ?? n.type.replace(/_/g, " ")}`;
}

function targetPath(n: NotificationItem): string | null {
  if (n.target_type === "post" && n.target_id) return `/post/${n.target_id}`;
  if (n.target_type === "community" && n.data && typeof n.data.slug === "string") return `/communities/${n.data.slug}`;
  if (n.target_type === "user") return n.actors[0] ? `/u/${n.actors[0].username}` : null;
  return null;
}

export default function NotificationsPage() {
  const nav = useNavigate();
  const lastEvent = useSocialLive((s) => s.lastEventAt);
  const list = useInfinite((c) => socialApi.notifications(c), []);
  // a realtime event says "something changed" → refetch the first page
  useEffect(() => {
    if (lastEvent) list.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastEvent]);

  async function open(n: NotificationItem) {
    if (n.unread) {
      list.setItems((xs) => xs.map((x) => (x.id === n.id ? { ...x, unread: false } : x)));
      void socialApi.markRead([n.id]).then(refreshUnread);
    }
    const to = targetPath(n);
    if (to) nav(to);
  }

  return (
    <div className="mx-auto w-full max-w-[680px] px-3 py-4 sm:px-4">
      <div className="mb-3 flex items-center">
        <h1 className="flex-1 text-xl font-bold">Notifications</h1>
        <Button
          variant="ghost"
          onClick={async () => {
            try {
              await socialApi.markRead("all");
              list.setItems((xs) => xs.map((x) => ({ ...x, unread: false })));
              useSocialLive.setState({ unread: 0 });
            } catch (e) {
              toast(errorText(e), "error");
            }
          }}
        >
          <CheckCheck className="h-4 w-4" /> Mark all read
        </Button>
      </div>
      {list.state === "loading" && <Spinner />}
      {list.state !== "loading" && !list.items.length && list.state !== "error" && <EmptyState icon={<Bell className="h-6 w-6" />} title="No notifications yet" body="Follows, reactions, comments and mentions show up here." />}
      <ul className="space-y-1">
        {list.items.map((n) => (
          <li key={n.id}>
            <button onClick={() => void open(n)} className={cx("flex min-h-16 w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors hover:bg-elevated", n.unread && "bg-primary/10")}>
              <div className="relative">
                <UserAvatar user={n.actors[0] ?? null} size={44} />
                {n.actor_count > 1 && <span className="absolute -bottom-1 -right-1 rounded-full bg-elevated px-1.5 text-[10px] ring-2 ring-bg">+{n.actor_count - 1}</span>}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-sm">{sentence(n)}</p>
                <p className="text-xs text-muted">{relTime(n.created_at)}</p>
              </div>
              {n.unread && <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-primary" aria-label="unread" />}
            </button>
          </li>
        ))}
      </ul>
      <div ref={list.sentinel} />
      <ListFooter state={list.state} error={list.error} onRetry={list.retry} empty={!list.items.length} />
    </div>
  );
}
