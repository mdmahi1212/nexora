import { useState, type FormEvent } from "react";
import { Cloud, Router, ShieldCheck, Wifi } from "lucide-react";
import { Button, Input, cx } from "@/components/ui";
import { useSession } from "@/stores/session";
import { cloudEnabled } from "@/lib/cloudApi";
import { errorText } from "@/lib/http";
import { APP_NAME } from "@/lib/config";

export function AuthScreen() {
  const gateway = useSession((s) => s.gateway);
  const needsRelogin = useSession((s) => s.needsRelogin);
  const pairingSecret = useSession((s) => s.pairingSecret);
  const pairedGatewayName = useSession((s) => s.pairedGatewayName);
  const needCode = !!gateway?.pairing_required && !pairingSecret;
  const [code, setCode] = useState("");
  const { loginCloud, registerCloud, startLocalOnly } = useSession.getState();
  const hasCloud = cloudEnabled();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [localName, setLocalName] = useState("");
  const [busy, setBusy] = useState<null | "cloud" | "local">(null);
  const [error, setError] = useState<string | null>(null);

  async function submitCloud(e: FormEvent) {
    e.preventDefault();
    setBusy("cloud");
    setError(null);
    try {
      if (mode === "login") await loginCloud(username.trim(), password);
      else await registerCloud(username.trim(), password, displayName.trim());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function submitLocal(e: FormEvent) {
    e.preventDefault();
    setBusy("local");
    setError(null);
    try {
      await startLocalOnly(localName.trim(), needCode ? code : undefined);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex h-full items-center justify-center overflow-y-auto p-4">
      <div className="w-full max-w-md py-8">
        <div className="mb-8 text-center">
          <div className="relative mx-auto mb-6 h-24 w-24">
            <div className="orb absolute inset-0" />
            <div className="absolute inset-0 flex items-center justify-center text-3xl font-black text-white drop-shadow">N</div>
            <div className="absolute -inset-3 animate-spin-slow rounded-full border border-dashed border-primary/30" />
          </div>
          <h1 className="text-gradient text-4xl font-extrabold tracking-tight">{APP_NAME}</h1>
          <p className="mt-1 text-sm text-muted">One chat. Your local network when you're together, the cloud when you're not.</p>
        </div>

        <div className="mb-4 flex flex-wrap justify-center gap-2 text-xs">
          <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1", gateway ? "bg-secondary/15 text-secondary" : "bg-elevated text-muted")}>
            <Router className="h-3.5 w-3.5" />
            {gateway ? `Gateway: ${gateway.gateway_name}` : "No local gateway on this page"}
          </span>
          <span className={cx("inline-flex items-center gap-1.5 rounded-full px-2.5 py-1", hasCloud ? "bg-primary/15 text-primary" : "bg-elevated text-muted")}>
            <Cloud className="h-3.5 w-3.5" />
            {hasCloud ? "Cloud available" : "Cloud not configured"}
          </span>
        </div>

        {needsRelogin && (
          <div className="mb-4 rounded-xl border border-warn/30 bg-warn/10 p-3 text-sm text-warn">Your session expired. Please sign in again.</div>
        )}
        {error && (
          <div className="mb-4 rounded-xl border border-danger/30 bg-danger/10 p-3 text-sm text-danger" role="alert">
            {error}
          </div>
        )}

        {hasCloud && (
          <form onSubmit={submitCloud} className="rounded-2xl border border-line bg-surface p-5">
            <div className="mb-4 grid grid-cols-2 gap-1 rounded-xl bg-bg p-1">
              {(["login", "register"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={cx("h-9 rounded-lg text-sm font-medium transition-colors", mode === m ? "bg-elevated text-text" : "text-muted hover:text-text")}
                >
                  {m === "login" ? "Sign in" : "Create account"}
                </button>
              ))}
            </div>
            <div className="space-y-3">
              <Input label="Username" name="username" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required minLength={3} maxLength={32} pattern="[a-zA-Z0-9_.]+" title="Letters, digits, _ and ." />
              {mode === "register" && (
                <Input label="Display name" name="display_name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={64} placeholder="How others see you" />
              )}
              <Input label="Password" name="password" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
              <Button type="submit" className="w-full" loading={busy === "cloud"} disabled={!!busy}>
                {mode === "login" ? "Sign in" : "Create account"}
              </Button>
            </div>
            <p className="mt-3 flex items-center gap-1.5 text-xs text-muted">
              <ShieldCheck className="h-3.5 w-3.5" /> Passwords are hashed with PBKDF2-SHA256. Messages are not end-to-end encrypted.
            </p>
          </form>
        )}

        {gateway && (
          <form onSubmit={submitLocal} className="mt-4 rounded-2xl border border-line bg-surface p-5">
            <div className="mb-3 flex items-center gap-2 text-sm font-semibold">
              <Wifi className="h-4 w-4 text-secondary" /> Local network only
            </div>
            <p className="mb-3 text-xs text-muted">No internet needed. Chat with people on this network through the gateway's TCP broker.</p>
            {pairedGatewayName && <p className="mb-3 rounded-lg bg-secondary/10 px-3 py-2 text-xs text-secondary">QR scanned — this device will be paired with {pairedGatewayName}.</p>}
            {needCode && (
              <div className="mb-2">
                <Input name="pair_code" label="Pairing code (shown on the gateway computer at /pair)" placeholder="ABCD2345" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={8} minLength={8} required className="font-mono tracking-widest" />
              </div>
            )}
            <div className="flex gap-2">
              <div className="flex-1">
                <Input name="local_name" aria-label="Display name" placeholder="Your name" value={localName} onChange={(e) => setLocalName(e.target.value)} required maxLength={64} />
              </div>
              <Button type="submit" variant="subtle" loading={busy === "local"} disabled={!!busy}>
                Continue
              </Button>
            </div>
          </form>
        )}

        {!hasCloud && !gateway && (
          <div className="rounded-2xl border border-line bg-surface p-5 text-sm text-muted">
            Neither the cloud API nor a local gateway is reachable from this page. Start the gateway and open{" "}
            <code className="text-text">http://&lt;LAN-IP&gt;:8765</code>.
          </div>
        )}
      </div>
    </div>
  );
}
