import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Ban, Check, Clock, Copy, Globe2, Hash, Lock, LogOut, Megaphone, MessageCircle, Pin, ShieldAlert, Trash2, Users, X } from "lucide-react";
import { Button, EmptyState, ErrorState, Spinner, cx } from "@/components/ui";
import { HttpError, errorText } from "@/lib/http";
import { abs, socialApi, type Community } from "@/services/social/api";
import { ListFooter, PostSkeleton, UserAvatar, relTime, useInfinite } from "../common/bits";
import { toast } from "../common/toast";
import { PostCard } from "../posts/PostCard";
import { PostComposer } from "../posts/PostComposer";

type C = Community & { join_request_pending: boolean; banned: boolean };
type Tab = "feed" | "channels" | "members" | "files" | "about" | "moderation";

export default function CommunityPage() {
  const { slug = "" } = useParams();
  const [c, setC] = useState<C | null>(null);
  const [err, setErr] = useState<{ nf: boolean; t: string } | null>(null);
  const [tab, setTab] = useState<Tab>("feed");
  const load = useCallback(() => {
    setErr(null);
    socialApi.community(slug).then((r) => setC(r.community)).catch((e) => setErr({ nf: e instanceof HttpError && e.status === 404, t: errorText(e) }));
  }, [slug]);
  useEffect(load, [load]);

  if (err?.nf) return <div className="p-6"><EmptyState icon={<Users className="h-6 w-6" />} title="Community not found" body="It may be private, deleted, or the link is wrong." action={<Link to="/communities" className="text-sm text-primary">All communities</Link>} /></div>;
  if (err) return <div className="p-4"><ErrorState message={err.t} onRetry={load} /></div>;
  if (!c) return <Spinner label="Loading community…" />;

  const tabs: Tab[] = c.can.view_content ? ["feed", "channels", "members", "files", "about"] : ["about"];
  if (c.can.moderate) tabs.push("moderation");
  const current = tabs.includes(tab) ? tab : tabs[0];

  return (
    <div className="mx-auto w-full max-w-[760px] pb-10">
      <div className="h-36 overflow-hidden bg-gradient-to-br from-primary/40 to-secondary/30 sm:h-44 sm:rounded-b-2xl">
        {c.cover_url && <img src={abs(c.cover_url)!} alt="" className="h-full w-full object-cover" />}
      </div>
      <div className="px-4 pt-3">
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="flex items-center gap-2 text-xl font-bold">{c.name} {c.visibility === "private" ? <Lock className="h-4 w-4 text-muted" /> : <Globe2 className="h-4 w-4 text-muted" />}</h1>
            <p className="text-sm text-muted">{c.member_count} member{c.member_count === 1 ? "" : "s"} · {c.visibility} · {c.join_policy === "open" ? "anyone can join" : c.join_policy === "request" ? "approval required" : "invite only"}</p>
          </div>
          <JoinControl c={c} onChange={load} />
        </div>
        {c.membership?.suspended_until && c.membership.suspended_until > Date.now() && (
          <p className="mt-2 flex items-center gap-2 rounded-xl bg-warn/10 px-3 py-2 text-sm text-warn"><Clock className="h-4 w-4" /> You're suspended until {new Date(c.membership.suspended_until).toLocaleString()}.</p>
        )}
      </div>
      <div role="tablist" className="mt-3 flex overflow-x-auto border-b border-line px-2">
        {tabs.map((t) => (
          <button key={t} role="tab" aria-selected={current === t} onClick={() => setTab(t)} className={cx("h-12 shrink-0 px-4 text-sm font-semibold capitalize", current === t ? "text-text shadow-[inset_0_-2px_0_#D0683A]" : "text-muted hover:text-text")}>
            {t}
          </button>
        ))}
      </div>
      <div className="px-3 pt-3 sm:px-4">
        {current === "feed" && <Feed c={c} />}
        {current === "channels" && <Channels c={c} />}
        {current === "members" && <Members c={c} />}
        {current === "files" && <Files c={c} />}
        {current === "about" && <About c={c} />}
        {current === "moderation" && <Moderation c={c} />}
      </div>
    </div>
  );
}

function JoinControl({ c, onChange }: { c: C; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState<string | null>(null);
  const nav = useNavigate();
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
  if (c.banned) return <span className="rounded-full bg-danger/15 px-3 py-1 text-sm text-danger">You're banned here</span>;
  if (!c.membership) {
    if (c.join_request_pending) return <Button variant="subtle" disabled>Request pending</Button>;
    if (c.join_policy === "invite") return <span className="text-sm text-muted">Invite only</span>;
    return <Button loading={busy} onClick={() => void run(() => socialApi.joinCommunity(c.id), c.join_policy === "request" ? "Join request sent" : "Joined")}>{c.join_policy === "request" ? "Request to join" : "Join"}</Button>;
  }
  return (
    <div className="flex flex-wrap gap-2">
      {c.can.invite && (
        <Button
          variant="subtle"
          loading={busy}
          onClick={async () => {
            try {
              const r = await socialApi.createInvite(c.id, 5, 72);
              const url = `${location.origin}${r.path}`;
              setInvite(url);
              await navigator.clipboard.writeText(url).then(() => toast("Invite link copied (5 uses, 72 h)")).catch(() => {});
            } catch (e) {
              toast(errorText(e), "error");
            }
          }}
        >
          <Copy className="h-4 w-4" /> Invite
        </Button>
      )}
      {c.membership.role !== "owner" && (
        <Button variant="ghost" loading={busy} onClick={() => confirm("Leave this community?") && void run(() => socialApi.leaveCommunity(c.id), "Left community").then(() => nav("/communities"))}>
          <LogOut className="h-4 w-4" /> Leave
        </Button>
      )}
      {invite && <input readOnly value={invite} onFocus={(e) => e.currentTarget.select()} aria-label="Invite link" className="h-11 w-full rounded-xl border border-line bg-bg px-3 text-xs" />}
    </div>
  );
}

function Feed({ c }: { c: C }) {
  const list = useInfinite((cur) => socialApi.communityPosts(c.id, cur), [c.id]);
  const [type, setType] = useState("discussion");
  return (
    <div className="space-y-3">
      {c.can.post && (
        <>
          <div className="flex flex-wrap gap-1">
            {["discussion", "question", "media", "resource", ...(c.can.announce ? ["announcement"] : [])].map((t) => (
              <button key={t} onClick={() => setType(t)} className={cx("h-8 rounded-full px-3 text-xs capitalize", type === t ? "bg-primary text-white" : "bg-elevated text-muted")}>
                {t === "announcement" && <Megaphone className="mr-1 inline h-3 w-3" />}{t}
              </button>
            ))}
          </div>
          <PostComposer communityId={c.id} postType={type} placeholder={type === "announcement" ? "Announcement to all members…" : `Start a ${type} in ${c.name}`} onPosted={(p) => list.setItems((xs) => [p, ...xs])} />
        </>
      )}
      {list.state === "loading" && <PostSkeleton />}
      {list.state !== "loading" && !list.items.length && list.state !== "error" && <EmptyState icon={<MessageCircle className="h-6 w-6" />} title="No posts yet" />}
      {list.items.map((p) => (
        <div key={p.id}>
          {p.post_type && p.post_type !== "discussion" && <span className="mb-1 inline-block rounded-full bg-elevated px-2 py-0.5 text-[11px] capitalize text-muted">{p.post_type}</span>}
          <PostCard post={p} onRemoved={(id) => list.setItems((xs) => xs.filter((x) => x.id !== id))} />
          {c.can.moderate && <ModBar cid={c.id} pid={p.id} pinned={p.pinned} locked={p.locked} onDone={list.reload} />}
        </div>
      ))}
      <div ref={list.sentinel} />
      <ListFooter state={list.state} error={list.error} onRetry={list.retry} empty={!list.items.length} />
    </div>
  );
}

function ModBar({ cid, pid, pinned, locked, onDone }: { cid: string; pid: string; pinned: boolean; locked: boolean; onDone: () => void }) {
  const act = async (a: "pin" | "unpin" | "lock" | "unlock" | "remove") => {
    if (a === "remove" && !confirm("Remove this post for everyone?")) return;
    try {
      await socialApi.modPost(cid, pid, a);
      toast(`Post ${a === "remove" ? "removed" : a + "ned"}`);
      onDone();
    } catch (e) {
      toast(errorText(e), "error");
    }
  };
  return (
    <div className="mt-1 flex gap-1 text-xs" aria-label="Moderator actions">
      <button onClick={() => void act(pinned ? "unpin" : "pin")} className="flex h-8 items-center gap-1 rounded-lg bg-elevated px-2"><Pin className="h-3 w-3" /> {pinned ? "Unpin" : "Pin"}</button>
      <button onClick={() => void act(locked ? "unlock" : "lock")} className="flex h-8 items-center gap-1 rounded-lg bg-elevated px-2"><Lock className="h-3 w-3" /> {locked ? "Unlock" : "Lock"}</button>
      <button onClick={() => void act("remove")} className="flex h-8 items-center gap-1 rounded-lg bg-danger/15 px-2 text-danger"><Trash2 className="h-3 w-3" /> Remove</button>
    </div>
  );
}

function Channels({ c }: { c: C }) {
  const nav = useNavigate();
  const [items, setItems] = useState<{ id: string; name: string; kind: string; mods_only_post: boolean }[] | null>(null);
  const load = () => void socialApi.communityChannels(c.id).then((r) => setItems(r.items)).catch((e) => toast(errorText(e), "error"));
  useEffect(load, [c.id]);
  if (!items) return <Spinner />;
  return (
    <div className="space-y-2">
      {items.map((ch) => (
        <button
          key={ch.id}
          disabled={!c.membership}
          onClick={async () => {
            try {
              const r = await socialApi.openChannel(c.id, ch.id);
              nav(`/c/${r.conversation_id}`);
            } catch (e) {
              toast(errorText(e), "error");
            }
          }}
          className="flex min-h-14 w-full items-center gap-3 rounded-2xl border border-line bg-surface px-4 text-left hover:border-primary disabled:opacity-60"
        >
          {ch.kind === "announcements" ? <Megaphone className="h-5 w-5 text-warn" /> : <Hash className="h-5 w-5 text-secondary" />}
          <span className="flex-1 font-medium">{ch.name}</span>
          <span className="text-xs capitalize text-muted">{ch.kind}{ch.mods_only_post ? " · mods post" : ""}</span>
        </button>
      ))}
      {!c.membership && <p className="text-sm text-muted">Join the community to open its channels.</p>}
      {c.can.manage_channels && (
        <form
          className="flex gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            try {
              await socialApi.createChannel(c.id, String(f.get("name")), String(f.get("kind")));
              (e.target as HTMLFormElement).reset();
              load();
            } catch (x) {
              toast(errorText(x), "error");
            }
          }}
        >
          <input name="name" required pattern="[\p{L}\p{N}\-]{1,30}" placeholder="new-channel" aria-label="Channel name" className="h-11 flex-1 rounded-xl border border-line bg-bg px-3 text-sm" />
          <select name="kind" aria-label="Channel type" className="h-11 rounded-xl border border-line bg-bg px-2 text-sm">
            {["custom", "questions", "media", "resources", "announcements"].map((k) => <option key={k}>{k}</option>)}
          </select>
          <Button type="submit">Add</Button>
        </form>
      )}
      <p className="text-xs text-muted">Channel chat uses NEXORA's realtime messaging. Mods-only posting in announcement channels is shown as a label; the hard rule is enforced on announcement posts in the feed.</p>
    </div>
  );
}

function Members({ c }: { c: C }) {
  const list = useInfinite((cur) => socialApi.communityMembers(c.id, cur), [c.id]);
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast(ok);
      list.reload();
    } catch (e) {
      toast(errorText(e), "error");
    }
  };
  const RANK: Record<string, number> = { owner: 4, admin: 3, moderator: 2, member: 1 };
  const myRank = RANK[c.membership?.role ?? "member"] ?? 0;
  return (
    <ul className="space-y-1">
      {list.items.map((m) => (
        <li key={m.user.id} className="flex min-h-14 flex-wrap items-center gap-3 rounded-xl px-2">
          <UserAvatar user={m.user} size={40} />
          <Link to={`/u/${m.user.username}`} className="min-w-0 flex-1">
            <span className="block truncate font-medium">{m.user.display_name}</span>
            <span className="block text-xs capitalize text-muted">{m.role}{m.suspended_until && m.suspended_until > Date.now() ? ` · suspended until ${new Date(m.suspended_until).toLocaleString()}` : ""}</span>
          </Link>
          {c.can.moderate && RANK[m.role] < myRank && (
            <div className="flex gap-1">
              {c.can.manage_roles && (
                <select aria-label={`Role for ${m.user.display_name}`} value={m.role} onChange={(e) => void act(() => socialApi.setRole(c.id, m.user.id, e.target.value as never), "Role updated")} className="h-9 rounded-lg border border-line bg-bg px-1 text-xs">
                  {(c.membership?.role === "owner" ? ["admin", "moderator", "member"] : ["moderator", "member"]).map((r) => <option key={r}>{r}</option>)}
                </select>
              )}
              <button title="Suspend 24 h" aria-label="Suspend 24 hours" onClick={() => void act(() => socialApi.memberAction(c.id, m.user.id, "suspend", 24), "Suspended for 24 h")} className="flex h-9 w-9 items-center justify-center rounded-lg bg-elevated"><Clock className="h-4 w-4" /></button>
              {c.can.ban && <button title="Ban" aria-label="Ban" onClick={() => confirm(`Ban ${m.user.display_name}?`) && void act(() => socialApi.memberAction(c.id, m.user.id, "ban"), "Banned")} className="flex h-9 w-9 items-center justify-center rounded-lg bg-danger/15 text-danger"><Ban className="h-4 w-4" /></button>}
            </div>
          )}
        </li>
      ))}
      {list.state === "loading" && <Spinner />}
      <div ref={list.sentinel} />
      <ListFooter state={list.state} error={list.error} onRetry={list.retry} empty={!list.items.length} />
    </ul>
  );
}

function Files({ c }: { c: C }) {
  const [items, setItems] = useState<{ id: string; post_id: string; thumb_url: string }[] | null>(null);
  useEffect(() => void socialApi.communityFiles(c.id).then((r) => setItems(r.items)).catch(() => setItems([])), [c.id]);
  if (!items) return <Spinner />;
  if (!items.length) return <EmptyState icon={<Hash className="h-6 w-6" />} title="No files shared yet" body="Images posted in this community show up here." />;
  return (
    <div className="grid grid-cols-3 gap-1">
      {items.map((f) => (
        <Link key={f.id} to={`/post/${f.post_id}`} className="aspect-square overflow-hidden rounded-lg bg-elevated">
          <img src={abs(f.thumb_url)!} alt="" loading="lazy" className="h-full w-full object-cover" />
        </Link>
      ))}
    </div>
  );
}

function About({ c }: { c: C }) {
  return (
    <div className="space-y-3 rounded-2xl border border-line bg-surface p-4 text-sm">
      <p className="whitespace-pre-wrap">{c.description || "No description."}</p>
      <div>
        <h3 className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted">Rules</h3>
        {c.rules.length ? <ol className="list-decimal space-y-1 pl-5">{c.rules.map((r, i) => <li key={i}>{r}</li>)}</ol> : <p className="text-muted">No rules yet.</p>}
      </div>
      <p className="text-xs text-muted">Created {relTime(c.created_at)} · {c.visibility === "private" ? "Only members can see posts, members and files." : "Anyone can see posts."}</p>
    </div>
  );
}

function Moderation({ c }: { c: C }) {
  const [reqs, setReqs] = useState<{ id: string; user: { id: string; display_name: string; username: string; avatar_url: string | null; verified: boolean }; message: string | null }[] | null>(null);
  const [reports, setReports] = useState<{ id: string; target_type: string; target_id: string; reason: string; details: string | null; status: string; created_at: number }[] | null>(null);
  const load = () => {
    if (c.can.approve_joins) void socialApi.joinRequests(c.id).then((r) => setReqs(r.items)).catch(() => setReqs([]));
    void socialApi.communityReports(c.id).then((r) => setReports(r.items)).catch(() => setReports([]));
  };
  useEffect(load, [c.id]);
  const act = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      load();
    } catch (e) {
      toast(errorText(e), "error");
    }
  };
  return (
    <div className="space-y-4">
      <section>
        <h2 className="mb-2 text-sm font-semibold">Join requests</h2>
        {!reqs ? <Spinner /> : !reqs.length ? <p className="text-sm text-muted">No pending requests.</p> : (
          <ul className="space-y-1">
            {reqs.map((r) => (
              <li key={r.id} className="flex min-h-14 items-center gap-3 rounded-xl border border-line bg-surface px-3">
                <UserAvatar user={r.user} size={36} />
                <div className="min-w-0 flex-1"><div className="truncate text-sm font-medium">{r.user.display_name}</div>{r.message && <div className="truncate text-xs text-muted">“{r.message}”</div>}</div>
                <button aria-label="Approve" onClick={() => void act(() => socialApi.joinRequestAction(c.id, r.id, "approve"))} className="flex h-10 w-10 items-center justify-center rounded-lg bg-secondary/15 text-secondary"><Check className="h-4 w-4" /></button>
                <button aria-label="Deny" onClick={() => void act(() => socialApi.joinRequestAction(c.id, r.id, "deny"))} className="flex h-10 w-10 items-center justify-center rounded-lg bg-elevated"><X className="h-4 w-4" /></button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold"><ShieldAlert className="h-4 w-4 text-warn" /> Reports queue</h2>
        <p className="mb-2 text-xs text-muted">Reports never act automatically. Review and decide.</p>
        {!reports ? <Spinner /> : !reports.length ? <p className="text-sm text-muted">No open reports.</p> : (
          <ul className="space-y-2">
            {reports.map((r) => (
              <li key={r.id} className="rounded-xl border border-line bg-surface p-3 text-sm">
                <div className="flex items-center gap-2">
                  <span className="rounded-full bg-elevated px-2 py-0.5 text-xs">{r.reason}</span>
                  <span className="text-muted">{r.target_type}</span>
                  <span className="ml-auto text-xs text-muted">{relTime(r.created_at)}</span>
                </div>
                {r.details && <p className="mt-1 text-muted">“{r.details}”</p>}
                <div className="mt-2 flex flex-wrap gap-2">
                  {r.target_type === "post" && <Link to={`/post/${r.target_id}`} className="flex h-9 items-center rounded-lg bg-elevated px-3 text-xs">Open post</Link>}
                  {r.target_type === "post" && <button onClick={() => void act(async () => { await socialApi.modPost(c.id, r.target_id, "remove"); })} className="h-9 rounded-lg bg-danger/15 px-3 text-xs text-danger">Remove post</button>}
                  <button onClick={() => void act(() => socialApi.resolveReport(c.id, r.id, "dismissed"))} className="h-9 rounded-lg bg-elevated px-3 text-xs">Dismiss</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {c.can.edit && <Settings c={c} />}
    </div>
  );
}

function Settings({ c }: { c: C }) {
  return (
    <section className="rounded-2xl border border-line bg-surface p-4 text-sm">
      <h2 className="mb-2 font-semibold">Community settings</h2>
      <div className="grid gap-2 sm:grid-cols-2">
        <label>
          <span className="mb-1 block text-xs text-muted">Visibility</span>
          <select defaultValue={c.visibility} onChange={(e) => void socialApi.updateCommunity(c.id, { visibility: e.target.value }).then(() => toast("Saved")).catch((x) => toast(errorText(x), "error"))} className="h-10 w-full rounded-lg border border-line bg-bg px-2">
            <option value="public">Public</option>
            <option value="private">Private</option>
          </select>
        </label>
        <label>
          <span className="mb-1 block text-xs text-muted">Join policy</span>
          <select defaultValue={c.join_policy} onChange={(e) => void socialApi.updateCommunity(c.id, { join_policy: e.target.value }).then(() => toast("Saved")).catch((x) => toast(errorText(x), "error"))} className="h-10 w-full rounded-lg border border-line bg-bg px-2">
            <option value="open">Open</option>
            <option value="request">Request</option>
            <option value="invite">Invite only</option>
          </select>
        </label>
        <label className="flex min-h-10 items-center gap-2 sm:col-span-2">
          <input type="checkbox" defaultChecked={c.members_can_invite} onChange={(e) => void socialApi.updateCommunity(c.id, { members_can_invite: e.target.checked }).then(() => toast("Saved")).catch((x) => toast(errorText(x), "error"))} className="h-4 w-4 accent-[#D0683A]" />
          Members can create invite links
        </label>
      </div>
    </section>
  );
}
