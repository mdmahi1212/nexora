import { useEffect } from "react";
import { NavLink, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Activity as ActivityIcon, ArrowLeftRight, Cable, FolderSync as FolderSyncIcon, Network as NetworkIcon, Settings as SettingsIcon, LayoutDashboard, MessageSquare, MonitorSmartphone } from "lucide-react";
import { ErrorState, Spinner, cx } from "@/components/ui";
import { startLb, stopLb, useLb } from "./stores/connections";
import { useSession } from "@/stores/session";
import { InstallPrompt } from "@/features/download/InstallPrompt";
import { StatePill } from "./components/bits";
import Overview from "./pages/Overview";
import Devices from "./pages/Devices";
import ActivityPage from "./pages/Activity";
import Messages from "./pages/Messages";
import Transfers from "./pages/Transfers";
import FolderSync from "./pages/FolderSync";
import NetworkPage from "./pages/Network";
import SettingsPage from "./pages/Settings";

const SUB = [
  { to: "overview", label: "Overview", icon: LayoutDashboard },
  { to: "devices", label: "Devices", icon: MonitorSmartphone },
  { to: "messages", label: "Messages", icon: MessageSquare },
  { to: "transfers", label: "File Transfer", icon: ArrowLeftRight },
  { to: "sync", label: "Folder Sync", icon: FolderSyncIcon },
  { to: "network", label: "Network", icon: NetworkIcon },
  { to: "activity", label: "Activity", icon: ActivityIcon },
  { to: "settings", label: "Settings", icon: SettingsIcon },
];

/** LinkBridge: an app inside the app — its own sub-navigation, store and status pill. */
export default function LinkBridgeLayout() {
  const { phase, reason, status, peers } = useLb();
  useEffect(() => {
    void startLb();
    return () => stopLb();
  }, []);
  const loc = useLocation();
  const here = SUB.find((s) => loc.pathname.startsWith(`/linkbridge/${s.to}`))?.label ?? "Overview";
  const best = peers.find((p) => p.connection.state?.startsWith("CONNECTED"))?.connection;

  if (phase === "loading") return <div className="flex h-full items-center justify-center"><Spinner label="Opening LinkBridge…" /></div>;
  if (phase === "unavailable" && (reason === "web" || !useSession.getState().gateway))
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6" data-testid="lb-unavailable">
        <h1 className="text-3xl font-bold tracking-tight">LinkBridge</h1>
        <p className="text-muted">Connect your own computers directly — encrypted chat, file and folder transfer, folder sync — on your network or across the internet.</p>
        <InstallPrompt feature="LinkBridge" />
      </div>
    );
  if (phase === "unavailable")
    return (
      <div className="mx-auto max-w-lg p-8 text-center" data-testid="lb-unavailable">
        <Cable className="mx-auto mb-3 h-10 w-10 text-primary" />
        <h1 className="mb-2 text-lg font-bold">LinkBridge isn't available here</h1>
        <p className="mb-4 text-sm text-muted">{reason}</p>
        <p className="text-sm text-muted">
          LinkBridge connects computers directly, so it runs only on a computer with the NEXORA gateway. On that computer open{" "}
          <code className="text-text">http://localhost:8765/linkbridge</code>. Phones and the website can't use it (browsers can't open raw sockets).
        </p>
      </div>
    );
  if (phase === "error") return <ErrorState message={reason || "LinkBridge error"} onRetry={() => void useLb.getState().refresh()} />;

  return (
    <div className="flex h-full min-w-0 flex-col lg:flex-row">
      <nav aria-label="LinkBridge" className="shrink-0 border-b border-line bg-surface lg:w-52 lg:border-b-0 lg:border-r">
        <div className="hidden px-4 pb-2 pt-4 lg:block">
          <div className="text-[11px] font-semibold uppercase tracking-widest text-secondary">LinkBridge</div>
          <div className="truncate text-xs text-muted">{status?.device.name}</div>
        </div>
        <ul className="flex gap-1 overflow-x-auto p-2 lg:flex-col">
          {SUB.map((s) => (
            <li key={s.to}>
              <NavLink to={`/linkbridge/${s.to}`} className={({ isActive }) => cx("flex h-10 items-center gap-2 whitespace-nowrap rounded-xl px-3 text-sm", isActive ? "chip-active font-medium" : "text-muted hover:bg-elevated/60")}>
                <s.icon className="h-4 w-4" /> {s.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <header className="flex items-center gap-2 border-b border-line px-4 py-2 text-xs text-muted">
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-1.5 truncate text-sm">
            <span className="hidden sm:inline">NEXORA</span><span className="hidden opacity-50 sm:inline">›</span><span>LinkBridge</span><span className="opacity-50">›</span>
            <b className="text-text">{here}</b>
          </nav>
          <span className="ml-3 hidden items-center gap-1.5 rounded-full bg-white/50 px-2 py-0.5 sm:inline-flex">
            <span className={cx("h-2 w-2 rounded-full", status?.running ? "animate-pulse bg-secondary" : "bg-danger")} /> {status?.running ? "running" : "stopped"}
          </span>
          <span className="ml-auto shrink-0 whitespace-nowrap">{best ? <StatePill state={best.state} relayed={best.relayed} /> : <StatePill state="OFFLINE" />}</span>
        </header>
        <div className="mx-auto max-w-5xl p-4">
          <Routes>
            <Route index element={<Navigate to="overview" replace />} />
            <Route path="overview" element={<Overview />} />
            <Route path="devices" element={<Devices />} />
            <Route path="messages" element={<Messages />} />
            <Route path="transfers" element={<Transfers />} />
            <Route path="sync" element={<FolderSync />} />
            <Route path="network" element={<NetworkPage />} />
            <Route path="activity" element={<ActivityPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="overview" replace />} />
          </Routes>
        </div>
      </div>
    </div>
  );
}
