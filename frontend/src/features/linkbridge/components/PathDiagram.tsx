import type { PathInfo } from "../types";

/** This device → [LAN | NAT → Internet → NAT | Relay] → Peer, with the active hop highlighted and RTT on the link. */
export function PathDiagram({ path, peerName }: { path: PathInfo | null; peerName: string }) {
  const kind = path?.kind;
  const lan = kind === "TCP" && !(path?.label || "").includes("internet");
  const relay = kind === "RELAY";
  const internet = kind === "QUIC" || (kind === "TCP" && !lan);
  const on = "var(--color-secondary, #2dd4bf)";
  const off = "var(--color-line, #33384a)";
  const hop = (x: number, label: string, active: boolean) => (
    <g key={label}>
      <rect x={x} y={34} width={92} height={34} rx={10} fill="none" stroke={active ? on : off} strokeWidth={active ? 2 : 1} />
      <text x={x + 46} y={55} textAnchor="middle" fontSize={11} fill="currentColor" opacity={active ? 1 : 0.5}>{label}</text>
    </g>
  );
  const line = (x1: number, x2: number, active: boolean) => <line x1={x1} y1={51} x2={x2} y2={51} stroke={active ? on : off} strokeWidth={active ? 2.5 : 1} strokeDasharray={active ? undefined : "4 4"} />;
  const nodes: [string, boolean][] = lan ? [["LAN", true]] : relay ? [["NAT", true], ["Relay", true], ["NAT", true]] : [["NAT", internet], ["Internet", internet], ["NAT", internet]];
  const w = 120 + nodes.length * 122 + 110;
  return (
    <svg viewBox={`0 0 ${w} 96`} className="h-24 w-full max-w-3xl text-text" role="img" aria-label={`Path to ${peerName}: ${path?.label || "not connected"}`}>
      {hop(8, "This device", !!kind)}
      {nodes.map(([label, act], i) => {
        const x = 130 + i * 122;
        return [line(100 + i * 122, x, act), hop(x, label, act)];
      })}
      {line(100 + nodes.length * 122, 130 + nodes.length * 122, !!kind)}
      {hop(130 + nodes.length * 122, peerName.slice(0, 12), !!kind)}
      <text x={w / 2} y={18} textAnchor="middle" fontSize={11} fill="currentColor" opacity={0.8}>
        {path?.label || "not connected"}{path?.rtt_ms != null ? ` · RTT ${path.rtt_ms} ms` : ""}
      </text>
      {relay && <text x={w / 2} y={88} textAnchor="middle" fontSize={10} fill="currentColor" opacity={0.7}>relayed — the relay only sees end-to-end encrypted data</text>}
    </svg>
  );
}
