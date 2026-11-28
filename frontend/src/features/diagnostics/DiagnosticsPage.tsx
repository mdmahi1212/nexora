import { useEffect, useRef, useState, type ReactNode } from "react";
import { InstallPrompt } from "@/features/download/InstallPrompt";
import { Link } from "react-router-dom";
import { Activity, ArrowLeft, CheckCircle2, Loader2, Play, XCircle } from "lucide-react";
import { Button, cx } from "@/components/ui";
import { diag, maybeSync, useNet } from "@/network/chatService";
import { cloudApi, cloudEnabled } from "@/lib/cloudApi";
import { gatewayApi, gatewayBase, type DiagEvent } from "@/lib/gatewayApi";
import { errorText } from "@/lib/http";
import { useSession } from "@/stores/session";
import { CLOUD_API } from "@/lib/config";

type TestResult = { ok: boolean; ms: number; detail: string } | { running: true };

/** Every button runs a REAL check; nothing here is simulated. */
const TESTS: { id: string; label: string; needs: "cloud" | "gateway" | "both"; run: () => Promise<string> }[] = [
  {
    id: "cloud",
    label: "Test cloud API",
    needs: "cloud",
    run: async () => {
      const h = await cloudApi.health();
      return `GET ${CLOUD_API}/api/health → ok=${h.ok}, D1 latency ${h.latency_ms} ms`;
    },
  },
  {
    id: "realtime",
    label: "Test realtime",
    needs: "cloud",
    run: async () => {
      const r = await diag.cloudPing();
      return `Durable Object WebSocket ping/pong ${r.ms.toFixed(1)} ms (room ${r.cid.slice(0, 8)}…)`;
    },
  },
  {
    id: "gateway",
    label: "Test gateway",
    needs: "gateway",
    run: async () => {
      const h = await gatewayApi.health();
      return `${h.gateway_name} at ${h.lan_url} · TCP ${h.ports.tcp} ${h.tcp_listening ? "listening" : "DOWN"} · UDP ${h.ports.udp} ${h.udp_running ? "running" : "DOWN"}`;
    },
  },
  {
    id: "tcp",
    label: "Test TCP",
    needs: "gateway",
    run: async () => {
      const r = await gatewayApi.testTcp();
      if (!r.ok) throw new Error(r.error);
      return `new socket ${r.client} → ${r.broker}, connect ${r.connect_ms} ms, PING/PONG ${r.ping_rtt_ms.join(" / ")} ms`;
    },
  },
  {
    id: "udp",
    label: "Test UDP",
    needs: "gateway",
    run: async () => {
      const r = await gatewayApi.testUdp();
      if (!r.ok) throw new Error(r.error);
      return r.replies.length
        ? `DISCOVER → ${r.replies.length} ANNOUNCE: ${r.replies.map((x: any) => `${x.gateway_name}@${x.ip} (${x.latency_ms} ms)`).join(", ")}`
        : `DISCOVER broadcast to ${r.broadcast_addr}:${r.port}; no other gateway answered within 2 s (only one gateway on this LAN?)`;
    },
  },
  {
    id: "mesh",
    label: "Test mesh",
    needs: "gateway",
    run: async () => {
      const r = await gatewayApi.testMesh();
      if (!r.ok) throw new Error(r.error);
      return r.links.length
        ? `${r.links.length} gateway link(s): ${r.links.map((l: any) => `${l.name} ${l.direction} ${l.address} RTT ${l.rtt_ms ?? "?"} ms, ${l.records_in}↓ ${l.records_out}↑`).join(" · ")}`
        : r.note;
    },
  },
  {
    id: "file",
    label: "Test file transfer",
    needs: "gateway",
    run: async () => {
      const r = await gatewayApi.testFile();
      if (!r.ok) throw new Error(r.error);
      return `${(r.size / 1048576).toFixed(1)} MB over TCP in ${r.chunks} chunks, ${r.ms} ms (${r.mbps} MB/s), SHA-256 match: ${r.sha256_match}`;
    },
  },
  {
    id: "sync",
    label: "Test sync",
    needs: "both",
    run: async () => {
      const r = await maybeSync(true);
      if (!r) throw new Error("sync needs a cloud-linked profile with both the gateway and the cloud reachable");
      if (r.error) throw new Error(r.error);
      return `pushed ${r.pushed} (${r.inserted} new, ${r.duplicate} already in cloud, ${r.rejected} rejected), pulled ${r.pulled}, pending ${r.pending}`;
    },
  },
];

export function DiagnosticsPage() {
  const net = useNet();
  const { gateway, cloudUser, localUser } = useSession();
  const [status, setStatus] = useState<any>(null);
  const [statusErr, setStatusErr] = useState<string | null>(null);
  const [events, setEvents] = useState<DiagEvent[]>([]);
  const [results, setResults] = useState<Record<string, TestResult>>({});
  const lastSeq = useRef(0);
  const hasGateway = !!gatewayBase();
  const hasCloud = cloudEnabled() && !!cloudUser;

  useEffect(() => {
    if (!hasGateway) return;
    let alive = true;
    const tick = async () => {
      try {
        const [s, e] = await Promise.all([gatewayApi.diagStatus(), gatewayApi.diagEvents(lastSeq.current)]);
        if (!alive) return;
        setStatus(s);
        setStatusErr(null);
        if (e.events.length) {
          lastSeq.current = e.events[e.events.length - 1].seq;
          setEvents((prev) => [...e.events.reverse(), ...prev].slice(0, 200));
        }
      } catch (err) {
        if (alive) setStatusErr(errorText(err));
      }
    };
    void tick();
    const t = setInterval(tick, 2000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [hasGateway]);

  async function run(t: (typeof TESTS)[number]) {
    setResults((r) => ({ ...r, [t.id]: { running: true } }));
    const t0 = performance.now();
    try {
      const detail = await t.run();
      setResults((r) => ({ ...r, [t.id]: { ok: true, ms: Math.round(performance.now() - t0), detail } }));
    } catch (e) {
      setResults((r) => ({ ...r, [t.id]: { ok: false, ms: Math.round(performance.now() - t0), detail: errorText(e) } }));
    }
  }

  const available = (needs: string) => (needs === "cloud" ? hasCloud : needs === "gateway" ? hasGateway : hasCloud && hasGateway && !!localUser?.cloud_linked);
  const udpPeers: any[] = status?.udp?.peers ?? [];

  return (
    <div className="flex h-full flex-col">
      <header className="flex min-h-16 items-center gap-2 border-b border-line bg-surface px-2 sm:px-4">
        <Link to="/" className="md:hidden" aria-label="Back">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl text-muted hover:bg-elevated">
            <ArrowLeft className="h-5 w-5" />
          </span>
        </Link>
        <Activity className="h-5 w-5 text-primary" />
        <h1 className="flex-1 font-semibold">Diagnostics</h1>
        <span className="rounded-full bg-elevated px-2.5 py-1 font-mono text-[11px]" data-testid="net-state">
          {net.state}
        </span>
      </header>

      <div className="flex-1 overflow-y-auto p-3 sm:p-5">
        {!hasGateway && (
          <InstallPrompt feature="Offline & LAN diagnostics" className="mb-4" />
        )}

        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Card title="Transport">
            <Kv k="State" v={net.state} />
            <Kv k="Browser online" v={net.browserOnline ? "yes" : "no"} />
            <Kv k="Outbox (this browser)" v={String(net.outboxTotal)} />
            <Kv k="Last check" v={net.lastCheck ? new Date(net.lastCheck).toLocaleTimeString() : "—"} />
          </Card>
          <Card title="Cloud">
            <Kv k="API" v={!cloudEnabled() ? "not configured" : pill(net.cloudHealthy, net.cloudLatency)} />
            <Kv k="DO sockets open" v={String(diag.openRooms())} />
            <Kv k="Signed in" v={cloudUser ? `@${cloudUser.username}` : "no"} />
          </Card>
          <Card title="Gateway">
            <Kv k="HTTP" v={hasGateway ? pill(net.localHealthy, net.localLatency) : "not reachable"} />
            <Kv k="TCP broker" v={status ? `${status.tcp.listening ? "listening" : "DOWN"} :${status.tcp.port} · ${status.tcp.connections} conn` : "—"} />
            <Kv k="My TCP socket" v={net.local === "READY" ? net.tcpInfo?.tcpLocal ?? "up" : net.local.toLowerCase()} />
            <Kv k="Frames in/out" v={status ? `${status.tcp.frames_in} / ${status.tcp.frames_out}` : "—"} />
          </Card>
          <Card title="UDP discovery">
            <Kv k="Status" v={status ? `${status.udp.running ? "running" : "DOWN"} :${status.udp.port}` : "—"} />
            <Kv k="Last heartbeat sent" v={status?.udp?.last_heartbeat_sent ? new Date(status.udp.last_heartbeat_sent).toLocaleTimeString() : "—"} />
            <Kv k="Last packet received" v={status?.udp?.last_packet_received ? new Date(status.udp.last_packet_received).toLocaleTimeString() : "none"} />
            <Kv k="Gateways discovered" v={String(udpPeers.length)} />
          </Card>
          <Card title="Sync">
            <Kv k="Pending on gateway" v={status ? String(status.db.pending_sync) : String(net.gatewayPending)} />
            <Kv k="Last sync" v={net.lastSync ? `${new Date(net.lastSync.at).toLocaleTimeString()} · ${net.lastSync.error ?? `+${net.lastSync.inserted} / pulled ${net.lastSync.pulled}`}` : "—"} />
          </Card>
          <Card title="Storage (gateway SQLite)">
            <Kv k="Messages" v={status ? String(status.db.messages) : "—"} />
            <Kv k="Users / conversations" v={status ? `${status.db.users} / ${status.db.conversations}` : "—"} />
          </Card>
          <Card title="Active transfers">
            <Kv k="In progress" v={status?.files ? String(status.files.active) : "0"} />
            <Kv k="Completed" v={status?.files ? String(status.files.completed) : "—"} />
          </Card>
          <Card title="Offline mesh (TCP links)">
            <Kv k="Status" v={status?.mesh ? (status.mesh.enabled ? `on · key ${status.mesh.fingerprint}` : "off (no NEXORA_MESH_KEY)") : "—"} />
            <Kv k="Linked gateways" v={status?.mesh ? String(status.mesh.links.length) : "—"} />
            {(status?.mesh?.links ?? []).map((l: any) => <Kv key={l.gateway_id} k={`${l.name} (${l.direction})`} v={`${l.address} · ${l.records_in}↓ ${l.records_out}↑`} />)}
            <Kv k="Journal / remote users online" v={status?.mesh ? `${status.mesh.journal_head} / ${status.mesh.remote_online_users}` : "—"} />
          </Card>
          <Card title="Discovered gateways">
            {udpPeers.length === 0 ? (
              <p className="text-xs text-muted">None yet — start a second gateway on the LAN.</p>
            ) : (
              udpPeers.map((p) => <Kv key={p.gateway_id} k={p.gateway_name} v={`${p.ip} · ${p.age_s}s ago`} />)
            )}
          </Card>
        </div>
        {statusErr && <p className="mt-2 text-xs text-danger">Gateway status: {statusErr}</p>}

        <h2 className="mb-2 mt-6 text-xs font-semibold uppercase tracking-wider text-muted">Live checks</h2>
        <div className="space-y-2">
          {TESTS.map((t) => {
            const r = results[t.id];
            const ok = available(t.needs);
            return (
              <div key={t.id} className="flex flex-col gap-2 rounded-xl border border-line bg-surface p-3 sm:flex-row sm:items-center">
                <Button variant="subtle" className="sm:w-48" onClick={() => void run(t)} disabled={!ok || (r && "running" in r)}>
                  {r && "running" in r ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />} {t.label}
                </Button>
                <div className="min-w-0 flex-1 text-sm" data-testid={`diag-${t.id}`}>
                  {!ok ? (
                    <span className="text-muted">Unavailable: needs {t.needs === "both" ? "a cloud-linked profile with gateway + cloud" : t.needs}.</span>
                  ) : !r ? (
                    <span className="text-muted">Not run yet.</span>
                  ) : "running" in r ? (
                    <span className="text-muted">Running…</span>
                  ) : (
                    <span className={cx("flex items-start gap-2", r.ok ? "text-text" : "text-danger")}>
                      {r.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-secondary" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0" />}
                      <span className="break-words">
                        {r.detail} <span className="text-muted">· {r.ms} ms</span>
                      </span>
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div className="mt-6 grid gap-4 lg:grid-cols-2">
          <section>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Route decisions (last 50)</h2>
            <div className="max-h-80 overflow-y-auto rounded-xl border border-line bg-bg font-mono text-[11px]">
              {net.decisions.length === 0 ? (
                <p className="p-3 text-muted">No messages sent yet.</p>
              ) : (
                net.decisions.map((d, i) => (
                  <div key={i} className="flex gap-2 border-b border-line/60 px-3 py-1.5">
                    <span className="text-muted">{new Date(d.at).toLocaleTimeString()}</span>
                    <span className={cx("w-12 font-semibold", d.route === "LOCAL" ? "text-secondary" : d.route === "CLOUD" ? "text-primary" : "text-danger")}>{d.route}</span>
                    <span className="truncate">{d.reason}</span>
                  </div>
                ))
              )}
            </div>
          </section>
          <section>
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">TCP / UDP event stream</h2>
            <div className="max-h-80 overflow-y-auto rounded-xl border border-line bg-bg font-mono text-[11px]" data-testid="event-stream">
              {events.length === 0 ? (
                <p className="p-3 text-muted">{hasGateway ? "Waiting for events…" : "Gateway not reachable."}</p>
              ) : (
                events.map((e) => (
                  <div key={e.seq} className="flex gap-2 border-b border-line/60 px-3 py-1.5">
                    <span className="text-muted">{new Date(e.at).toLocaleTimeString()}</span>
                    <span className={cx("w-10 font-semibold uppercase", e.source === "udp" ? "text-warn" : e.source === "tcp" ? "text-secondary" : e.source === "mesh" ? "text-danger" : "text-primary")}>{e.source}</span>
                    <span className="break-all">{e.message}</span>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
        {gateway && <p className="mt-4 text-xs text-muted">Gateway {gateway.gateway_name} · id {gateway.gateway_id.slice(0, 8)}…</p>}
      </div>
    </div>
  );
}

function pill(ok: boolean | null, ms: number | null) {
  return ok === null ? "checking…" : ok ? `up${ms !== null ? ` · ${ms} ms` : ""}` : "DOWN";
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-surface p-3">
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">{title}</h3>
      <div className="space-y-1">{children}</div>
    </section>
  );
}

function Kv({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-3 text-xs">
      <span className="text-muted">{k}</span>
      <span className="truncate text-right font-mono">{v}</span>
    </div>
  );
}
