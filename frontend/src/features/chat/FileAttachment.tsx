import { useEffect, useState } from "react";
import { Download, FileText, Loader2, ShieldCheck } from "lucide-react";
import { cx } from "@/components/ui";
import { downloadFile, fetchFileBlob } from "@/network/fileTransfer";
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

function InlineMedia({ meta }: { meta: FileMeta }) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let u: string | null = null;
    void fetchFileBlob(meta).then((b) => setUrl((u = URL.createObjectURL(b)))).catch(() => setErr(true));
    return () => void (u && URL.revokeObjectURL(u));
  }, [meta.transfer_id, meta.attachment_id]);
  if (err) return null;
  if (!url) return <div className="h-10 animate-pulse rounded-xl bg-black/10" />;
  const m = meta.mime || "";
  if (m.startsWith("image/")) return <img src={url} alt={meta.name} className="max-h-72 rounded-xl object-cover" />;
  if (m.startsWith("audio/")) return <audio src={url} controls className="h-10 w-64 max-w-full" />;
  if (m.startsWith("video/")) return <video src={url} controls playsInline className="max-h-72 rounded-xl" />;
  return null;
}

export function FileAttachment({ meta, mine }: { meta: FileMeta; mine: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const inline = /^(image|audio|video)\//.test(meta.mime || "") && meta.size < 25 * 1024 * 1024;
  const voice = (meta.name || "").startsWith("voice-note");
  if (voice) return <div className="py-1"><InlineMedia meta={meta} /><div className="text-[11px] opacity-70">🎙️ Voice note · {meta.source === "LOCAL" ? "LAN" : "cloud"}</div></div>;
  return (
    <>
    {inline && <div className="pb-1"><InlineMedia meta={meta} /></div>}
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
    </>
  );
}
