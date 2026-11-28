import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Ban, Flag, Shield } from "lucide-react";
import { Spinner } from "@/components/ui";
import { errorText } from "@/lib/http";
import { socialApi } from "@/services/social/api";
import type { Privacy, PrivacyAudience, UserBrief } from "@/services/social/types";
import { UserAvatar } from "../common/bits";
import { toast } from "../common/toast";

const AUD: [PrivacyAudience, string][] = [
  ["everyone", "Everyone"],
  ["followers", "Followers"],
  ["friends", "Friends"],
  ["nobody", "Nobody"],
];

const FIELDS: [keyof Privacy, string][] = [
  ["profile_visibility", "Who can see my profile & posts tab"],
  ["who_can_follow", "Who can follow me without asking"],
  ["who_can_message", "Who can start a chat with me"],
  ["who_can_comment", "Who can comment on my posts"],
  ["who_can_friend_request", "Who can send me friend requests"],
];

const NOTIF: [string, string][] = [
  ["new_follower", "New followers"],
  ["friend_request", "Friend requests"],
  ["post_reaction", "Reactions to my posts"],
  ["comment", "Comments"],
  ["comment_reply", "Replies"],
  ["mention", "Mentions"],
  ["post_share", "Shares"],
  ["community_invite", "Community invites"],
  ["community_announcement", "Community announcements"],
];

/** Privacy settings (enforced in the Worker), notification preferences, blocked users, my reports. */
export default function SocialSettings() {
  const [p, setP] = useState<Privacy | null>(null);
  const [blocked, setBlocked] = useState<UserBrief[] | null>(null);
  const [reports, setReports] = useState<{ id: string; target_type: string; reason: string; status: string; created_at: number }[] | null>(null);
  useEffect(() => {
    socialApi.privacy().then((r) => setP(r.privacy)).catch((e) => toast(errorText(e), "error"));
    socialApi.blocked().then((r) => setBlocked(r.items)).catch(() => setBlocked([]));
    socialApi.myReports().then((r) => setReports(r.items)).catch(() => setReports([]));
  }, []);

  async function save(patch: Partial<Privacy>) {
    const prev = p;
    setP((x) => (x ? { ...x, ...patch } : x));
    try {
      setP((await socialApi.setPrivacy(patch)).privacy);
      toast("Privacy updated");
    } catch (e) {
      setP(prev);
      toast(errorText(e), "error");
    }
  }

  return (
    <>
      <section className="rounded-2xl border border-line bg-surface p-4">
        <h2 className="mb-3 flex items-center gap-2 font-semibold"><Shield className="h-4 w-4 text-secondary" /> Privacy</h2>
        {!p ? (
          <Spinner />
        ) : (
          <div className="space-y-2">
            {FIELDS.map(([k, label]) => (
              <label key={k} className="flex min-h-11 items-center justify-between gap-3 text-sm">
                <span>{label}</span>
                <select value={p[k] as string} onChange={(e) => void save({ [k]: e.target.value } as Partial<Privacy>)} className="h-9 rounded-lg border border-line bg-bg px-2 text-sm">
                  {AUD.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </label>
            ))}
            <label className="flex min-h-11 items-center justify-between gap-3 text-sm">
              <span>Default audience for new posts</span>
              <select value={p.default_post_audience} onChange={(e) => void save({ default_post_audience: e.target.value as Privacy["default_post_audience"] })} className="h-9 rounded-lg border border-line bg-bg px-2 text-sm">
                <option value="public">Public</option>
                <option value="followers">Followers</option>
                <option value="friends">Friends</option>
                <option value="close_friends">Close friends</option>
                <option value="only_me">Only me</option>
              </select>
            </label>
            <fieldset className="pt-2">
              <legend className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted">Notify me about</legend>
              <div className="grid gap-1 sm:grid-cols-2">
                {NOTIF.map(([k, l]) => (
                  <label key={k} className="flex min-h-10 items-center gap-2 text-sm">
                    <input type="checkbox" checked={p.notification_prefs[k] !== false} onChange={(e) => void save({ notification_prefs: { ...p.notification_prefs, [k]: e.target.checked } })} className="h-4 w-4 accent-[#D0683A]" />
                    {l}
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-line bg-surface p-4">
        <h2 className="mb-3 flex items-center gap-2 font-semibold"><Ban className="h-4 w-4 text-danger" /> Blocked accounts</h2>
        {!blocked ? (
          <Spinner />
        ) : blocked.length === 0 ? (
          <p className="text-sm text-muted">You haven't blocked anyone.</p>
        ) : (
          <ul className="space-y-1">
            {blocked.map((u) => (
              <li key={u.id} className="flex min-h-12 items-center gap-3">
                <UserAvatar user={u} size={32} />
                <span className="flex-1 text-sm">{u.display_name} <span className="text-muted">@{u.username}</span></span>
                <button
                  className="h-9 rounded-lg bg-elevated px-3 text-xs font-semibold"
                  onClick={async () => {
                    try {
                      await socialApi.block(u.id, false);
                      setBlocked((b) => b!.filter((x) => x.id !== u.id));
                      toast(`Unblocked @${u.username}`);
                    } catch (e) {
                      toast(errorText(e), "error");
                    }
                  }}
                >
                  Unblock
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-line bg-surface p-4">
        <h2 className="mb-3 flex items-center gap-2 font-semibold"><Flag className="h-4 w-4 text-warn" /> My reports</h2>
        {!reports ? (
          <Spinner />
        ) : reports.length === 0 ? (
          <p className="text-sm text-muted">No reports.</p>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {reports.map((r) => (
              <li key={r.id} className="flex min-h-11 items-center gap-2 py-1">
                <span className="flex-1">{r.target_type} · {r.reason}</span>
                <span className="rounded-full bg-elevated px-2 py-0.5 text-xs">{r.status}</span>
                <span className="text-xs text-muted">{new Date(r.created_at).toLocaleDateString()}</span>
              </li>
            ))}
          </ul>
        )}
        <Link to="/" className="mt-2 hidden" />
      </section>
    </>
  );
}
