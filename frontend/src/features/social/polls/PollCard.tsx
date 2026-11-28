import { useEffect, useState } from "react";
import { Check, Lock } from "lucide-react";
import { Button, cx } from "@/components/ui";
import { errorText } from "@/lib/http";
import { richApi, type Poll } from "@/services/social/rich";
import { toast } from "../common/toast";

/** Bars with percentages, shown after voting or after the poll closes. */
export function PollCard({ pollId }: { pollId: string }) {
  const [p, setP] = useState<Poll | null>(null);
  const [pick, setPick] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => void richApi.poll(pollId).then((r) => (setP(r.poll), setPick(r.poll.my_votes))).catch(() => {}), [pollId]);
  if (!p) return <div className="mt-3 h-24 animate-pulse rounded-xl bg-elevated" />;
  const show = p.closed || p.my_votes.length > 0;
  const total = p.options.reduce((a, o) => a + (o.votes ?? 0), 0);
  return (
    <div className="mt-3 rounded-xl border border-line p-3" role="group" aria-label={`Poll: ${p.question}`}>
      <p className="font-semibold">{p.question}</p>
      <p className="mb-2 text-xs text-muted">
        {p.multi ? "Choose any" : "Choose one"} · {p.total_voters} voter{p.total_voters === 1 ? "" : "s"}
        {p.anonymous && <> · <Lock className="inline h-3 w-3" /> anonymous</>}
        {p.closes_at && <> · {p.closed ? "closed" : `closes ${new Date(p.closes_at).toLocaleString()}`}</>}
      </p>
      <div className="space-y-1.5">
        {p.options.map((o) => {
          const pct = show && total ? Math.round(((o.votes ?? 0) / total) * 100) : 0;
          const chosen = pick.includes(o.id);
          return (
            <button
              key={o.id}
              disabled={p.closed}
              aria-pressed={chosen}
              onClick={() => setPick(p.multi ? (chosen ? pick.filter((x) => x !== o.id) : [...pick, o.id]) : [o.id])}
              className={cx("relative flex min-h-11 w-full items-center overflow-hidden rounded-lg border px-3 text-left text-sm", chosen ? "border-primary" : "border-line")}
            >
              {show && <span className="absolute inset-y-0 left-0 bg-primary/20" style={{ width: `${pct}%` }} aria-hidden />}
              <span className="relative flex-1">{o.label}</span>
              {chosen && <Check className="relative mr-2 h-4 w-4 text-primary" />}
              {show && <span className="relative text-xs text-muted">{pct}% ({o.votes})</span>}
            </button>
          );
        })}
      </div>
      {!p.closed && (
        <Button
          variant="subtle"
          className="mt-2"
          disabled={!pick.length || busy}
          loading={busy}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await richApi.vote(p.id, pick);
              setP(r.poll);
            } catch (e) {
              toast(errorText(e), "error");
            } finally {
              setBusy(false);
            }
          }}
        >
          {p.my_votes.length ? "Change vote" : "Vote"}
        </Button>
      )}
    </div>
  );
}

export interface PollDraft {
  question: string;
  options: string[];
  multi: boolean;
  anonymous: boolean;
  closesInHours: number | null;
}

export function PollEditor({ value, onChange }: { value: PollDraft; onChange: (p: PollDraft | null) => void }) {
  const set = (p: Partial<PollDraft>) => onChange({ ...value, ...p });
  return (
    <div className="mt-3 space-y-2 rounded-xl border border-line p-3 text-sm">
      <input value={value.question} onChange={(e) => set({ question: e.target.value })} maxLength={300} placeholder="Ask a question" aria-label="Poll question" className="h-10 w-full rounded-lg bg-bg px-3 outline-none" />
      {value.options.map((o, i) => (
        <div key={i} className="flex gap-1">
          <input value={o} onChange={(e) => set({ options: value.options.map((x, k) => (k === i ? e.target.value : x)) })} maxLength={100} placeholder={`Option ${i + 1}`} aria-label={`Option ${i + 1}`} className="h-10 flex-1 rounded-lg bg-bg px-3 outline-none" />
          {value.options.length > 2 && <button type="button" aria-label="Remove option" onClick={() => set({ options: value.options.filter((_, k) => k !== i) })} className="h-10 w-10 rounded-lg bg-elevated">×</button>}
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        {value.options.length < 10 && <button type="button" onClick={() => set({ options: [...value.options, ""] })} className="text-primary">+ Add option</button>}
        <label className="flex items-center gap-1"><input type="checkbox" checked={value.multi} onChange={(e) => set({ multi: e.target.checked })} /> Multiple choice</label>
        <label className="flex items-center gap-1"><input type="checkbox" checked={value.anonymous} onChange={(e) => set({ anonymous: e.target.checked })} /> Anonymous</label>
        <select value={value.closesInHours ?? ""} onChange={(e) => set({ closesInHours: e.target.value ? Number(e.target.value) : null })} aria-label="Poll length" className="h-9 rounded-lg border border-line bg-bg px-2">
          <option value="">No end</option><option value="24">1 day</option><option value="72">3 days</option><option value="168">1 week</option>
        </select>
        <button type="button" onClick={() => onChange(null)} className="ml-auto text-danger">Remove poll</button>
      </div>
    </div>
  );
}
