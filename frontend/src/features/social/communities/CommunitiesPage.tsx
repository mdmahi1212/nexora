import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Globe2, Lock, Plus, Users, X } from "lucide-react";
import { Button, EmptyState, Input, Spinner, cx } from "@/components/ui";
import { errorText } from "@/lib/http";
import { abs, socialApi, type Community } from "@/services/social/api";
import { ListFooter, useInfinite } from "../common/bits";
import { toast } from "../common/toast";

export function CommunityCard({ c }: { c: Community }) {
  return (
    <Link to={`/communities/${c.slug}`} className="flex gap-3 rounded-2xl border border-line bg-surface p-3 transition-colors hover:border-primary">
      <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-gradient-to-br from-primary/50 to-secondary/40">
        {c.cover_url && <img src={abs(c.cover_url)!} alt="" loading="lazy" className="h-full w-full object-cover" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 font-semibold">
          <span className="truncate">{c.name}</span>
          {c.visibility === "private" ? <Lock className="h-3.5 w-3.5 text-muted" aria-label="private" /> : <Globe2 className="h-3.5 w-3.5 text-muted" aria-label="public" />}
        </div>
        <p className="line-clamp-1 text-sm text-muted">{c.description || "No description"}</p>
        <p className="text-xs text-muted">{c.member_count} member{c.member_count === 1 ? "" : "s"}{c.membership ? ` · ${c.membership.role}` : ""}</p>
      </div>
    </Link>
  );
}

export default function CommunitiesPage() {
  const [tab, setTab] = useState<"mine" | "discover">("mine");
  const [creating, setCreating] = useState(false);
  const list = useInfinite((c) => socialApi.communities(tab, c), [tab]);
  return (
    <div className="mx-auto w-full max-w-[680px] px-3 py-4 sm:px-4">
      <div className="mb-3 flex items-center gap-2">
        <h1 className="flex-1 text-xl font-bold">Communities</h1>
        <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" /> Create</Button>
      </div>
      <div role="tablist" className="mb-3 grid grid-cols-2 rounded-xl bg-surface p-1">
        {(["mine", "discover"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={cx("h-10 rounded-lg text-sm font-semibold", tab === t ? "bg-elevated" : "text-muted")}>
            {t === "mine" ? "Your communities" : "Browse public"}
          </button>
        ))}
      </div>
      {list.state === "loading" && <Spinner />}
      {list.state !== "loading" && !list.items.length && list.state !== "error" && (
        <EmptyState icon={<Users className="h-6 w-6" />} title={tab === "mine" ? "You haven't joined any communities" : "No public communities yet"} action={<Button onClick={() => setCreating(true)}>Create one</Button>} />
      )}
      <div className="space-y-2">{list.items.map((c) => <CommunityCard key={c.id} c={c} />)}</div>
      <div ref={list.sentinel} />
      <ListFooter state={list.state} error={list.error} onRetry={list.retry} empty={!list.items.length} />
      {creating && <CreateCommunityDialog onClose={() => setCreating(false)} />}
    </div>
  );
}

function CreateCommunityDialog({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"public" | "private">("public");
  const [join, setJoin] = useState<"open" | "request" | "invite">("open");
  const [rules, setRules] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await socialApi.createCommunity({ name: name.trim(), description, visibility, join_policy: join, rules: rules.split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 20) });
      toast("Community created");
      nav(`/communities/${r.community.slug}`);
    } catch (x) {
      toast(errorText(x), "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center" onClick={onClose}>
      <form role="dialog" aria-modal="true" aria-label="Create community" onSubmit={submit} onClick={(e) => e.stopPropagation()} className="max-h-[92vh] w-full overflow-y-auto rounded-t-2xl border border-line bg-surface p-4 sm:max-w-md sm:rounded-2xl">
        <div className="mb-3 flex items-center">
          <h2 className="flex-1 font-semibold">Create a community</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-elevated"><X className="h-5 w-5" /></button>
        </div>
        <div className="space-y-3">
          <Input label="Name" name="cname" value={name} onChange={(e) => setName(e.target.value)} required minLength={3} maxLength={60} />
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted">About</span>
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} rows={3} className="w-full resize-none rounded-xl border border-line bg-bg p-3 text-sm outline-none focus:border-primary" />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-sm">
              <span className="mb-1 block text-xs text-muted">Visibility</span>
              <select value={visibility} onChange={(e) => setVisibility(e.target.value as never)} className="h-11 w-full rounded-xl border border-line bg-bg px-2">
                <option value="public">Public</option>
                <option value="private">Private (members only)</option>
              </select>
            </label>
            <label className="text-sm">
              <span className="mb-1 block text-xs text-muted">Who can join</span>
              <select value={join} onChange={(e) => setJoin(e.target.value as never)} className="h-11 w-full rounded-xl border border-line bg-bg px-2">
                <option value="open">Anyone</option>
                <option value="request">Request + approval</option>
                <option value="invite">Invite link only</option>
              </select>
            </label>
          </div>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted">Rules (one per line)</span>
            <textarea value={rules} onChange={(e) => setRules(e.target.value)} rows={3} className="w-full resize-none rounded-xl border border-line bg-bg p-3 text-sm outline-none focus:border-primary" placeholder={"Be kind\nNo spam"} />
          </label>
          <Button type="submit" className="w-full" loading={busy}>Create</Button>
        </div>
      </form>
    </div>
  );
}
