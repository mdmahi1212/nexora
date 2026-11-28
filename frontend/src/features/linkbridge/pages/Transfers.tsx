import { useEffect, useState, type DragEvent } from "react";
import { Button, cx } from "@/components/ui";
import { lbApi } from "../services/api";
import { useLb } from "../stores/connections";
import type { LbTransfer } from "../types";

const fmt = (n: number) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${(n / 1024).toFixed(1)} KB` : n < 1 << 30 ? `${(n / (1 << 20)).toFixed(1)} MB` : `${(n / (1 << 30)).toFixed(2)} GB`);
const LIVE = ["offered", "queued", "active", "paused", "interrupted"];

/** Walk a dropped folder (webkitGetAsEntry) keeping relative paths. */
async function entries(e: DragEvent): Promise<{ file: File; path: string }[]> {
  const out: { file: File; path: string }[] = [];
  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (entry.isFile) {
      out.push({ file: await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej)), path: prefix + entry.name });
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      let batch: FileSystemEntry[];
      do {
        batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        for (const c of batch) await walk(c, `${prefix}${entry.name}/`);
      } while (batch.length);
    }
  };
  for (const it of [...e.dataTransfer.items]) {
    const en = it.webkitGetAsEntry?.();
    if (en) await walk(en, "");
  }
  return out;
}

export default function Transfers() {
  const { peers } = useLb();
  const trusted = peers.filter((p) => p.trusted);
  const name = (id: string) => peers.find((p) => p.device_id === id)?.name || id.slice(0, 8);
  const [rows, setRows] = useState<LbTransfer[]>([]);
  const [tab, setTab] = useState<"incoming" | "outgoing" | "history">("incoming");
  const [to, setTo] = useState("");
  const [path, setPath] = useState("");
  const [dest, setDest] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = () => void lbApi.transfers().then(setRows);
  useEffect(() => {
    load();
    const t = setInterval(load, 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!to && trusted[0]) setTo(trusted[0].device_id);
  }, [trusted, to]);

  const sendStaged = async (files: { file: File; path: string }[]) => {
    if (!to || !files.length) return;
    setBusy(true);
    setMsg(null);
    try {
      const batch = await lbApi.stage(files);
      await lbApi.sendFiles(to, { staged: batch });
      setTab("outgoing");
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const shown = rows.filter((r) => (tab === "history" ? !LIVE.includes(r.state) : r.direction === (tab === "incoming" ? "in" : "out") && LIVE.includes(r.state)));
  const offered = rows.filter((r) => r.direction === "in" && r.state === "offered");

  return (
    <div className="space-y-4" data-testid="lb-transfers">
      <h1 className="text-lg font-bold">File Transfer</h1>
      {offered.length > 0 && (
        <div className="rounded-2xl border border-warn/40 bg-warn/10 p-4">
          <div className="mb-2 text-sm"><b>{name(offered[0].peer_id)}</b> wants to send {offered.length} file(s), {fmt(offered.reduce((a, r) => a + r.size, 0))}:</div>
          <ul className="mb-2 max-h-28 overflow-y-auto text-xs text-muted">{offered.map((r) => <li key={r.id}>{r.rel_path} · {fmt(r.size)}</li>)}</ul>
          <input aria-label="Save to folder" placeholder="Save to (default: LinkBridge received folder)" value={dest} onChange={(e) => setDest(e.target.value)} className="mb-2 h-9 w-full rounded-lg border border-line bg-elevated px-2 text-sm" />
          <div className="flex gap-2">
            <Button onClick={() => void lbApi.accept(offered.map((r) => r.id), dest || undefined).then((r) => (Object.keys(r.errors).length ? setMsg(Object.values(r.errors)[0]) : null, load()))}>Accept</Button>
            <Button variant="danger" onClick={() => void lbApi.reject(offered.map((r) => r.id)).then(load)}>Reject</Button>
          </div>
        </div>
      )}
      <div
        onDragOver={(e) => (e.preventDefault(), setOver(true))}
        onDragLeave={() => setOver(false)}
        onDrop={async (e) => (e.preventDefault(), setOver(false), await sendStaged(await entries(e)))}
        className={cx("rounded-2xl border-2 border-dashed p-4", over ? "border-primary bg-primary/10" : "border-line")}
      >
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>Send to</span>
          <select aria-label="Send to device" value={to} onChange={(e) => setTo(e.target.value)} className="h-9 rounded-lg border border-line bg-elevated px-2">
            {trusted.map((p) => <option key={p.device_id} value={p.device_id}>{p.name}</option>)}
          </select>
          <label className="cursor-pointer rounded-lg bg-elevated px-3 py-2">Files…<input type="file" multiple hidden onChange={(e) => void sendStaged([...(e.target.files || [])].map((f) => ({ file: f, path: f.name })))} /></label>
          <label className="cursor-pointer rounded-lg bg-elevated px-3 py-2">Folder…<input type="file" hidden {...{ webkitdirectory: "" }} onChange={(e) => void sendStaged([...(e.target.files || [])].map((f) => ({ file: f, path: f.webkitRelativePath || f.name })))} /></label>
          {busy && <span className="text-muted">Uploading to the gateway…</span>}
        </div>
        <p className="mt-2 text-xs text-muted">…or drop files and folders here. {!trusted.length && "Pair a device first."}</p>
        <form className="mt-2 flex gap-2" onSubmit={(e) => (e.preventDefault(), void lbApi.sendFiles(to, { paths: [path] }).then(() => (setPath(""), setTab("outgoing"))).catch((er) => setMsg(er.message)))}>
          <input aria-label="Path on this computer" placeholder="Or a file/folder path on this computer (e.g. C:\Users\me\Documents\project)" value={path} onChange={(e) => setPath(e.target.value)} className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-elevated px-2 text-sm" />
          <Button className="h-9" disabled={!path || !to}>Send</Button>
        </form>
      </div>
      {msg && <div role="alert" className="rounded-xl bg-danger/15 px-3 py-2 text-sm text-danger">{msg}</div>}
      <div className="flex gap-1">
        {(["incoming", "outgoing", "history"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)} className={cx("h-9 rounded-lg px-3 text-sm capitalize", tab === t ? "chip-active font-medium" : "text-muted")}>{t}</button>
        ))}
      </div>
      <ul className="space-y-2">
        {shown.map((r) => {
          const pct = r.size ? Math.round((100 * r.bytes_done) / r.size) : r.state === "completed" ? 100 : 0;
          return (
            <li key={r.id} className="rounded-xl border border-line bg-surface p-3 text-sm" data-testid="lb-transfer">
              <div className="flex items-center gap-2">
                <span className="truncate font-medium">{r.rel_path}</span>
                <span className="text-xs text-muted">{r.direction === "in" ? "from" : "to"} {name(r.peer_id)}</span>
                <span className={cx("ml-auto rounded px-1.5 text-[11px] font-semibold", r.state === "completed" ? "bg-secondary/15 text-secondary" : r.state === "failed" ? "bg-danger/15 text-danger" : "bg-elevated text-muted")}>{r.state}</span>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded bg-elevated"><div className="h-full bg-primary" style={{ width: `${pct}%` }} /></div>
              <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
                {fmt(r.bytes_done)} / {fmt(r.size)} · {pct}%
                {r.state === "active" && r.speed_bps > 0 && ` · ${fmt(r.speed_bps)}/s · ETA ${r.eta_s ?? "?"} s`}
                {r.error && <span className="text-danger">· {r.error}</span>}
                {r.dest_path && r.state === "completed" && <span className="break-all">· {r.dest_path}</span>}
                <span className="ml-auto flex gap-1">
                  {["active", "queued"].includes(r.state) && <Button variant="subtle" className="h-8" onClick={() => void lbApi.transferAction(r.id, "pause").then(load)}>Pause</Button>}
                  {["paused", "interrupted"].includes(r.state) && <Button variant="subtle" className="h-8" onClick={() => void lbApi.transferAction(r.id, "resume").then(load)}>Resume</Button>}
                  {r.state === "failed" && <Button variant="subtle" className="h-8" onClick={() => void lbApi.transferAction(r.id, "retry").then(load)}>Retry</Button>}
                  {LIVE.includes(r.state) && r.state !== "offered" && <Button variant="ghost" className="h-8" onClick={() => void lbApi.transferAction(r.id, "cancel").then(load)}>Cancel</Button>}
                </span>
              </div>
            </li>
          );
        })}
        {shown.length === 0 && <li className="text-sm text-muted">Nothing here.</li>}
      </ul>
    </div>
  );
}
