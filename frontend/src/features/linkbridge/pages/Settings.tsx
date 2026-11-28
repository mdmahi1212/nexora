import { useEffect, useState } from "react";
import { Button, Input } from "@/components/ui";
import { lbApi } from "../services/api";
import type { LbSettings } from "../types";
import { Card, Fp } from "../components/bits";

export default function SettingsPage() {
  const [s, setS] = useState<LbSettings | null>(null);
  const [id, setId] = useState<{ device_id: string; fingerprint: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const load = () => void lbApi.settings().then((r) => (setS(r.settings), setId(r.identity)));
  useEffect(load, []);
  if (!s) return null;
  const set = <K extends keyof LbSettings>(k: K, v: LbSettings[K]) => setS({ ...s, [k]: v });
  const save = async () => {
    const r = await lbApi.saveSettings(s);
    setMsg(r.restart_required.length ? `Saved. Restart NEXORA to apply: ${r.restart_required.join(", ")}.` : "Saved.");
  };
  const toggle = (k: keyof LbSettings, label: string) => (
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!s[k]} onChange={(e) => set(k, e.target.checked as never)} /> {label}</label>
  );
  return (
    <div className="space-y-4" data-testid="lb-settings">
      <h1 className="text-lg font-bold">LinkBridge settings</h1>
      <Card title="This device">
        <Input label="Device name (shown to other computers)" value={s.device_name} onChange={(e) => set("device_name", e.target.value)} />
        {id && <div className="mt-2">Fingerprint: <Fp fp={id.fingerprint} /></div>}
        <Button variant="danger" className="mt-3 h-9" onClick={async () => {
          if (!confirm("Regenerate this device's identity? Every paired device will have to pair again.")) return;
          const r = await lbApi.regenerateIdentity();
          setMsg(r.ok ? `New fingerprint ${r.fingerprint}. All devices were un-paired.` : r.error || "failed");
          load();
        }}>Regenerate identity…</Button>
      </Card>
      <Card title="Discovery & ports">
        <div className="space-y-2">
          {toggle("discovery", "UDP discovery on")}
          {toggle("multicast", "Also use multicast (239.255.77.77)")}
          <div className="grid gap-2 sm:grid-cols-2">
            <Input label="Peer port (TCP)" type="number" value={s.peer_port} onChange={(e) => set("peer_port", Number(e.target.value))} />
            <Input label="Discovery port (UDP)" type="number" value={s.udp_port} onChange={(e) => set("udp_port", Number(e.target.value))} />
          </div>
          {toggle("show_peer_ips", "Show peer IP addresses in diagnostics")}
        </div>
      </Card>
      <Card title="Transfers & internet">
        <div className="space-y-2">
          <Input label="Save received files to" value={s.transfer_dir} onChange={(e) => set("transfer_dir", e.target.value)} />
          <Input label="Bandwidth limit (KB/s, 0 = unlimited)" type="number" value={s.bandwidth_kbps} onChange={(e) => set("bandwidth_kbps", Number(e.target.value))} />
          <label className="block text-sm">Relay when a direct connection is impossible
            <select value={s.relay_mode} onChange={(e) => set("relay_mode", e.target.value as LbSettings["relay_mode"])} className="mt-1 h-10 w-full rounded-xl border border-line bg-elevated px-2">
              <option value="worker">Cloudflare Worker relay (chat + small files)</option>
              <option value="selfhosted">Self-hosted relay (big files)</option>
              <option value="off">Off (direct only)</option>
            </select>
          </label>
          {s.relay_mode === "selfhosted" && <Input label="Self-hosted relay address (host:port)" value={s.relay_url} onChange={(e) => set("relay_url", e.target.value)} />}
        </div>
      </Card>
      <Card title="Notifications">
        <div className="space-y-2">{toggle("notify_messages", "New messages")}{toggle("notify_transfers", "Incoming files")}{toggle("notify_pairing", "Pairing requests")}</div>
      </Card>
      <p className="text-xs text-muted">Start NEXORA when you sign in to Windows: run <code>scripts\install-startup.ps1</code> once (optional).</p>
      <div className="flex items-center gap-3">
        <Button onClick={save}>Save settings</Button>
        {msg && <span className="text-sm text-muted" role="status">{msg}</span>}
      </div>
    </div>
  );
}
