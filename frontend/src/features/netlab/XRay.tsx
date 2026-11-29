import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Pause, Play, Trash2 } from "lucide-react";
import { gatewayApi, type XrayFeed, type XrayRecord } from "@/lib/gatewayApi";
import { HttpError } from "@/lib/http";
import { Button, cx } from "@/components/ui";

/**
 * X-ray: the real packets. Every TCP frame ([4 B length][2 B header length][JSON header][payload]) and UDP datagram
 * this device sends or receives, decoded. Message text, tokens, keys and call SDP never reach this view.
 */
const FILTERS = [
  { id: "all", label: "All" },
  { id: "TCP", label: "TCP" },
  { id: "UDP", label: "UDP" },
  { id: "mesh", label: "Device ⇄ device" },
  { id: "discovery", label: "Discovery" },
  { id: "walkie", label: "Walkie-talkie" },
  { id: "speed", label: "Speed test" },
] as const;
const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(2)} MB`);
const time = (ms: number) => {
  const d = new Date(ms);
  return `${d.toLocaleTimeString([], { hour12: false })}.${String(d.getMilliseconds()).padStart(3, "0")}`;
};
const explain: Record<string, string> = {
  HELLO: "Handshake: who are you? (gateway id, name, challenge nonce, capabilities)",
  AUTH: "Proof of identity (session token for a device, HMAC for a mesh link)",
  PING: "Keepalive + round-trip timer; also carries the topology for the Network map",
  PONG: "Reply to PING: the sender measures the round-trip time",
  SYNC_REQUEST: "\"Send me everything after record N\" (catch-up after being offline)",
  SYNC_RESPONSE: "Journal records: messages, receipts, chats (store-and-forward)",
  CHAT_SEND: "A device sends a message to its NEXORA node",
  CHAT_DELIVER: "The node delivers a message to a device",
  CHAT_ACK: "Delivered / read receipt",
  DEVICE_JOIN: "Presence: someone came online",
  DEVICE_LEAVE: "Presence: someone went offline",
  LIVE: "Live event: call signalling, game move, wave (never stored)",
  DISCOVER: "UDP broadcast: \"any NEXORA nodes on this network?\"",
  ANNOUNCE: "UDP reply: \"I'm here, my TCP port is …\"",
  HEARTBEAT: "UDP broadcast every few seconds: still here",
  GOODBYE: "UDP broadcast: shutting down",
  VOICE: "Walkie-talkie: 64 ms of G.711 audio with a sequence number",
  SPEED: "Speed-test datagram burst (sampled)",
  SPEED_DATA: "Speed-test payload chunk (256 KB)",
};

function Wire({ r }: { r: XrayRecord }) {
  const parts =
    r.proto === "TCP"
      ? [
          { label: "length", bytes: 4, cls: "bg-[#c4623a]" },
          { label: "hdr len", bytes: 2, cls: "bg-[#d49a2a]" },
          { label: "JSON header", bytes: r.header_size - 6, cls: "bg-[#4f8062]" },
          { label: "payload", bytes: r.payload_size, cls: "bg-[#8a9a8e]" },
        ]
      : [
          { label: "UDP header", bytes: 8, cls: "bg-[#c4623a]" },
          { label: "data", bytes: r.payload_size, cls: "bg-[#4f8062]" },
        ];
  const shown = parts.filter((p) => p.bytes > 0);
  const total = shown.reduce((a, p) => a + p.bytes, 0);
  return (
    <div>
      <div className="flex h-7 overflow-hidden rounded-lg text-[10px] font-semibold text-white">
        {shown.map((p) => (
          <div key={p.label} className={cx("flex min-w-[46px] items-center justify-center truncate px-1", p.cls)} style={{ flexGrow: Math.max(p.bytes / total, 0.08) }} title={`${p.label}: ${p.bytes} B`}>
            {p.label}
          </div>
        ))}
      </div>
      <div className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-muted">
        {shown.map((p) => <span key={p.label}>{p.label}: {fmtBytes(p.bytes)}</span>)}
        <span className="font-semibold text-text">on the wire: {fmtBytes(r.size)}</span>
      </div>
    </div>
  );
}

function Hex({ r }: { r: XrayRecord }) {
  const bytes = r.hex ? r.hex.split(" ") : [];
  if (!bytes.length) return null;
  const rows: string[][] = [];
  for (let i = 0; i < bytes.length; i += 16) rows.push(bytes.slice(i, i + 16));
  return (
    <pre className="overflow-x-auto rounded-lg bg-[#2b211b] p-2 font-mono text-[11px] leading-5 text-[#f3e6d8]">
      {rows.map((row, ri) => (
        <div key={ri}>
          <span className="mr-2 text-[#a89a8c]">{(ri * 16).toString(16).padStart(4, "0")}</span>
          {row.map((b, i) => {
            const idx = ri * 16 + i;
            const cls = r.proto === "TCP" ? (idx < 4 ? "text-[#ff9f6e]" : idx < 6 ? "text-[#f5c66b]" : "") : "";
            return <span key={i} className={cx("mr-1", cls)}>{b}</span>;
          })}
          <span className="ml-2 text-[#a89a8c]">{row.map((b) => { const c = parseInt(b, 16); return c >= 32 && c < 127 ? String.fromCharCode(c) : "."; }).join("")}</span>
        </div>
      ))}
    </pre>
  );
}

export function XRay() {
  const [recs, setRecs] = useState<XrayRecord[]>([]);
  const [feed, setFeed] = useState<XrayFeed | null>(null);
  const [rate, setRate] = useState({ pps: 0, bps: 0 });
  const [paused, setPaused] = useState(false);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [sel, setSel] = useState<XrayRecord | null>(null);
  const [denied, setDenied] = useState<string | null>(null);
  const since = useRef(0);
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  const prev = useRef<{ t: number; p: number; b: number } | null>(null);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const r = await gatewayApi.xray(since.current);
        if (stop) return;
        since.current = r.head;
        setFeed(r);
        const p = r.totals.tcp.in.packets + r.totals.tcp.out.packets + r.totals.udp.in.packets + r.totals.udp.out.packets;
        const b = r.totals.tcp.in.bytes + r.totals.tcp.out.bytes + r.totals.udp.in.bytes + r.totals.udp.out.bytes;
        const now = Date.now();
        if (prev.current) {
          const dt = (now - prev.current.t) / 1000;
          setRate({ pps: Math.max(0, (p - prev.current.p) / dt), bps: Math.max(0, (b - prev.current.b) / dt) });
        }
        prev.current = { t: now, p, b };
        if (!pausedRef.current && r.records.length) setRecs((old) => [...r.records.slice().reverse(), ...old].slice(0, 500));
      } catch (e) {
        if (e instanceof HttpError && e.status === 403) {
          setDenied("X-ray only works on the device running NEXORA (it would otherwise show other people's traffic passing through this node).");
          return;
        }
      }
      if (!stop) setTimeout(tick, 700);
    };
    void tick();
    return () => void (stop = true);
  }, []);

  const shown = useMemo(
    () => recs.filter((r) => filter === "all" || r.proto === filter || r.channel === filter),
    [recs, filter],
  );

  if (denied) return <p className="rounded-2xl border border-line bg-surface p-4 text-sm text-muted">{denied}</p>;

  const tot = feed?.totals;
  return (
    <div className="space-y-3">
      <section className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          ["TCP sent", tot?.tcp.out],
          ["TCP received", tot?.tcp.in],
          ["UDP sent", tot?.udp.out],
          ["UDP received", tot?.udp.in],
        ].map(([label, v]) => (
          <div key={label as string} className="rounded-2xl border border-line bg-surface p-3">
            <div className="text-[11px] uppercase tracking-wide text-muted">{label as string}</div>
            <div className="text-lg font-bold">{(v as any)?.packets ?? 0} <span className="text-xs font-normal text-muted">pkts</span></div>
            <div className="text-xs text-muted">{fmtBytes((v as any)?.bytes ?? 0)}</div>
          </div>
        ))}
      </section>

      <section className="rounded-2xl border border-line bg-surface" data-no-tilt>
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-2">
          {FILTERS.map((f) => (
            <button key={f.id} onClick={() => setFilter(f.id)} className={cx("h-8 rounded-full px-3 text-xs font-semibold", filter === f.id ? "chip-active" : "bg-elevated text-muted")}>
              {f.label}
            </button>
          ))}
          <span className="ml-auto text-xs text-muted">{rate.pps.toFixed(1)} pkt/s · {fmtBytes(Math.round(rate.bps))}/s</span>
          <Button variant="subtle" className="h-8 px-3" onClick={() => setPaused((p) => !p)} aria-label={paused ? "Resume" : "Pause"}>
            {paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
          </Button>
          <Button variant="subtle" className="h-8 px-3" onClick={() => (setRecs([]), setSel(null))} aria-label="Clear"><Trash2 className="h-4 w-4" /></Button>
        </div>
        {shown.length === 0 ? (
          <p className="p-4 text-sm text-muted">Waiting for packets… UDP discovery heartbeats appear every few seconds; send a message to someone nearby to see TCP frames.</p>
        ) : (
          <ul className="max-h-[420px] divide-y divide-line overflow-y-auto">
            {shown.map((r) => (
              <li key={r.seq}>
                <button onClick={() => setSel(sel?.seq === r.seq ? null : r)} className={cx("flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-elevated/60", sel?.seq === r.seq && "bg-elevated")}>
                  {r.dir === "out" ? <ArrowUpRight className="h-4 w-4 shrink-0 text-primary" /> : <ArrowDownLeft className="h-4 w-4 shrink-0 text-secondary" />}
                  <span className={cx("w-9 shrink-0 rounded px-1 text-center text-[10px] font-bold text-white", r.proto === "TCP" ? "bg-[#c4623a]" : "bg-[#4f8062]")}>{r.proto}</span>
                  <span className="w-28 shrink-0 truncate font-semibold">{r.type}</span>
                  <span className="hidden min-w-0 flex-1 truncate text-muted sm:block">{r.dir === "out" ? "→" : "←"} {r.remote}</span>
                  <span className="ml-auto shrink-0 tabular-nums text-muted">{fmtBytes(r.size)}</span>
                  <span className="hidden shrink-0 tabular-nums text-muted md:block">{time(r.at)}</span>
                </button>
                {sel?.seq === r.seq && (
                  <div className="space-y-3 bg-elevated/40 px-3 pb-3 pt-1 text-xs">
                    {explain[r.type] && <p className="text-muted">{explain[r.type]}</p>}
                    <div className="text-muted">{r.proto} {r.dir === "out" ? "sent" : "received"} · local {r.local} {r.dir === "out" ? "→" : "←"} remote {r.remote} · {r.channel} · {time(r.at)}</div>
                    <Wire r={r} />
                    <div>
                      <div className="mb-1 font-semibold">{r.proto === "TCP" ? "Decoded header" : "Decoded fields"}</div>
                      <pre className="max-h-56 overflow-auto rounded-lg bg-surface p-2 font-mono text-[11px] leading-4">{JSON.stringify(r.fields, null, 2)}</pre>
                    </div>
                    <div>
                      <div className="mb-1 font-semibold">Bytes on the wire {r.proto === "TCP" && <span className="font-normal text-muted">(orange = 4-byte length, yellow = header length)</span>}</div>
                      <Hex r={r} />
                    </div>
                    {r.note && <p className="text-muted">🔒 {r.note}</p>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="text-xs text-muted">Privacy: message text, passwords, tokens, keys and call setup data are never captured — only headers and sizes. Recording only runs while this page is open.</p>
    </div>
  );
}
