import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { lbApi } from "../services/api";
import type { AuditEvent } from "../types";

const KINDS = ["", "pairing", "trust", "connection", "transfer", "sync", "settings", "service"];

export default function ActivityPage() {
  const [kind, setKind] = useState("");
  const [events, setEvents] = useState<AuditEvent[]>([]);
  useEffect(() => {
    void lbApi.audit(kind, 500).then(setEvents);
  }, [kind]);
  const csv = () => {
    const rows = [["time", "kind", "peer", "detail"], ...events.map((e) => [new Date(e.ts).toISOString(), e.kind, e.peer_id || "", JSON.stringify(e.detail)])];
    const blob = new Blob([rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "linkbridge-activity.csv";
    a.click();
  };
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-bold">Activity</h1>
        <select aria-label="Filter" value={kind} onChange={(e) => setKind(e.target.value)} className="h-9 rounded-lg border border-line bg-elevated px-2 text-sm">
          {KINDS.map((k) => <option key={k} value={k}>{k || "all"}</option>)}
        </select>
        <Button variant="subtle" className="ml-auto h-9" onClick={csv}>Export CSV</Button>
      </div>
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-muted"><tr><th className="py-1">Time</th><th>Event</th><th>Device</th><th>Detail</th></tr></thead>
        <tbody>
          {events.map((e) => (
            <tr key={e.id} className="border-t border-line align-top">
              <td className="whitespace-nowrap py-1.5 pr-3 text-xs text-muted">{new Date(e.ts).toLocaleString()}</td>
              <td className="pr-3">{e.kind}</td>
              <td className="pr-3 font-mono text-[11px] text-muted">{e.peer_id?.slice(0, 8) || ""}</td>
              <td className="break-all text-xs text-muted">{Object.entries(e.detail).map(([k, v]) => `${k}=${v}`).join(" · ")}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {events.length === 0 && <p className="mt-4 text-sm text-muted">No events.</p>}
    </div>
  );
}
