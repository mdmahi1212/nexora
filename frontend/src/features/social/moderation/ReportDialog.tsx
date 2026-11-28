import { useState } from "react";
import { Flag, X } from "lucide-react";
import { Button } from "@/components/ui";
import { errorText } from "@/lib/http";
import { socialApi } from "@/services/social/api";
import { toast } from "../common/toast";

const REASONS = [
  ["spam", "Spam or scam"],
  ["harassment", "Harassment or bullying"],
  ["hate", "Hate speech"],
  ["violence", "Violence or threats"],
  ["nudity", "Nudity or sexual content"],
  ["misinformation", "False information"],
  ["other", "Something else"],
] as const;

/** Creates a report row. Nothing happens automatically — moderators review it. */
export function ReportDialog({ targetType, targetId, onClose }: { targetType: string; targetId: string; onClose: () => void }) {
  const [reason, setReason] = useState<string>("spam");
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <div className="fixed inset-0 z-[65] flex items-end justify-center bg-black/60 sm:items-center" onMouseDown={(e) => e.stopPropagation()} onClick={onClose}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Report"
        className="w-full rounded-t-2xl border border-line bg-surface p-4 sm:max-w-md sm:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await socialApi.report(targetType, targetId, reason, details || undefined);
            toast("Thanks — the report was sent to the moderators.");
            onClose();
          } catch (x) {
            toast(errorText(x), "error");
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="mb-3 flex items-center">
          <h2 className="flex flex-1 items-center gap-2 font-semibold"><Flag className="h-4 w-4 text-danger" /> Report</h2>
          <button type="button" aria-label="Close" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-elevated"><X className="h-5 w-5" /></button>
        </div>
        <fieldset className="space-y-1">
          <legend className="mb-2 text-sm text-muted">Why are you reporting this?</legend>
          {REASONS.map(([v, l]) => (
            <label key={v} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2 hover:bg-elevated">
              <input type="radio" name="reason" value={v} checked={reason === v} onChange={() => setReason(v)} className="accent-[#D0683A]" />
              <span className="text-sm">{l}</span>
            </label>
          ))}
        </fieldset>
        <textarea value={details} onChange={(e) => setDetails(e.target.value)} maxLength={1000} rows={2} placeholder="Details (optional)" aria-label="Report details" className="mt-2 w-full resize-none rounded-xl bg-bg p-3 text-sm outline-none focus:ring-1 focus:ring-primary" />
        <p className="mt-2 text-xs text-muted">Reports never remove content or ban anyone automatically. You can follow its status in Settings.</p>
        <Button type="submit" className="mt-3 w-full" loading={busy} variant="danger">Send report</Button>
      </form>
    </div>
  );
}
