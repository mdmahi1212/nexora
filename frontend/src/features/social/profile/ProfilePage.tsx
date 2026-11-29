import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Ban, CalendarDays, Flag, Globe, Link2, Lock, MessageCircle, MoreHorizontal, Pencil, UserMinus, UserPlus, Users, X } from "lucide-react";
import { Button, EmptyState, ErrorState, Spinner, cx } from "@/components/ui";
import { HttpError, errorText } from "@/lib/http";
import { abs, socialApi } from "@/services/social/api";
import type { Post, Profile, UserBrief } from "@/services/social/types";
import { startDirect } from "@/network/chatService";
import { useSession } from "@/stores/session";
import { ListFooter, PostSkeleton, UserAvatar, UserName, useInfinite } from "../common/bits";
import { toast } from "../common/toast";
import { PostCard } from "../posts/PostCard";
import { ReportDialog } from "../moderation/ReportDialog";
import { EditProfileDialog } from "./EditProfileDialog";

type Tab = "posts" | "about" | "photos" | "saved";

export default function ProfilePage() {
  const { username = "" } = useParams();
  const [p, setP] = useState<Profile | null>(null);
  const [err, setErr] = useState<{ notFound: boolean; text: string } | null>(null);
  const [tab, setTab] = useState<Tab>("posts");
  const [list, setList] = useState<null | "followers" | "following" | "friends">(null);
  const [editing, setEditing] = useState(false);

  const load = useCallback(() => {
    setErr(null);
    socialApi
      .profile(username)
      .then(setP)
      .catch((e) => setErr({ notFound: e instanceof HttpError && e.status === 404, text: errorText(e) }));
  }, [username]);
  useEffect(() => {
    setP(null);
    setTab("posts");
    load();
  }, [load]);

  if (err?.notFound) return <div className="p-6"><EmptyState icon={<Users className="h-6 w-6" />} title="This profile isn't available" body="The link may be broken, or the account isn't visible to you." /></div>;
  if (err) return <div className="p-4"><ErrorState message={err.text} onRetry={load} /></div>;
  if (!p) return <Spinner label="Loading profile…" />;

  const u = p.user;
  const self = p.relationship.self;
  const tabs: Tab[] = self ? ["posts", "about", "photos", "saved"] : ["posts", "about", "photos"];

  return (
    <div className="mx-auto w-full max-w-[680px] pb-8">
      <div className="relative h-40 overflow-hidden bg-gradient-to-br from-primary/40 to-secondary/30 sm:h-52 sm:rounded-b-2xl">
        {u.cover_url && <img src={abs(u.cover_url)!} alt="" className="h-full w-full object-cover" />}
      </div>
      <div className="px-4">
        {/* relative z-10: on phones the action buttons wrap upward over the (positioned) cover, which would otherwise
            paint on top of them and swallow every tap on Follow / Add friend */}
        <div className="relative z-10 -mt-12 flex items-end justify-between gap-3">
          <div className="rounded-full ring-4 ring-bg">
            <UserAvatar user={u} size={96} />
          </div>
          <ProfileActions p={p} onChange={load} onEdit={() => setEditing(true)} />
        </div>
        <h1 className="mt-3 text-xl font-bold"><UserName user={u} /></h1>
        <p className="text-sm text-muted">@{u.username}</p>
        {u.bio && <p className="mt-2 whitespace-pre-wrap text-[15px]">{u.bio}</p>}
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
          {u.website && (
            <a href={u.website} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-primary hover:underline">
              <Globe className="h-4 w-4" /> {u.website.replace(/^https:\/\//, "")}
            </a>
          )}
          <span className="inline-flex items-center gap-1"><CalendarDays className="h-4 w-4" /> Joined {new Date(u.created_at).toLocaleDateString([], { month: "long", year: "numeric" })}</span>
        </div>
        {p.counts && (
          <div className="mt-3 flex gap-4 text-sm">
            {(["followers", "following", "friends"] as const).map((k) => (
              <button key={k} onClick={() => setList(k)} className="hover:underline">
                <b>{p.counts![k]}</b> <span className="text-muted">{k}</span>
              </button>
            ))}
            {p.mutual_friends > 0 && <span className="text-muted">{p.mutual_friends} mutual</span>}
          </div>
        )}
      </div>

      {p.private ? (
        <div className="mt-6 px-4">
          <EmptyState icon={<Lock className="h-6 w-6" />} title="This account is private" body={p.relationship.blocked_by_me ? "You blocked this account." : "Follow this account to see their posts."} />
        </div>
      ) : (
        <>
          <div role="tablist" className="mt-4 flex border-b border-line px-2">
            {tabs.map((t) => (
              <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cx("h-12 flex-1 text-sm font-semibold capitalize", tab === t ? "text-text shadow-[inset_0_-2px_0_#D0683A]" : "text-muted hover:text-text")}>
                {t}
              </button>
            ))}
          </div>
          <div className="space-y-3 px-3 pt-3 sm:px-4">
            {tab === "posts" && <UserPosts userId={u.id} tab="posts" />}
            {tab === "photos" && <UserPosts userId={u.id} tab="photos" />}
            {tab === "saved" && self && <SavedList />}
            {tab === "about" && (
              <div className="space-y-3 rounded-2xl border border-line bg-surface p-4 text-sm">
                <div><span className="text-muted">Bio</span><p className="mt-1 whitespace-pre-wrap">{u.bio || "—"}</p></div>
                <div>
                  <span className="text-muted">Interests</span>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {u.interests.length ? u.interests.map((i) => <Link key={i} to={`/hashtag/${i}`} className="rounded-full bg-elevated px-2.5 py-1 text-xs">#{i}</Link>) : "—"}
                  </div>
                </div>
              </div>
            )}
          </div>
        </>
      )}
      {list && <UserListDialog userId={u.id} list={list} onClose={() => setList(null)} />}
      {editing && <EditProfileDialog profile={p} onClose={() => setEditing(false)} onSaved={load} />}
    </div>
  );
}

function UserPosts({ userId, tab }: { userId: string; tab: "posts" | "photos" }) {
  const list = useInfinite((c) => socialApi.userPosts(userId, tab, c), [userId, tab]);
  return (
    <>
      {list.state === "loading" && <PostSkeleton />}
      {list.state !== "loading" && !list.items.length && list.state !== "error" && <EmptyState icon={<Users className="h-6 w-6" />} title={tab === "photos" ? "No photos yet" : "No posts yet"} />}
      {tab === "photos" ? (
        <div className="grid grid-cols-3 gap-1">
          {list.items.flatMap((p: Post) =>
            p.media.map((m) => (
              <Link key={m.id} to={`/post/${p.id}`} className="aspect-square overflow-hidden rounded-lg bg-elevated">
                <img src={abs(m.thumb_url) ?? undefined} alt="" loading="lazy" className="h-full w-full object-cover" />
              </Link>
            )),
          )}
        </div>
      ) : (
        list.items.map((p) => <PostCard key={p.id} post={p} onRemoved={(id) => list.setItems((xs) => xs.filter((x) => x.id !== id))} />)
      )}
      <div ref={list.sentinel} />
      <ListFooter state={list.state} error={list.error} onRetry={list.retry} empty={!list.items.length} />
    </>
  );
}

export function SavedList() {
  const list = useInfinite((c) => socialApi.saved(c), []);
  return (
    <>
      {list.state === "loading" && <PostSkeleton />}
      {list.state !== "loading" && !list.items.length && list.state !== "error" && <EmptyState icon={<Users className="h-6 w-6" />} title="Nothing saved yet" body="Tap the bookmark on any post to save it here." />}
      {list.items.map((s) =>
        s.unavailable || !s.item ? (
          <div key={s.target_id} className="rounded-2xl border border-dashed border-line p-4 text-sm text-muted">No longer available</div>
        ) : (
          <PostCard key={s.target_id} post={s.item} />
        ),
      )}
      <div ref={list.sentinel} />
      <ListFooter state={list.state} error={list.error} onRetry={list.retry} empty={!list.items.length} />
    </>
  );
}

function ProfileActions({ p, onChange, onEdit }: { p: Profile; onChange: () => void; onEdit: () => void }) {
  const nav = useNavigate();
  const [more, setMore] = useState(false);
  const [report, setReport] = useState(false);
  const [busy, setBusy] = useState(false);
  const [rel, setRel] = useState(p.relationship);
  useEffect(() => setRel(p.relationship), [p.relationship]);
  const hasCloud = !!useSession((s) => s.cloudUser);
  const shareLink = async () => {
    const url = `${location.origin}/u/${p.user.username}`;
    try {
      await navigator.clipboard.writeText(url);
      toast("Profile link copied");
    } catch {
      window.prompt("Copy this link:", url);
    }
  };
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      await fn();
      if (ok) toast(ok);
      onChange();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };

  if (rel.self)
    return (
      <div className="flex gap-2">
        <Button variant="subtle" onClick={onEdit}><Pencil className="h-4 w-4" /> Edit profile</Button>
        <Button variant="subtle" size="icon" aria-label="Share profile" onClick={() => void shareLink()}><Link2 className="h-4 w-4" /></Button>
      </div>
    );

  if (rel.blocked_by_me)
    return <Button variant="subtle" loading={busy} onClick={() => void run(() => socialApi.block(p.user.id, false), "Unblocked")}>Unblock</Button>;

  return (
    <div className="flex flex-wrap justify-end gap-2">
      {p.can.follow || rel.following || rel.follow_pending ? (
        <Button
          variant={rel.following || rel.follow_pending ? "subtle" : "primary"}
          loading={busy}
          onClick={async () => {
            // optimistic follow with rollback
            const prev = rel;
            const on = !(rel.following || rel.follow_pending);
            setRel({ ...rel, following: on, follow_pending: false });
            try {
              const r = await socialApi.follow(p.user.id, on);
              setRel({ ...rel, following: on && r.status === "active", follow_pending: on && r.status === "pending" });
              if (r.status === "pending") toast("Follow request sent");
              onChange();
            } catch (e) {
              setRel(prev);
              toast(errorText(e), "error");
            }
          }}
        >
          {rel.following ? "Following" : rel.follow_pending ? "Requested" : "Follow"}
        </Button>
      ) : null}
      {rel.friends ? (
        <Button variant="subtle" loading={busy} onClick={() => confirm("Remove friend?") && void run(() => socialApi.unfriend(p.user.id), "Friend removed")}>
          <UserMinus className="h-4 w-4" /> Friends
        </Button>
      ) : rel.friend_request_received ? (
        <Button loading={busy} onClick={() => void run(() => socialApi.friendRequestAction(rel.friend_request_received!, "accept"), "You're now friends")}>
          <UserPlus className="h-4 w-4" /> Accept
        </Button>
      ) : rel.friend_request_sent ? (
        <Button variant="subtle" loading={busy} onClick={() => void run(() => socialApi.friendRequestAction(rel.friend_request_sent!, "cancel"), "Request cancelled")}>Cancel request</Button>
      ) : p.can.friend_request ? (
        <Button variant="subtle" loading={busy} onClick={() => void run(() => socialApi.friendRequest(p.user.id), "Friend request sent")}>
          <UserPlus className="h-4 w-4" /> Add friend
        </Button>
      ) : null}
      {p.can.message && hasCloud && (
        <Button variant="subtle" size="icon" aria-label="Message" onClick={() => void startDirect(p.user as UserBrief & { display_name: string }, "CLOUD").then((id) => nav(`/c/${id}`)).catch((e) => toast(errorText(e), "error"))}>
          <MessageCircle className="h-4 w-4" />
        </Button>
      )}
      <div className="relative">
        <Button variant="subtle" size="icon" aria-label="More profile actions" onClick={() => setMore((m) => !m)}><MoreHorizontal className="h-4 w-4" /></Button>
        {more && (
          <div role="menu" className="absolute right-0 top-12 z-30 w-52 overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-xl">
            <button role="menuitem" onClick={() => (void shareLink(), setMore(false))} className="flex h-11 w-full items-center gap-3 px-4 text-sm hover:bg-elevated"><Link2 className="h-4 w-4" /> Share profile</button>
            <button role="menuitem" onClick={() => setReport(true)} className="flex h-11 w-full items-center gap-3 px-4 text-sm hover:bg-elevated"><Flag className="h-4 w-4" /> Report</button>
            <button
              role="menuitem"
              onClick={() => {
                setMore(false);
                if (confirm(`Block ${p.user.display_name}? This removes follows and friendship both ways.`)) void run(() => socialApi.block(p.user.id, true), "Blocked");
              }}
              className="flex h-11 w-full items-center gap-3 px-4 text-sm text-danger hover:bg-elevated"
            >
              <Ban className="h-4 w-4" /> Block
            </button>
          </div>
        )}
      </div>
      {report && <ReportDialog targetType="user" targetId={p.user.id} onClose={() => (setReport(false), setMore(false))} />}
    </div>
  );
}

function UserListDialog({ userId, list, onClose }: { userId: string; list: "followers" | "following" | "friends"; onClose: () => void }) {
  const data = useInfinite((c) => socialApi.userList(userId, list, c), [userId, list]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={list} className="flex max-h-[80vh] w-full flex-col rounded-t-2xl border border-line bg-surface sm:max-w-md sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center border-b border-line p-3">
          <h2 className="flex-1 font-semibold capitalize">{list}</h2>
          <button aria-label="Close" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-elevated"><X className="h-5 w-5" /></button>
        </div>
        <ul className="flex-1 overflow-y-auto p-2">
          {data.items.map((u) => (
            <li key={u.id}>
              <Link to={`/u/${u.username}`} onClick={onClose} className="flex min-h-14 items-center gap-3 rounded-xl px-2 hover:bg-elevated">
                <UserAvatar user={u} size={40} />
                <div className="min-w-0"><div className="truncate font-medium">{u.display_name}</div><div className="text-xs text-muted">@{u.username}</div></div>
              </Link>
            </li>
          ))}
          {data.state === "loading" && <Spinner />}
          {data.state === "error" && <ErrorState message={data.error ?? ""} onRetry={data.retry} />}
          {data.state !== "loading" && !data.items.length && data.state !== "error" && <p className="p-4 text-center text-sm text-muted">Nobody here yet.</p>}
          <div ref={data.sentinel} />
        </ul>
      </div>
    </div>
  );
}
