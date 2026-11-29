import { useCallback, useEffect, useState } from "react";
import { PermissionsCard } from "./PermissionsCard";
import { InstallPrompt } from "@/features/download/InstallPrompt";
import { Link } from "react-router-dom";
import { ArrowLeft, LogOut, Monitor, MonitorSmartphone, Moon, QrCode, Settings, Smartphone, Sun, Trash2 } from "lucide-react";
import { useTheme, type ThemePref } from "@/lib/theme";
import { Avatar, Button, ErrorState, Input, Spinner, cx } from "@/components/ui";
import { gatewayApi, type Device, type Pairing } from "@/lib/gatewayApi";
import { errorText } from "@/lib/http";
import { useSession } from "@/stores/session";
import { Suspense, lazy } from "react";
const SocialSettings = lazy(() => import("@/features/social/settings/SocialSettings"));

function AppearanceCard() {
  const pref = useTheme((t) => t.pref);
  const set = useTheme((t) => t.set);
  const opts: { id: ThemePref; label: string; icon: typeof Sun }[] = [
    { id: "light", label: "Light", icon: Sun },
    { id: "dark", label: "Dark", icon: Moon },
    { id: "system", label: "System", icon: Monitor },
  ];
  return (
    <section className="rounded-2xl border border-line bg-surface p-4" data-testid="appearance">
      <h2 className="font-semibold">Appearance</h2>
      <p className="mb-3 text-xs text-muted">Dark uses the Nexora colours: deep navy with violet, magenta and cyan glow. "System" follows your device.</p>
      <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-2">
        {opts.map((o) => (
          <button key={o.id} role="radio" aria-checked={pref === o.id} onClick={() => set(o.id)}
            className={cx("flex h-11 items-center justify-center gap-2 rounded-xl text-sm font-semibold", pref === o.id ? "chip-active" : "bg-elevated text-muted hover:text-text")}>
            <o.icon className="h-4 w-4" /> {o.label}
          </button>
        ))}
      </div>
    </section>
  );
}

export function SettingsPage() {
  const { cloudUser, localUser, gateway, localLinkError, needsRelogin } = useSession();
  const user = cloudUser ?? localUser;

  return (
    <div className="flex h-full flex-col">
      <header className="flex min-h-16 items-center gap-2 border-b border-line bg-surface px-2 sm:px-4">
        <Link to="/" className="md:hidden" aria-label="Back">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl text-muted hover:bg-elevated">
            <ArrowLeft className="h-5 w-5" />
          </span>
        </Link>
        <Settings className="h-5 w-5 text-primary" />
        <h1 className="flex-1 font-semibold">Settings & devices</h1>
      </header>
      <div className="flex-1 overflow-y-auto p-3 sm:p-5">
        <div className="mx-auto max-w-2xl space-y-4">
          <AppearanceCard />
          <PermissionsCard />
          {user && (
            <section className="flex items-center gap-4 rounded-2xl border border-line bg-surface p-4">
              <Avatar id={user.id} name={user.display_name} size={56} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-lg font-semibold">{user.display_name}</div>
                <div className="text-xs text-muted">
                  {cloudUser ? `@${cloudUser.username} · cloud account` : "local-only profile"}
                  {localUser && cloudUser ? " · linked to this gateway" : ""}
                </div>
              </div>
              <Button variant="danger" onClick={() => void useSession.getState().logout()}>
                <LogOut className="h-4 w-4" /> Sign out
              </Button>
            </section>
          )}

          {needsRelogin && (
            <ErrorState message="Cloud session expired. LAN messages stay queued on the gateway; sign out and back in to resume sync." />
          )}

          {cloudUser && (
            <Suspense fallback={<Spinner />}>
              <SocialSettings />
            </Suspense>
          )}

          {gateway && !localUser && <PairThisDevice error={localLinkError} />}
          {gateway && localUser && <PairAPhone />}
          {gateway && localUser && <DeviceList />}
          {!gateway && (
            <InstallPrompt feature="Offline, LAN mode and nearby devices" />
          )}
        </div>
      </div>
    </div>
  );
}

function PairThisDevice({ error }: { error: string | null }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(error === "pairing_required" ? null : error);
  return (
    <section className="rounded-2xl border border-line bg-surface p-4">
      <h2 className="mb-1 flex items-center gap-2 font-semibold">
        <Smartphone className="h-4 w-4 text-secondary" /> Use LAN mode on this device
      </h2>
      <p className="mb-3 text-sm text-muted">Enter the 8-character code shown on the gateway computer at <code>/pair</code>, or scan its QR code.</p>
      {err && <p className="mb-2 text-sm text-danger">{err}</p>}
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr(null);
          try {
            await useSession.getState().pairThisDevice(code);
            location.reload();
          } catch (x) {
            setErr(errorText(x));
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="flex-1">
          <Input name="pair_code" aria-label="Pairing code" placeholder="ABCD2345" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={8} minLength={8} required className="font-mono tracking-widest" />
        </div>
        <Button type="submit" loading={busy}>
          Pair
        </Button>
      </form>
    </section>
  );
}

function PairAPhone() {
  const [p, setP] = useState<Pairing | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = p ? Math.max(0, Math.round((p.expires_at - now) / 1000)) : 0;

  return (
    <section className="rounded-2xl border border-line bg-surface p-4">
      <h2 className="mb-1 flex items-center gap-2 font-semibold">
        <QrCode className="h-4 w-4 text-secondary" /> Pair a phone
      </h2>
      <p className="mb-3 text-sm text-muted">The phone must be on the same Wi-Fi. Codes are single-use and expire after 5 minutes.</p>
      {err && <p className="mb-2 text-sm text-danger">{err}</p>}
      {p && left > 0 ? (
        <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
          <div className="w-52 rounded-xl bg-white p-2 [&_svg]:h-auto [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: p.qr_svg }} aria-label="Pairing QR code" />
          <div className="space-y-2 text-sm">
            <div>
              Code: <span className="font-mono text-xl font-bold tracking-widest text-secondary">{p.code}</span>
            </div>
            <div className="text-muted">
              Or open <code className="text-text">{p.url.split("/#")[0]}</code> and type the code.
            </div>
            <div className="text-muted">
              Expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}
            </div>
          </div>
        </div>
      ) : (
        <Button
          variant="subtle"
          onClick={async () => {
            setErr(null);
            try {
              setP(await gatewayApi.createPairing());
            } catch (e) {
              setErr(errorText(e));
            }
          }}
        >
          {p ? "Code expired — create a new one" : "Show pairing QR"}
        </Button>
      )}
    </section>
  );
}

function DeviceList() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    setErr(null);
    try {
      setDevices((await gatewayApi.devices()).devices);
    } catch (e) {
      setErr(errorText(e));
    }
  }, []);
  useEffect(() => void load(), [load]);

  return (
    <section className="rounded-2xl border border-line bg-surface p-4">
      <h2 className="mb-3 flex items-center gap-2 font-semibold">
        <MonitorSmartphone className="h-4 w-4 text-secondary" /> My devices on this gateway
      </h2>
      {err && <ErrorState message={err} onRetry={load} />}
      {!devices && !err && <Spinner />}
      <ul className="space-y-1">
        {devices?.map((d) => (
          <li key={d.id} className={cx("flex min-h-[56px] items-center gap-3 rounded-xl px-2 py-2", !!d.revoked_at && "opacity-50")}>
            <Smartphone className="h-5 w-5 text-muted" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm">
                {d.name} {d.current && <span className="ml-1 rounded bg-secondary/15 px-1.5 text-[10px] font-semibold text-secondary">THIS DEVICE</span>}
              </div>
              <div className="text-[11px] text-muted">
                {d.ip ?? "?"} · {d.paired_via === "host" ? "gateway computer" : d.paired_via === "pairing" ? "paired with QR/code" : "open mode"} ·{" "}
                {d.revoked_at ? "revoked" : `seen ${new Date(d.last_seen_at ?? d.created_at).toLocaleString()}`}
              </div>
            </div>
            {!d.revoked_at && !d.current && (
              <Button
                size="icon"
                variant="danger"
                aria-label={`Revoke ${d.name}`}
                onClick={async () => {
                  try {
                    await gatewayApi.revokeDevice(d.id);
                    await load();
                  } catch (e) {
                    setErr(errorText(e));
                  }
                }}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
