import { useEffect, useState } from "react";
import { Button, Input, cx } from "@/components/ui";
import { lbApi } from "../services/api";
import { useLb } from "../stores/connections";
import type { SyncConflict, SyncFolder } from "../types";

export default function FolderSync() {
  const { peers } = useLb();
  const trusted = peers.filter((p) => p.trusted);
  const name = (id: string) => peers.find((p) => p.device_id === id)?.name || id.slice(0, 8);
  const [folders, setFolders] = useState<SyncFolder[]>([]);
  const [path, setPath] = useState("");
  const [peer, setPeer] = useState("");
  const [mode, setMode] = useState<"two-way" | "send-only">("two-way");
  const [open, setOpen] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [hist, setHist] = useState<{ path: string; versions: { file: string; size: number; saved: number }[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => void lbApi.syncFolders().then(setFolders);
  useEffect(() => {
    load();
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!peer && trusted[0]) setPeer(trusted[0].device_id);
  }, [trusted, peer]);
  useEffect(() => {
    if (open) void lbApi.conflicts(open).then(setConflicts);
  }, [open, folders]);
  const act = (p: Promise<unknown>) => void p.then(load).catch((e) => setErr((e as Error).message));

  return (
    <div className="space-y-4" data-testid="lb-sync">
      <h1 className="text-lg font-bold">Folder Sync</h1>
      <form className="flex flex-wrap items-end gap-2 rounded-2xl border border-line bg-surface p-4" onSubmit={(e) => (e.preventDefault(), setErr(null), act(lbApi.addSyncFolder(path, peer, mode).then(() => setPath(""))))}>
        <div className="min-w-64 flex-1"><Input label="Folder on this computer" placeholder="C:\Users\me\Documents\Shared" value={path} onChange={(e) => setPath(e.target.value)} /></div>
        <select aria-label="With device" value={peer} onChange={(e) => setPeer(e.target.value)} className="h-11 rounded-xl border border-line bg-elevated px-2 text-sm">
          {trusted.map((p) => <option key={p.device_id} value={p.device_id}>{p.name}</option>)}
        </select>
        <select aria-label="Mode" value={mode} onChange={(e) => setMode(e.target.value as "two-way" | "send-only")} className="h-11 rounded-xl border border-line bg-elevated px-2 text-sm">
          <option value="two-way">Two-way</option>
          <option value="send-only">Send only</option>
        </select>
        <Button type="submit" disabled={!path || !peer}>Sync this folder</Button>
      </form>
      {err && <div role="alert" className="rounded-xl bg-danger/15 px-3 py-2 text-sm text-danger">{err}</div>}
      <ul className="space-y-2">
        {folders.map((f) => (
          <li key={f.id} className="rounded-2xl border border-line bg-surface p-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <b className="break-all">{f.path}</b>
              <span className="text-xs text-muted">with {name(f.peer_id)} · {f.mode} · {f.files} files</span>
              <span className={cx("ml-auto rounded px-1.5 text-[11px] font-semibold", f.status.startsWith("error") ? "bg-danger/15 text-danger" : f.paused ? "bg-warn/15 text-warn" : "bg-elevated text-muted")}>{f.paused ? "paused" : f.status}</span>
              {f.conflicts > 0 && <span className="rounded bg-warn/15 px-1.5 text-[11px] font-semibold text-warn">{f.conflicts} conflict(s)</span>}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button variant="subtle" className="h-8" onClick={() => act(lbApi.syncAction(f.id, "sync-now"))}>Sync now</Button>
              <Button variant="subtle" className="h-8" onClick={() => act(lbApi.syncAction(f.id, f.paused ? "resume" : "pause"))}>{f.paused ? "Resume" : "Pause"}</Button>
              <Button variant="ghost" className="h-8" onClick={() => setOpen(open === f.id ? null : f.id)}>Conflicts & history</Button>
              <Button variant="ghost" className="h-8" onClick={() => confirm("Stop syncing this folder? Files stay where they are.") && act(lbApi.syncAction(f.id, "remove"))}>Stop syncing</Button>
            </div>
            {open === f.id && (
              <div className="mt-3 space-y-2 border-t border-line pt-3">
                {conflicts.length === 0 && <p className="text-xs text-muted">No open conflicts. Nothing is ever overwritten silently: both versions are kept.</p>}
                {conflicts.map((c) => (
                  <div key={c.id} className="rounded-xl bg-elevated p-2 text-xs">
                    <div><b>{c.rel_path}</b> was changed on both computers. {name(c.from_device)}'s copy was saved as <b>{c.conflict_path}</b>.</div>
                    <div className="mt-2 flex flex-wrap gap-1">
                      <Button variant="subtle" className="h-8" onClick={() => act(lbApi.resolve(c.id, "mine"))}>Keep mine</Button>
                      <Button variant="subtle" className="h-8" onClick={() => act(lbApi.resolve(c.id, "theirs"))}>Use theirs</Button>
                      <Button variant="ghost" className="h-8" onClick={() => act(lbApi.resolve(c.id, "both"))}>Keep both</Button>
                      <Button variant="ghost" className="h-8" onClick={() => void lbApi.history(f.id, c.rel_path).then((v) => setHist({ path: c.rel_path, versions: v }))}>History</Button>
                    </div>
                  </div>
                ))}
                {hist && (
                  <div className="text-xs">
                    <b>Previous versions of {hist.path}</b> (in .nexora/versions):
                    <ul>{hist.versions.map((v) => <li key={v.file} className="break-all text-muted">{new Date(v.saved * 1000).toLocaleString()} · {v.size} B · {v.file}</li>)}</ul>
                    {hist.versions.length === 0 && <span className="text-muted"> none yet</span>}
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
        {folders.length === 0 && <li className="text-sm text-muted">No synced folders yet.</li>}
      </ul>
    </div>
  );
}
