import { useSearchParams } from "react-router-dom";
import { Gauge, ScanSearch, Share2 } from "lucide-react";
import { useSession } from "@/stores/session";
import { cx } from "@/components/ui";
import { InstallPrompt } from "@/features/download/InstallPrompt";
import { CloudOnlyMap, NetMap } from "./NetMap";
import { XRay } from "./XRay";
import { SpeedDuel } from "./SpeedDuel";

const TABS = [
  { id: "map", label: "Network map", icon: Share2, blurb: "Every nearby Nexora device, the links between them with live ping, and each message hopping across." },
  { id: "xray", label: "X-ray", icon: ScanSearch, blurb: "The real TCP frames and UDP packets this device sends and receives, decoded byte by byte." },
  { id: "speed", label: "Speed duel", icon: Gauge, blurb: "Send the same data over direct TCP, direct UDP and the cloud, and watch which wins." },
] as const;
type TabId = (typeof TABS)[number]["id"];

export default function NetLabPage() {
  const [params, setParams] = useSearchParams();
  const tab = (TABS.find((t) => t.id === params.get("tab"))?.id ?? "map") as TabId;
  const onWeb = !useSession((s) => s.gateway);
  const local = !!useSession((s) => s.localUser);
  const current = TABS.find((t) => t.id === tab)!;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4 p-3 sm:p-4">
      <header>
        <h1 className="text-2xl font-bold">Network Lab</h1>
        <p className="text-sm text-muted">See the networking behind Nexora: real TCP, real UDP, measured live.</p>
      </header>
      <nav className="flex gap-1 overflow-x-auto rounded-2xl bg-elevated/60 p-1" aria-label="Network Lab">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setParams({ tab: t.id }, { replace: true })}
            className={cx("flex h-10 shrink-0 items-center gap-2 rounded-xl px-3 text-sm font-semibold", tab === t.id ? "bg-surface text-text shadow" : "text-muted")}
            aria-current={tab === t.id ? "page" : undefined}
          >
            <t.icon className="h-4 w-4" /> {t.label}
          </button>
        ))}
      </nav>
      <p className="text-sm text-muted">{current.blurb}</p>

      {tab === "map" && (onWeb ? <><CloudOnlyMap /><InstallPrompt feature="The live device map" /></> : local ? <NetMap /> : <NeedsLocal />)}
      {tab === "xray" && (onWeb ? <InstallPrompt feature="Packet X-ray" /> : local ? <XRay /> : <NeedsLocal />)}
      {tab === "speed" && <SpeedDuel onWeb={onWeb || !local} />}
    </div>
  );
}

const NeedsLocal = () => <p className="rounded-2xl border border-line bg-surface p-4 text-sm text-muted">Waiting for this device's Nexora node… (sign in on this device to use the local network features)</p>;
