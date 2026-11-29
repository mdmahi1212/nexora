import { useEffect, useMemo, useRef, useState } from "react";
import { Cloud, Radar, Router, Smartphone, Users } from "lucide-react";
import { gatewayApi, type NetFlow, type NetMap as Map_, type NetNode } from "@/lib/gatewayApi";
import { useNet } from "@/network/chatService";
import { cx } from "@/components/ui";

/**
 * Live Network map: this device in the middle, devices linked over TCP around it (measured round-trip time on each
 * link), devices further away learned by gossip in the mesh keepalives (2+ hops), devices only seen over UDP
 * discovery, and a moving dot for every frame that hops between two nodes (message, receipt, call/game event…).
 */
const W = 640;
const H = 440;
const C = { x: W / 2, y: H / 2 + 20 };
const KIND_COLOR: Record<string, string> = { message: "#c4623a", receipt: "#4f8062", live: "#7a5bd6", conversation: "#d49a2a", user: "#8a7b6e" };
const kindLabel = (k: string) => ({ message: "message", receipt: "read/delivered receipt", live: "call / game / wave", conversation: "new chat", user: "profile" })[k] ?? k;
const rttColor = (ms: number | null) => (ms == null ? "#a89a8c" : ms < 5 ? "#4f8062" : ms < 40 ? "#d49a2a" : "#c0392b");

type Dot = { key: string; x1: number; y1: number; x2: number; y2: number; color: string };

function layout(m: Map_) {
  const pos = new Map<string, { x: number; y: number }>();
  pos.set(m.me, C);
  const ring1 = m.nodes.filter((n) => !n.me && n.hops === 1);
  const r1 = ring1.length > 6 ? 150 : 125;
  ring1.forEach((n, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / Math.max(ring1.length, 1) + (ring1.length === 1 ? Math.PI / 2 : 0);
    pos.set(n.id, { x: C.x + r1 * Math.cos(a) * 1.35, y: C.y + r1 * Math.sin(a) * 0.85 });
  });
  const outer = m.nodes.filter((n) => !n.me && n.hops !== 1);
  const byParent = new Map<string, NetNode[]>();
  for (const n of outer) {
    const parent = m.edges.map((e) => (e.a === n.id ? e.b : e.b === n.id ? e.a : null)).find((p) => p && pos.has(p) && p !== m.me) ?? m.me;
    byParent.set(parent, [...(byParent.get(parent) ?? []), n]);
  }
  for (const [parent, kids] of byParent) {
    const p = pos.get(parent) ?? C;
    const base = Math.atan2(p.y - C.y, p.x - C.x) || Math.PI / 2;
    kids.forEach((n, i) => {
      const a = base + (i - (kids.length - 1) / 2) * 0.45;
      pos.set(n.id, { x: Math.min(W - 50, Math.max(50, p.x + 105 * Math.cos(a))), y: Math.min(H - 40, Math.max(40, p.y + 90 * Math.sin(a))) });
    });
  }
  return pos;
}

export function NetMap() {
  const [m, setM] = useState<Map_ | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [dots, setDots] = useState<Dot[]>([]);
  const [hops, setHops] = useState<NetFlow[]>([]);
  const head = useRef(0);
  const posRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const cloudOk = useNet((s) => s.cloudHealthy);
  const cloudMs = useNet((s) => s.cloudLatency);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const r = await gatewayApi.netmap(head.current);
        if (stop) return;
        const first = head.current === 0;
        head.current = r.flow_head;
        setM(r);
        setErr(null);
        if (!first && r.flows.length) {
          setHops((h) => [...r.flows.slice().reverse(), ...h].slice(0, 14));
          const pos = layout(r);
          const fresh: Dot[] = r.flows.slice(-12).flatMap((f) => {
            const a = pos.get(f.from), b = pos.get(f.to);
            return a && b ? [{ key: `${f.id}`, x1: a.x, y1: a.y, x2: b.x, y2: b.y, color: KIND_COLOR[f.kind] ?? "#8a7b6e" }] : [];
          });
          if (fresh.length) {
            setDots((d) => [...d, ...fresh]);
            setTimeout(() => setDots((d) => d.filter((x) => !fresh.includes(x))), 1100);
          }
        }
      } catch (e) {
        if (!stop) setErr((e as Error).message);
      }
      if (!stop) setTimeout(tick, 1500);
    };
    void tick();
    return () => void (stop = true);
  }, []);

  const pos = useMemo(() => (m ? layout(m) : new Map()), [m]);
  posRef.current = pos;
  if (!m) return <p className="p-4 text-sm text-muted">{err ? `Can't read the network: ${err}` : "Mapping your network…"}</p>;

  const name = (id: string) => m.nodes.find((n) => n.id === id)?.name ?? id.slice(0, 6);
  const others = m.nodes.filter((n) => !n.me);
  const cloud = { x: C.x, y: 34 };

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
      <section className="overflow-hidden rounded-2xl border border-line bg-surface" data-no-tilt>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-xs text-muted">
          <span className="font-semibold text-text">{m.device}</span> · {m.lan_ip} · TCP {m.ports.tcp} · UDP {m.ports.udp_discovery}
          {m.ports.udp_live ? ` / ${m.ports.udp_live}` : ""}
          <span className="ml-auto">{m.mode === "peer" ? "peer mode" : "gateway mode"}{!m.enabled && " · mesh off"}</span>
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label="Network map">
          <defs>
            <radialGradient id="nl-glow">
              <stop offset="0%" stopColor="#c4623a" stopOpacity="0.25" />
              <stop offset="100%" stopColor="#c4623a" stopOpacity="0" />
            </radialGradient>
          </defs>
          {/* radar rings */}
          {[70, 140, 210].map((r) => (
            <ellipse key={r} cx={C.x} cy={C.y} rx={r * 1.35} ry={r * 0.85} fill="none" stroke="currentColor" className="text-line" strokeDasharray="2 6" />
          ))}
          <circle cx={C.x} cy={C.y} r="70" fill="url(#nl-glow)">
            <animate attributeName="r" values="40;95;40" dur="3.2s" repeatCount="indefinite" />
          </circle>
          {/* cloud */}
          <line x1={C.x} y1={C.y} x2={cloud.x} y2={cloud.y + 14} stroke={cloudOk ? "#4f8062" : "#a89a8c"} strokeWidth="1.5" strokeDasharray="5 5" />
          <g transform={`translate(${cloud.x - 16},${cloud.y - 16})`}>
            <Cloud width={32} height={32} className={cloudOk ? "text-secondary" : "text-muted"} />
          </g>
          <text x={cloud.x + 22} y={cloud.y + 4} className="fill-current text-[11px] text-muted">
            Cloudflare {cloudOk ? `· ${cloudMs ?? "?"} ms (internet)` : "· offline"}
          </text>
          {/* edges */}
          {m.edges.map((e) => {
            const a = pos.get(e.a), b = pos.get(e.b);
            if (!a || !b) return null;
            const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
            return (
              <g key={`${e.a}-${e.b}`}>
                <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={rttColor(e.rtt_ms)} strokeWidth={e.direct ? 3 : 2} strokeDasharray={e.direct ? undefined : "6 4"} strokeLinecap="round" />
                <rect x={mx - 26} y={my - 10} width="52" height="18" rx="9" className="fill-[#fff8ef]" stroke={rttColor(e.rtt_ms)} />
                <text x={mx} y={my + 3} textAnchor="middle" className="text-[10px] font-semibold" fill={rttColor(e.rtt_ms)}>
                  {e.rtt_ms == null ? "…" : `${e.rtt_ms < 10 ? e.rtt_ms.toFixed(1) : Math.round(e.rtt_ms)} ms`}
                </text>
              </g>
            );
          })}
          {/* moving hops */}
          {dots.map((d) => (
            <circle key={d.key} r="6" fill={d.color} stroke="#fff" strokeWidth="2">
              <animate attributeName="cx" from={d.x1} to={d.x2} dur="0.9s" fill="freeze" />
              <animate attributeName="cy" from={d.y1} to={d.y2} dur="0.9s" fill="freeze" />
            </circle>
          ))}
          {/* nodes */}
          {m.nodes.map((n) => {
            const p = pos.get(n.id);
            if (!p) return null;
            const people = m.people[n.id] ?? [];
            return (
              <g key={n.id} transform={`translate(${p.x},${p.y})`}>
                <circle r={n.me ? 30 : 24} className={n.me ? "fill-[#c4623a]" : n.hops === 1 ? "fill-[#4f8062]" : "fill-[#8a9a8e]"} stroke="#fff" strokeWidth="3" />
                <g transform={`translate(${n.me ? -12 : -10},${n.me ? -12 : -10})`} className="text-white">
                  {n.me ? <Smartphone width={24} height={24} /> : <Router width={20} height={20} />}
                </g>
                {n.users > 0 && (
                  <g transform={`translate(${n.me ? 20 : 16},${n.me ? -24 : -20})`}>
                    <circle r="10" className="fill-[#fff8ef]" stroke="#c4623a" />
                    <text textAnchor="middle" y="4" className="text-[11px] font-bold" fill="#c4623a">{n.users}</text>
                  </g>
                )}
                <text y={n.me ? 46 : 40} textAnchor="middle" className="fill-current text-[12px] font-semibold text-text">{n.me ? `${n.name} (you)` : n.name}</text>
                <text y={n.me ? 60 : 53} textAnchor="middle" className="fill-current text-[10px] text-muted">
                  {n.me ? "this device" : n.hops === 1 ? "direct TCP link" : `${n.hops} hops away`}
                  {people.length ? ` · ${people.slice(0, 2).join(", ")}${people.length > 2 ? "…" : ""}` : ""}
                </text>
              </g>
            );
          })}
        </svg>
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line px-4 py-2 text-[11px] text-muted">
          <span><b className="text-secondary">━</b> direct TCP link (ping measured)</span>
          <span><b>┅</b> learned from neighbours (gossip)</span>
          {Object.entries(KIND_COLOR).slice(0, 3).map(([k, c]) => (
            <span key={k}><span className="mr-1 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ background: c }} />{kindLabel(k)}</span>
          ))}
        </div>
      </section>

      <aside className="space-y-3">
        <section className="rounded-2xl border border-line bg-surface p-3">
          <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold"><Users className="h-4 w-4 text-primary" /> Devices ({others.length})</h3>
          {others.length === 0 && (
            <p className="text-xs text-muted">No linked devices yet. Open NEXORA on another phone or PC on this Wi-Fi or hotspot: it's found over UDP and linked over TCP automatically.</p>
          )}
          <ul className="space-y-2">
            {others.map((n) => {
              const e = m.edges.find((x) => x.direct && (x.a === n.id || x.b === n.id));
              return (
                <li key={n.id} className="rounded-xl bg-elevated/60 p-2 text-xs">
                  <div className="flex items-center gap-2 font-semibold"><span className={cx("h-2 w-2 rounded-full", n.hops === 1 ? "bg-secondary" : "bg-muted")} />{n.name}<span className="ml-auto font-normal text-muted">{n.hops === 1 ? "1 hop" : `${n.hops} hops`}</span></div>
                  <div className="mt-0.5 text-muted">
                    {n.address ?? "via the mesh"}{e?.rtt_ms != null ? ` · ${e.rtt_ms} ms` : ""}{n.direction ? ` · ${n.direction === "out" ? "we dialled" : "it dialled us"}` : ""}
                  </div>
                  {e && <div className="text-muted">records ⇄ {e.records_out ?? 0} sent · {e.records_in ?? 0} received</div>}
                </li>
              );
            })}
          </ul>
          {m.udp_seen.length > 0 && (
            <div className="mt-3">
              <div className="mb-1 flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted"><Radar className="h-3.5 w-3.5" /> Seen over UDP, not linked</div>
              {m.udp_seen.map((p) => (
                <div key={p.id} className="text-xs text-muted">{p.name} · {p.address} · {p.age_s}s ago{p.same_mesh ? "" : " · different mesh"}</div>
              ))}
            </div>
          )}
        </section>
        <section className="rounded-2xl border border-line bg-surface p-3">
          <h3 className="mb-2 text-sm font-semibold">Recent hops</h3>
          {hops.length === 0 ? (
            <p className="text-xs text-muted">Send a message, wave or start a game with someone nearby to watch it hop.</p>
          ) : (
            <ul className="space-y-1 text-xs">
              {hops.map((f) => (
                <li key={f.id} className="flex items-center gap-2">
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: KIND_COLOR[f.kind] ?? "#8a7b6e" }} />
                  <span className="truncate">{kindLabel(f.kind)}: {name(f.from)} → {name(f.to)}</span>
                  <span className="ml-auto shrink-0 text-muted">{new Date(f.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </aside>
    </div>
  );
}

/** Website (no NEXORA node behind the page): only the internet path exists. */
export function CloudOnlyMap() {
  const cloudOk = useNet((s) => s.cloudHealthy);
  const cloudMs = useNet((s) => s.cloudLatency);
  return (
    <section className="rounded-2xl border border-line bg-surface p-4 text-sm">
      <div className="flex flex-wrap items-center justify-center gap-3 text-center">
        <span className="rounded-xl bg-elevated px-3 py-2">📱 This browser</span>
        <span className="text-muted">— HTTPS / WebSocket {cloudMs != null ? `${cloudMs} ms` : ""} →</span>
        <span className={cx("rounded-xl px-3 py-2", cloudOk ? "bg-secondary/15" : "bg-elevated")}>☁️ Cloudflare edge → Durable Object</span>
        <span className="text-muted">→</span>
        <span className="rounded-xl bg-elevated px-3 py-2">📱 Your friend</span>
      </div>
      <p className="mt-3 text-center text-xs text-muted">On the website every message goes through the internet. The app adds direct device-to-device links (UDP discovery + TCP), shown live on this map.</p>
    </section>
  );
}
