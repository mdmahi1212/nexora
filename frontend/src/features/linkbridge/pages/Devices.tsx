import { useState } from "react";
import { Button, Input, cx } from "@/components/ui";
import { useLb } from "../stores/connections";
import { lbApi } from "../services/api";
import type { LbPeer } from "../types";
import { Card, Fp, StatePill, ago } from "../components/bits";

export default function Devices() {
  const { peers, requests, refresh } = useLb();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<"all" | "trusted" | "nearby" | "blocked">("all");
  const [host, setHost] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [code, setCode] = useState<{ code: string; qr_svg: string } | null>(null);
  const [useCode, setUseCode] = useState("");
  const act = async (fn: () => Promise<unknown>) => {
    setMsg(null);
    try {
      const r = (await fn()) as { ok?: boolean; error?: string } | undefined;
      if (r && r.ok === false) setMsg(r.error || "failed");
    } catch (e) {
      setMsg((e as Error).message);
    }
    await refresh();
  };
  const shown = peers.filter(
    (p) =>
      (filter === "all" || (filter === "trusted" && p.trusted) || (filter === "nearby" && p.discovered && !p.trusted) || (filter === "blocked" && p.blocked)) &&
      (p.name + p.fingerprint).toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <div className="space-y-4" data-testid="lb-devices">
      {requests.map((r) => (
        <div key={r.id} className="rounded-2xl border border-warn/40 bg-warn/10 p-4" data-testid="lb-pair-request">
          <div className="text-sm"><b>{r.name}</b> ({r.host}) wants to pair with this computer.</div>
          <div className="my-2 text-sm">Check that the other computer shows the same code:</div>
          <div className="mb-2 font-mono text-3xl font-bold tracking-[0.3em]">{r.sas}</div>
          <Fp fp={r.fingerprint} />
          <div className="mt-3 flex gap-2">
            <Button onClick={() => act(() => lbApi.decide(r.id, true))}>Codes match — approve</Button>
            <Button variant="danger" onClick={() => act(() => lbApi.decide(r.id, false))}>Reject</Button>
          </div>
        </div>
      ))}

      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-bold">Devices</h1>
        <input aria-label="Search devices" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} className="h-9 rounded-lg border border-line bg-elevated px-3 text-sm" />
        {(["all", "trusted", "nearby", "blocked"] as const).map((f) => (
          <button key={f} onClick={() => setFilter(f)} className={cx("h-9 rounded-lg px-3 text-sm", filter === f ? "chip-active font-medium" : "text-muted")}>{f}</button>
        ))}
      </div>
      {msg && <div className="rounded-xl bg-danger/15 px-3 py-2 text-sm text-danger" role="alert">{msg}</div>}

      <div className="stagger grid gap-3 md:grid-cols-2">
        {shown.map((p) => <DeviceCard key={p.device_id} p={p} act={act} />)}
        {shown.length === 0 && <p className="text-sm text-muted">No devices yet. Start Nexora on another computer on this network, or connect by IP below.</p>}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Connect by IP">
          <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), void act(() => lbApi.connect(host.split(":")[0], Number(host.split(":")[1]) || undefined)))}>
            <Input aria-label="IP address" placeholder="192.168.1.20 or 192.168.1.20:8768" value={host} onChange={(e) => setHost(e.target.value)} />
            <Button type="submit" disabled={!host}>Connect</Button>
          </form>
        </Card>
        <Card title="Pair with a code">
          <div className="flex flex-wrap gap-2">
            <Button variant="subtle" onClick={() => void lbApi.pairCode().then(setCode)}>Show my code / QR</Button>
          </div>
          {code && (
            <div className="mt-3">
              <div className="mx-auto w-40 rounded-lg bg-white p-2" dangerouslySetInnerHTML={{ __html: code.qr_svg }} />
              <textarea readOnly value={code.code} className="mt-2 h-16 w-full rounded-lg bg-elevated p-2 font-mono text-[11px]" aria-label="Pair code" />
              <p className="text-xs text-muted">One-time, valid 10 minutes. Paste it on the other computer.</p>
            </div>
          )}
          <form className="mt-3 flex gap-2" onSubmit={(e) => (e.preventDefault(), void act(() => lbApi.useCode(useCode)))}>
            <Input aria-label="Code from the other computer" placeholder="Paste a code" value={useCode} onChange={(e) => setUseCode(e.target.value)} />
            <Button type="submit" disabled={!useCode}>Pair</Button>
          </form>
        </Card>
      </div>
    </div>
  );
}

function DeviceCard({ p, act }: { p: LbPeer; act: (fn: () => Promise<unknown>) => Promise<void> }) {
  const c = p.connection;
  return (
    <div className="rounded-2xl border border-line bg-surface p-4" data-testid="lb-device">
      <div className="flex items-center gap-2">
        <span className={cx("h-2.5 w-2.5 rounded-full", p.online ? "bg-secondary" : "bg-muted")} />
        <b className="truncate">{p.name}</b>
        <span className={cx("rounded px-1.5 text-[10px] font-semibold uppercase", p.trusted ? "bg-secondary/15 text-secondary" : p.blocked ? "bg-danger/15 text-danger" : "bg-elevated text-muted")}>
          {p.trusted ? "trusted" : p.blocked ? "blocked" : "unverified"}
        </span>
        <span className="ml-auto"><StatePill state={c.state} relayed={c.relayed} /></span>
      </div>
      <div className="mt-1"><Fp fp={p.fingerprint} /></div>
      <div className="mt-1 text-xs text-muted">
        {p.host || "—"} · seen {ago(p.last_seen)}
        {c.rtt_ms != null && ` · ${c.rtt_ms} ms`}
        {c.transport && ` · ${c.transport}`}
        {c.last_error && <span className="text-danger"> · {c.last_error}</span>}
      </div>
      {p.pairing?.state === "WAITING_APPROVAL" && (
        <div className="mt-2 rounded-lg bg-elevated p-2 text-sm">Approve on <b>{p.name}</b> if it shows <span className="font-mono text-lg font-bold tracking-widest">{p.pairing.sas}</span></div>
      )}
      {p.pairing?.state === "FAILED" && <div className="mt-2 text-xs text-danger">Pairing failed: {p.pairing.error}</div>}
      <div className="mt-3 flex flex-wrap gap-2">
        {!p.trusted && !p.blocked && <Button className="h-9" onClick={() => act(() => lbApi.pair(p.device_id))}>Pair</Button>}
        {p.trusted && <Button variant="subtle" className="h-9" onClick={() => act(() => lbApi.autoAccept(p.device_id, !p.auto_accept))}>{p.auto_accept ? "Auto-accept on" : "Auto-accept off"}</Button>}
        {p.trusted && <Button variant="danger" className="h-9" onClick={() => confirm(`Revoke trust for ${p.name}?`) && act(() => lbApi.revoke(p.device_id))}>Revoke</Button>}
        {p.blocked ? (
          <Button variant="subtle" className="h-9" onClick={() => act(() => lbApi.unblock(p.device_id))}>Unblock</Button>
        ) : (
          <Button variant="ghost" className="h-9" onClick={() => confirm(`Block ${p.name}? Its discovery packets will be ignored.`) && act(() => lbApi.block(p.device_id))}>Block</Button>
        )}
      </div>
    </div>
  );
}
