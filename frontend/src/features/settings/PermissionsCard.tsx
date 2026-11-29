import { useEffect, useState } from "react";
import { Bell, Camera, MapPin, Mic } from "lucide-react";
import { Button } from "@/components/ui";
import { permissionState, requestPermission, type PermName } from "@/lib/native";

const ROWS: { p: PermName; icon: typeof Mic; label: string; why: string }[] = [
  { p: "microphone", icon: Mic, label: "Microphone", why: "calls, walkie-talkie, voice notes" },
  { p: "camera", icon: Camera, label: "Camera", why: "video calls" },
  { p: "geolocation", icon: MapPin, label: "Location", why: "People Near Me (around me), friends map" },
  { p: "notifications", icon: Bell, label: "Notifications", why: "messages and incoming calls when Nexora is in the background" },
];

/** What Nexora may use, with one-tap requests. Shared by Settings and the first-run prompt. */
export function PermissionsCard({ onDone }: { onDone?: () => void }) {
  const [st, setSt] = useState<Record<string, string>>({});
  const refresh = () => void Promise.all(ROWS.map(async (r) => [r.p, await permissionState(r.p)] as const)).then((e) => setSt(Object.fromEntries(e)));
  useEffect(refresh, []);
  const allowAll = async () => {
    for (const r of ROWS) if (st[r.p] !== "granted") await requestPermission(r.p);
    refresh();
    onDone?.();
  };
  return (
    <section className="rounded-2xl border border-line bg-surface p-4" data-testid="permissions">
      <div className="mb-2 flex items-center gap-2">
        <h2 className="font-semibold">Permissions</h2>
        <Button className="ml-auto h-9" onClick={() => void allowAll()}>Allow all</Button>
      </div>
      <ul className="space-y-2">
        {ROWS.map((r) => (
          <li key={r.p} className="flex items-center gap-3 text-sm">
            <r.icon className="h-5 w-5 text-primary" />
            <div className="min-w-0 flex-1">
              <div className="font-medium">{r.label}</div>
              <div className="text-xs text-muted">{r.why}</div>
            </div>
            {st[r.p] === "granted" ? (
              <span className="rounded-full bg-secondary/15 px-2 py-0.5 text-xs font-semibold text-secondary">Allowed</span>
            ) : st[r.p] === "denied" ? (
              <span className="text-xs text-danger">Blocked — allow it in system settings</span>
            ) : st[r.p] === "unsupported" ? (
              <span className="text-xs text-muted">Not available</span>
            ) : (
              <Button variant="subtle" className="h-8" onClick={() => void requestPermission(r.p).then(refresh)}>Allow</Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One-time onboarding sheet after sign-in. */
export function PermissionsPrompt() {
  const [open, setOpen] = useState(() => !localStorage.getItem("nexora.permsAsked"));
  if (!open) return null;
  const close = () => (localStorage.setItem("nexora.permsAsked", "1"), setOpen(false));
  return (
    <div className="fixed inset-0 z-[85] flex items-end justify-center bg-black/40 p-3 sm:items-center" role="dialog" aria-label="Permissions">
      <div className="w-full max-w-md rounded-3xl bg-[#fff8ef] p-4 shadow-2xl">
        <h2 className="mb-1 text-xl font-bold">Let Nexora do more</h2>
        <p className="mb-3 text-sm text-muted">Allow these so calls, voice notes, People Near Me and notifications work. You can change them later in Settings.</p>
        <PermissionsCard onDone={close} />
        <button onClick={close} className="mt-3 w-full text-center text-sm text-muted">Not now</button>
      </div>
    </div>
  );
}
