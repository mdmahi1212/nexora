import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { lbApi } from "../services/api";
import { useLb } from "../stores/connections";
import type { NetworkInfo, PathInfo, PeerTestResult } from "../types";
import { Card, StatePill } from "../components/bits";
import { PathDiagram } from "../components/PathDiagram";

const ts = (ms?: number) => (ms ? new Date(ms).toLocaleTimeString() : "—");

export default function Network() {
  const { peers } = useLb();
  const trusted = peers.filter((p) => p.trusted);
  const [net, setNet] = useState<NetworkInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [sel, setSel] = useState("");
  const [path, setPath] = useState<PathInfo | null>(null);
  const [res, setRes] = useState<PeerTestResult | null>(null);
  const [relay, setRelay] = useState<Awaited<ReturnType<typeof lbApi.relayStats>> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => void lbApi.network().then(setNet), []);
  useEffect(() => {
    if (!sel && trusted[0]) setSel(trusted[0].device_id);
  }, [trusted, sel]);
  useEffect(() => {
    if (!sel) return;
    const load = () => void lbApi.path(sel).then(setPath);
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [sel]);
  const run = async (k: string, fn: () => Promise<void>) => {
    setBusy(k);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const name = trusted.find((p) => p.device_id === sel)?.name || "Peer";

  return (
    <div className="space-y-4" data-testid="lb-network">
      <h1 className="text-lg font-bold">Network</h1>
      {err && <div role="alert" className="rounded-xl bg-danger/15 px-3 py-2 text-sm text-danger">{err}</div>}
      <Card title="Path to a device" action={
        <select aria-label="Device" value={sel} onChange={(e) => (setSel(e.target.value), setRes(null))} className="h-8 rounded-lg border border-line bg-elevated px-2 text-xs">
          {trusted.map((p) => <option key={p.device_id} value={p.device_id}>{p.name}</option>)}
        </select>}>
        {!trusted.length ? <p className="text-sm text-muted">Pair a device first.</p> : (
          <>
            <PathDiagram path={path} peerName={name} />
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
              <StatePill state={path?.state} relayed={path?.kind === "RELAY"} />
              {path?.endpoint && <span className="text-muted">endpoint {path.endpoint}</span>}
              <Button variant="subtle" className="ml-auto h-8" loading={busy === "t"} onClick={() => run("t", async () => setRes(await lbApi.peerTests(sel, false)))}>Latency + loss</Button>
              <Button variant="subtle" className="h-8" loading={busy === "s"} onClick={() => run("s", async () => setRes(await lbApi.peerTests(sel, true, 10)))}>Throughput (10 s)</Button>
              <Button variant="ghost" className="h-8" loading={busy === "i"} onClick={() => run("i", async () => void (await lbApi.connectInternet(sel)))}>Connect via internet</Button>
            </div>
            {path?.last_attempt && (
              <div className="mt-3 text-xs">
                <div className="mb-1 text-muted">Last internet attempt ({ts(path.last_attempt.at)}):</div>
                <ol className="space-y-0.5">
                  {path.last_attempt.steps.map((s, i) => (
                    <li key={i}><span className={s.ok ? "text-secondary" : "text-danger"}>{s.ok ? "✓" : "✗"}</span> {s.step} · {s.detail} <span className="text-muted">({s.ms} ms)</span></li>
                  ))}
                </ol>
              </div>
            )}
            {res && (
              <div className="mt-3 grid gap-2 text-xs sm:grid-cols-2" data-testid="lb-test-results">
                <div>Measured {ts(res.measured_at)}</div>
                <div>TCP connect: {res.tcp_connect.ms != null ? `${res.tcp_connect.ms} ms` : res.tcp_connect.error}</div>
                <div>UDP probe RTT: {res.udp_probe.rtt_ms != null ? `${res.udp_probe.rtt_ms} ms` : res.udp_probe.error}</div>
                {res.packet_loss && <div>Packet loss: {res.packet_loss.loss_pct}% ({res.packet_loss.received}/{res.packet_loss.sent}){res.packet_loss.rtt_ms && ` · RTT min/avg/max ${res.packet_loss.rtt_ms.min}/${res.packet_loss.rtt_ms.avg}/${res.packet_loss.rtt_ms.max} ms`}</div>}
                {res.throughput && <div className="sm:col-span-2">Throughput: {res.throughput.ok ? `${res.throughput.mb_per_s} MB/s over ${res.throughput.path} (${res.throughput.seconds} s)` : res.throughput.error}</div>}
                {res.classification && <div className="text-warn sm:col-span-2">Classification: {res.classification}</div>}
              </div>
            )}
          </>
        )}
      </Card>
      <div className="grid gap-4 md:grid-cols-2">
        <Card title="NAT / internet UDP" action={<Button variant="subtle" className="h-8" loading={busy === "n"} onClick={() => run("n", async () => { const nat = await lbApi.natCheck(); setNet((n) => (n ? { ...n, nat } : n)); })}>Run NAT check</Button>}>
          {net?.nat ? (
            <div className="space-y-1 text-xs">
              <div className="text-sm font-semibold">{net.nat.type}</div>
              <div className="text-muted">{net.nat.note}</div>
              {net.nat.mappings.map((m) => <div key={m.server}>{m.server} → {m.mapped ?? "no reply"}</div>)}
              <div className="text-muted">measured {ts(net.nat.measured_at)} in {net.nat.took_ms} ms</div>
            </div>
          ) : <p className="text-sm text-muted">Not measured yet.</p>}
        </Card>
        <Card title="Default gateway & signaling">
          <div className="space-y-1 text-xs">
            <div>Default gateway: <b>{net?.default_gateway.gateway}</b> <span className="text-muted">({net?.default_gateway.source})</span></div>
            <div>Signaling: {net?.signal_url || "off (LAN only)"}</div>
            <div>Relay: {net?.relay_mode}</div>
            <div className="text-muted">read {ts(net?.measured_at)}</div>
          </div>
        </Card>
        <Card title="Relay usage today" action={<Button variant="subtle" className="h-8" loading={busy === "r"} onClick={() => run("r", async () => setRelay(await lbApi.relayStats()))}>Load</Button>}>
          {relay ? (
            <ul className="space-y-1 text-xs">
              {relay.stats.map((s) => (
                <li key={s.device_id}>{s.name}: {s.error ? s.error : `${Object.values(s.bytes || {}).reduce((a, b) => a + b, 0).toLocaleString()} B relayed (cap ${(s.cap || 0).toLocaleString()} B/device/day)`}</li>
              ))}
              {!relay.stats.length && <li className="text-muted">No relay sessions.</li>}
            </ul>
          ) : <p className="text-sm text-muted">Bytes relayed today, per device pair.</p>}
        </Card>
        <Card title="Interfaces">
          <ul className="space-y-1 text-xs">
            {net?.interfaces.filter((i) => i.ipv4.length).map((i) => (
              <li key={i.name} className={net.chosen_interfaces.some((c) => c.name === i.name) ? "font-semibold" : "text-muted"}>
                {i.name} {i.up ? "up" : "down"} · {i.ipv4.map((a) => `${a.address}/${a.netmask}`).join(", ")}{i.ipv6.length ? ` · ${i.ipv6.length} IPv6` : ""}
                {net.chosen_interfaces.some((c) => c.name === i.name) && " · used for discovery"}
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}
