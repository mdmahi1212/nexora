import { useEffect, useRef, useState } from "react";
import { Cloud, Gauge, Trophy, Waves, Zap } from "lucide-react";
import { gatewayApi, type NetNode, type SpeedRun } from "@/lib/gatewayApi";
import { CLOUD_API } from "@/lib/config";
import { cloudAuth } from "@/lib/cloudApi";
import { useSession } from "@/stores/session";
import { Button, cx } from "@/components/ui";
import { InstallPrompt } from "@/features/download/InstallPrompt";

/**
 * Speed duel: send the same amount of data to a nearby device three ways and race them.
 *  - TCP (direct): reliable, ordered — 0 % loss by design (retransmission + congestion control).
 *  - UDP (direct): a raw burst with no retransmission — fast, but whatever is dropped is gone (loss shown).
 *  - Cloud: what any normal messenger does — upload to a server on the internet, then the other side downloads it.
 */
type LaneId = "tcp" | "udp" | "cloud";
type Lane = { state: "idle" | "running" | "done" | "failed"; progress: number; mbps: number | null; ms: number | null; loss: number | null; note: string; error?: string };
const LANES: { id: LaneId; title: string; sub: string; icon: typeof Zap; color: string }[] = [
  { id: "tcp", title: "Direct TCP", sub: "device → device on your Wi-Fi", icon: Zap, color: "#c4623a" },
  { id: "udp", title: "Direct UDP", sub: "raw burst, no retransmission", icon: Waves, color: "#4f8062" },
  { id: "cloud", title: "Through the cloud", sub: "upload to Cloudflare + download", icon: Cloud, color: "#7a8aa0" },
];
const SIZES = [4, 16, 32];
const CLOUD_MAX = 10 * 1024 * 1024;
const blank = (): Record<LaneId, Lane> => ({
  tcp: { state: "idle", progress: 0, mbps: null, ms: null, loss: null, note: "" },
  udp: { state: "idle", progress: 0, mbps: null, ms: null, loss: null, note: "" },
  cloud: { state: "idle", progress: 0, mbps: null, ms: null, loss: null, note: "" },
});

function upload(bytes: number, token: string | null, onProgress: (f: number) => void): Promise<{ ms: number; status: number }> {
  return new Promise((resolve, reject) => {
    const body = new Uint8Array(bytes);
    for (let i = 0; i < bytes; i += 65536) crypto.getRandomValues(body.subarray(i, Math.min(i + 65536, bytes)));
    const x = new XMLHttpRequest();
    const t0 = performance.now();
    x.open("POST", `${CLOUD_API}/api/speed/up`);
    if (token) x.setRequestHeader("Authorization", `Bearer ${token}`);
    x.setRequestHeader("Content-Type", "application/octet-stream");
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onload = () => resolve({ ms: performance.now() - t0, status: x.status });
    x.onerror = () => reject(new Error("upload failed (offline?)"));
    x.timeout = 120_000;
    x.ontimeout = () => reject(new Error("upload timed out"));
    x.send(body);
  });
}

async function download(bytes: number, token: string | null, onProgress: (f: number) => void): Promise<{ ms: number; status: number }> {
  const t0 = performance.now();
  const r = await fetch(`${CLOUD_API}/api/speed/down?bytes=${bytes}`, { headers: token ? { Authorization: `Bearer ${token}` } : {}, cache: "no-store" });
  if (!r.ok || !r.body) return { ms: 0, status: r.status };
  const reader = r.body.getReader();
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.byteLength;
    onProgress(got / bytes);
  }
  return { ms: performance.now() - t0, status: 200 };
}

export function SpeedDuel({ onWeb }: { onWeb: boolean }) {
  const cloudUser = useSession((s) => s.cloudUser);
  const [peers, setPeers] = useState<NetNode[]>([]);
  const [peer, setPeer] = useState("");
  const [mb, setMb] = useState(16);
  const [fair, setFair] = useState(true);
  const [lanes, setLanes] = useState(blank);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  useEffect(() => {
    if (onWeb) return;
    let stop = false;
    const load = async () => {
      try {
        const m = await gatewayApi.netmap(0);
        const ps = m.nodes.filter((n) => n.hops === 1 && !n.me);
        if (!stop) {
          setPeers(ps);
          setPeer((p) => p || ps[0]?.id || "");
        }
      } catch {
        /* map not available */
      }
      if (!stop) setTimeout(load, 4000);
    };
    void load();
    return () => void (stop = true);
  }, [onWeb]);

  const set = (id: LaneId, patch: Partial<Lane>) => alive.current && setLanes((l) => ({ ...l, [id]: { ...l[id], ...patch } }));

  const runCloud = async (bytes: number) => {
    if (!CLOUD_API || !cloudUser) return set("cloud", { state: "failed", error: "Sign in with an online account to race the cloud" });
    set("cloud", { state: "running", progress: 0 });
    try {
      const n = Math.min(bytes, CLOUD_MAX);
      let tok = cloudAuth.get();
      let up = await upload(n, tok, (f) => set("cloud", { progress: f * 0.5 }));
      if (up.status === 401) {
        tok = await cloudAuth.refresh();
        up = await upload(n, tok, (f) => set("cloud", { progress: f * 0.5 }));
      }
      if (up.status === 429) throw new Error("too many speed tests this hour — try later");
      if (up.status !== 200) throw new Error(`upload failed (${up.status})`);
      const down = await download(n, tok, (f) => set("cloud", { progress: 0.5 + f * 0.5 }));
      if (down.status !== 200) throw new Error(`download failed (${down.status})`);
      const ms = up.ms + down.ms;
      set("cloud", { state: "done", progress: 1, ms, mbps: (n * 8) / ms / 1000, loss: 0, note: `${(n / 1048576).toFixed(0)} MB up ${(up.ms / 1000).toFixed(1)} s + down ${(down.ms / 1000).toFixed(1)} s${n < bytes ? " (cloud lane capped at 10 MB)" : ""}` });
    } catch (e) {
      set("cloud", { state: "failed", error: (e as Error).message });
    }
  };

  const runLan = async (which: ("tcp" | "udp")[], bytes: number) => {
    which.forEach((w) => set(w, { state: "running", progress: 0 }));
    let run: SpeedRun;
    try {
      run = await gatewayApi.speedStart({ peer, lanes: which, tcp_bytes: bytes, udp_packets: Math.min(20000, Math.round(bytes / 1200)) });
    } catch (e) {
      which.forEach((w) => set(w, { state: "failed", error: (e as Error).message }));
      return;
    }
    for (;;) {
      await new Promise((r) => setTimeout(r, 250));
      if (!alive.current) return;
      try {
        run = await gatewayApi.speedGet(run.id);
      } catch {
        continue;
      }
      let running = false;
      for (const w of which) {
        const l = run.lanes[w];
        if (!l) continue;
        if (l.state === "running") {
          running = true;
          set(w, { progress: l.total ? l.sent / l.total : 0 });
        } else if (l.state === "done" && l.result) {
          set(w, { state: "done", progress: 1, mbps: l.result.mbps, ms: l.result.ms, loss: l.result.loss_pct,
            note: w === "udp" ? `${l.result.received_packets}/${l.result.sent_packets} packets arrived${l.result.reordered ? ` · ${l.result.reordered} out of order` : ""}` : "every byte arrived, in order" });
        } else if (l.state === "failed") set(w, { state: "failed", error: l.error ?? "failed" });
      }
      if (!running) return;
    }
  };

  const start = async () => {
    setBusy(true);
    setLanes(blank());
    const bytes = mb * 1024 * 1024;
    const lan = !onWeb && peer;
    if (fair) {
      if (lan) await runLan(["tcp"], bytes);
      if (lan) await runLan(["udp"], bytes);
      await runCloud(bytes);
    } else {
      await Promise.all([lan ? runLan(["tcp", "udp"], bytes) : Promise.resolve(), runCloud(bytes)]);
    }
    if (alive.current) setBusy(false);
  };

  const done = (Object.entries(lanes) as [LaneId, Lane][]).filter(([, l]) => l.state === "done" && l.mbps != null);
  const best = done.reduce<[LaneId, Lane] | null>((a, b) => (!a || (b[1].mbps ?? 0) > (a[1].mbps ?? 0) ? b : a), null);
  const top = Math.max(1, ...done.map(([, l]) => l.mbps ?? 0));
  const shownLanes = LANES.filter((l) => !onWeb || l.id === "cloud");

  return (
    <div className="space-y-3">
      {onWeb && <InstallPrompt feature="Direct TCP/UDP lanes" />}
      <section className="flex flex-wrap items-end gap-3 rounded-2xl border border-line bg-surface p-3 text-sm">
        {!onWeb && (
          <label className="min-w-[180px] flex-1">
            <span className="mb-1 block text-xs text-muted">Race against</span>
            <select value={peer} onChange={(e) => setPeer(e.target.value)} className="h-11 w-full rounded-xl border border-line bg-surface px-3" disabled={busy}>
              {peers.length === 0 && <option value="">No nearby device linked yet</option>}
              {peers.map((p) => <option key={p.id} value={p.id} disabled={!(p.caps ?? []).includes("speed")}>{p.name}{(p.caps ?? []).includes("speed") ? "" : " (update Nexora)"}</option>)}
            </select>
          </label>
        )}
        <label>
          <span className="mb-1 block text-xs text-muted">Data</span>
          <select value={mb} onChange={(e) => setMb(Number(e.target.value))} className="h-11 rounded-xl border border-line bg-surface px-3" disabled={busy}>
            {SIZES.map((s) => <option key={s} value={s}>{s} MB</option>)}
          </select>
        </label>
        {!onWeb && (
          <label className="flex h-11 items-center gap-2 text-xs">
            <input type="checkbox" checked={!fair} onChange={(e) => setFair(!e.target.checked)} disabled={busy} className="h-4 w-4" />
            All at once (they share the Wi-Fi)
          </label>
        )}
        <Button onClick={() => void start()} loading={busy} disabled={busy || (!onWeb && !peer && !cloudUser)}>
          <Gauge className="h-4 w-4" /> Start the race
        </Button>
      </section>

      <section className="space-y-2">
        {shownLanes.map((def) => {
          const l = lanes[def.id];
          const win = best?.[0] === def.id && done.length > 1;
          return (
            <div key={def.id} className={cx("rounded-2xl border bg-surface p-3", win ? "border-primary" : "border-line")}>
              <div className="flex flex-wrap items-center gap-2">
                <def.icon className="h-5 w-5" style={{ color: def.color }} />
                <div>
                  <div className="text-sm font-semibold">{def.title} {win && <span className="ml-1 inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 text-xs text-primary"><Trophy className="h-3 w-3" /> fastest</span>}</div>
                  <div className="text-xs text-muted">{def.sub}</div>
                </div>
                <div className="ml-auto text-right">
                  {l.mbps != null ? (
                    <>
                      <div className="text-lg font-bold tabular-nums">{l.mbps.toFixed(1)} <span className="text-xs font-normal text-muted">Mbit/s</span></div>
                      <div className="text-xs text-muted">{l.ms != null ? `${(l.ms / 1000).toFixed(2)} s` : ""}{l.loss != null && def.id === "udp" ? ` · ${l.loss.toFixed(1)} % lost` : ""}</div>
                    </>
                  ) : l.state === "running" ? (
                    <div className="text-sm text-muted">{Math.round(l.progress * 100)} %</div>
                  ) : l.state === "failed" ? (
                    <div className="max-w-[220px] text-xs text-danger">{l.error}</div>
                  ) : (
                    <div className="text-xs text-muted">ready</div>
                  )}
                </div>
              </div>
              <div className="mt-2 h-3 overflow-hidden rounded-full bg-elevated">
                <div className="h-full rounded-full transition-[width] duration-200" style={{ width: `${(l.state === "done" ? (l.mbps ?? 0) / top : l.progress) * 100}%`, background: def.color }} />
              </div>
              {l.note && <div className="mt-1 text-xs text-muted">{l.note}</div>}
            </div>
          );
        })}
      </section>
      <p className="text-xs text-muted">
        TCP waits for acknowledgements and resends what's lost, so it never loses data. UDP just fires packets: fastest to send, but some may never arrive. The cloud lane is what WhatsApp-style apps do even when your friend sits next to you.
      </p>
    </div>
  );
}
