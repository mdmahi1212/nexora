import { useState } from "react";
import { Download, FileText, Loader2, ShieldCheck } from "lucide-react";
import { cx } from "@/components/ui";
import { downloadFile } from "@/network/fileTransfer";
import { errorText } from "@/lib/http";

export interface FileMeta {
  source: "LOCAL" | "CLOUD";
  transfer_id?: string;
  attachment_id?: string;
  name: string;
  size: number;
  mime?: string;
  sha256?: string;
}

export function formatSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

export function FileAttachment({ meta, mine }: { meta: FileMeta; mine: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="flex min-w-[220px] items-center gap-3 py-1">
      <div className={cx("flex h-11 w-11 shrink-0 items-center justify-center rounded-xl", mine ? "bg-white/15" : "bg-bg")}>
        <FileText className="h-5 w-5" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{meta.name}</div>
        <div className={cx("flex items-center gap-1 text-[11px]", mine ? "text-white/70" : "text-muted")}>
          {formatSize(meta.size)} · {meta.source === "LOCAL" ? "LAN (TCP)" : "cloud"}
          {meta.sha256 && (
            <span className="inline-flex items-center gap-0.5" title={`SHA-256 ${meta.sha256}`}>
              · <ShieldCheck className="h-3 w-3" /> {meta.sha256.slice(0, 8)}
            </span>
          )}
        </div>
        {err && <div className="text-[11px] text-danger">{err}</div>}
      </div>
      <button
        aria-label={`Download ${meta.name}`}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setErr(null);
          try {
            await downloadFile(meta);
          } catch (e) {
            setErr(errorText(e));
          } finally {
            setBusy(false);
          }
        }}
        className={cx("flex h-11 w-11 shrink-0 items-center justify-center rounded-full", mine ? "hover:bg-white/15" : "hover:bg-bg")}
      >
        {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Download className="h-5 w-5" />}
      </button>
    </div>
  );
}
