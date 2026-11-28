import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useLb } from "../stores/connections";
import { lbApi } from "../services/api";
import type { AuditEvent, LbTransfer } from "../types";
import { Card, Fp, StatePill, ago } from "../components/bits";

export default function Overview() {
  const { status, peers, requests } = useLb();
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [moving, setMoving] = useState<LbTransfer[]>([]);
  useEffect(() => {
    void lbApi.audit("", 8).then(setEvents).catch(() => undefined);
    void lbApi.transfers().then((t) => setMoving(t.filter((x) => ["active", "queued", "offered", "paused", "interrupted"].includes(x.state)))).catch(() => undefined);
  }, [peers]);
  if (!status) return null;
  const connected = peers.filter((p) => p.connection.state?.startsWith("CONNECTED"));
  const st = status.discovery.stats;
  return (
    <div className="stagger grid gap-4 md:grid-cols-2" data-testid="lb-overview">
      <header className="md:col-span-2">
        <h1 className="text-4xl font-bold tracking-tight">Overview</h1>
        <p className="mt-1 text-sm text-muted">
          {status.counts.trusted} paired · {status.counts.connected} connected · {status.counts.discovered} nearby · up {Math.round(status.uptime_s / 60)} min
        </p>
      </header>
      <Card title="This device">
        <div className="text-lg font-bold">{status.device.name}</div>
        <Fp fp={status.device.fingerprint} />
        <div className="mt-2 text-xs text-muted">TLS peer port {status.ports.peer_tcp} · UDP discovery {status.ports.udp ?? "off"} · up {Math.round(status.uptime_s / 60)} min</div>
      </Card>
      <Card title="Devices" action={<Link to="/linkbridge/devices" className="text-xs text-primary">Manage</Link>}>
        <div className="flex gap-6 text-sm">
          <div><div className="text-gradient text-4xl font-extrabold">{status.counts.discovered}</div><div className="text-muted">discovered</div></div>
          <div><div className="text-gradient text-4xl font-extrabold">{status.counts.trusted}</div><div className="text-muted">trusted</div></div>
          <div><div className="text-gradient text-4xl font-extrabold">{status.counts.connected}</div><div className="text-muted">connected</div></div>
        </div>
        {requests.length > 0 && <Link to="/linkbridge/devices" className="mt-3 block rounded-xl bg-warn/15 px-3 py-2 text-sm text-warn">{requests.length} pairing request(s) waiting for you</Link>}
      </Card>
      <Card title="Active sessions">
        {connected.length === 0 ? <p className="text-sm text-muted">No device connected.</p> : (
          <ul className="space-y-2 text-sm">
            {connected.map((p) => (
              <li key={p.device_id} className="flex items-center gap-2">
                <span className="truncate">{p.name}</span>
                <StatePill state={p.connection.state} relayed={p.connection.relayed} />
                <span className="ml-auto text-xs text-muted">{p.connection.rtt_ms != null ? `${p.connection.rtt_ms} ms` : "—"}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Network health (discovery)">
        <div className="grid grid-cols-3 gap-2 text-xs">
          {["sent", "received", "dropped_bad_sig", "dropped_replay", "dropped_stale", "malformed"].map((k) => (
            <div key={k}><div className="text-base font-semibold">{st[k] ?? 0}</div><div className="text-muted">{k.replace(/_/g, " ")}</div></div>
          ))}
        </div>
        <div className="mt-2 text-xs text-muted">Interfaces: {status.discovery.interfaces.map((i) => `${i.name} ${i.ip}`).join(", ") || "none (manual IP still works)"}{status.discovery.multicast ? " · multicast on" : ""}</div>
      </Card>
      <Card title="Active transfers" action={<Link to="/linkbridge/transfers" className="text-xs text-primary">Open</Link>}>
        {moving.length === 0 ? <p className="text-sm text-muted">No transfers running.</p> : (
          <ul className="space-y-1 text-sm">
            {moving.slice(0, 5).map((t) => (
              <li key={t.id} className="flex gap-2"><span className="truncate">{t.name}</span><span className="ml-auto text-xs text-muted">{t.state} · {t.size ? Math.round((100 * t.bytes_done) / t.size) : 0}%</span></li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Recent activity" action={<Link to="/linkbridge/activity" className="text-xs text-primary">All</Link>}>
        <ul className="space-y-1 text-xs">
          {events.map((e) => <li key={e.id} className="flex gap-2"><span className="text-muted">{ago(e.ts)}</span><span>{e.kind}</span></li>)}
          {events.length === 0 && <li className="text-muted">Nothing yet.</li>}
        </ul>
      </Card>
    </div>
  );
}
