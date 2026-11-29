import { Suspense, lazy, useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { Activity, Moon, Network, Sun, Bell, Cable, Download, Map as MapIcon, Radar, Bookmark, CalendarDays, Film, ShoppingBag, ChevronsLeft, ChevronsRight, Compass, Home, Menu, MessageCircle, Plus, Search, Settings, User, Users, X } from "lucide-react";
import { Spinner, cx } from "@/components/ui";
import { APP_NAME } from "@/lib/config";
import { useTheme } from "@/lib/theme";
import { cloudEnabled } from "@/lib/cloudApi";
import { setNetMode, startChat, stopChat, useNet } from "@/network/chatService";
import type { NetMode } from "@/network/NetworkManager";
import { startSocialLive, stopSocialLive, useSocialLive } from "@/services/social/live";
import { useChat } from "@/stores/chat";
import { myId, useSession } from "@/stores/session";
import { Toaster } from "@/features/social/common/toast";
import { LiveCenter } from "@/features/live/LiveCenter";
const RightRail = lazy(() => import("@/features/social/common/RightRail"));

/** Network route pill — same NetworkManager state as the chat badge, visible on every screen. */
export function NetPill({ className }: { className?: string }) {
  const state = useNet((s) => s.state);
  const queued = useNet((s) => s.outboxTotal);
  const [label, tone] =
    state === "LOCAL_READY" || state === "LOCAL_ACTIVE"
      ? ["LOCAL · TCP", "bg-secondary/15 text-secondary"]
      : state === "CLOUD_ACTIVE"
        ? ["CLOUD", "bg-primary/15 text-primary"]
        : state === "SYNCING"
          ? ["SYNCING", "bg-warn/15 text-warn"]
          : state === "OFFLINE"
            ? [`OFFLINE${queued ? ` · ${queued} queued` : ""}`, "bg-danger/15 text-danger"]
            : ["CHECKING", "bg-elevated text-muted"];
  return (
    <Link to="/diagnostics" title="Network route (open diagnostics)" className={cx("inline-flex min-h-11 items-center", className)} data-testid="net-pill">
      <span className={cx("inline-flex h-7 items-center rounded-full px-2.5 text-[11px] font-semibold tracking-wide", tone)}>{label}</span>
    </Link>
  );
}

const MODES: { id: NetMode; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Use the internet when available, nearby devices when not" },
  { id: "online", label: "Online", hint: "Internet only (cloud)" },
  { id: "offline", label: "Offline", hint: "Nearby devices only, no internet (same Wi-Fi or hotspot)" },
];

/** The user's choice of how to communicate: Auto / Online / Offline. */
export function NetModeSwitch({ className }: { className?: string }) {
  const mode = useNet((s) => s.mode);
  const onWeb = !useSession((s) => s.gateway);
  return (
    <div className={className}>
    <div role="radiogroup" aria-label="Connection mode" className="flex rounded-2xl bg-white/45 p-1 text-xs font-semibold shadow-inner" data-testid="net-mode">
      {MODES.map((m) => (
        <button
          key={m.id}
          role="radio"
          aria-checked={mode === m.id}
          title={m.hint}
          onClick={() => setNetMode(m.id)}
          className={cx("min-h-9 flex-1 rounded-xl px-2", mode === m.id ? "chip-active" : "text-sage-deep hover:bg-white/50")}
        >
          {m.label}
        </button>
      ))}
    </div>
    {onWeb && mode === "offline" && (
      <Link to="/download" className="mt-1 block rounded-xl bg-white/50 px-2 py-1.5 text-center text-[11px] font-semibold text-sage-deep hover:bg-white/70">
        Offline needs the app — get it ↓
      </Link>
    )}
    </div>
  );
}

function useUnreadChats() {
  const me = myId();
  return useChat((s) => Object.values(s.conversations).filter((c) => c.last_message && c.last_message.sender_id !== me && c.last_message.delivery_status !== "READ").length);
}

interface NavItem {
  to: string;
  label: string;
  icon: typeof Home;
  badge?: number;
  social?: boolean;
}

function useNav(): NavItem[] {
  const onWeb = !useSession((s) => s.gateway); // no Nexora gateway behind this page → it's the website
  const unreadChats = useUnreadChats();
  const unread = useSocialLive((s) => s.unread);
  const username = useSession((s) => s.cloudUser?.username);
  return [
    { to: "/", label: "Home", icon: Home, social: true },
    { to: "/messages", label: "Messages", icon: MessageCircle, badge: unreadChats },
    { to: "/nearby", label: "People Near Me", icon: Radar },
    { to: "/map", label: "Friends map", icon: MapIcon },
    { to: "/discover", label: "Discover", icon: Compass, social: true },
    { to: "/search", label: "Search", icon: Search, social: true },
    { to: "/communities", label: "Communities", icon: Users, social: true },
    { to: "/videos", label: "Videos", icon: Film, social: true },
    { to: "/events", label: "Events", icon: CalendarDays, social: true },
    { to: "/marketplace", label: "Marketplace", icon: ShoppingBag, social: true },
    { to: "/notifications", label: "Notifications", icon: Bell, badge: unread, social: true },
    { to: "/saved", label: "Saved", icon: Bookmark, social: true },
    { to: username ? `/u/${username}` : "/settings", label: "Profile", icon: User, social: true },
    { to: "/settings", label: "Settings", icon: Settings },
    { to: "/netlab", label: "Network Lab", icon: Network },
    { to: "/diagnostics", label: "Diagnostics", icon: Activity },
    { to: "/linkbridge", label: "LinkBridge", icon: Cable },
    ...(onWeb ? [{ to: "/download", label: "Get the app", icon: Download }] : []),
  ];
}

const Badge = ({ n }: { n?: number }) =>
  n ? <span className="ml-auto min-w-5 rounded-full bg-danger px-1.5 text-center text-[11px] font-bold leading-5 text-white" aria-label={`${n} unread`}>{n > 99 ? "99+" : n}</span> : null;

function Sidebar() {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("nav:collapsed") === "1");
  const social = !!useSession((s) => s.cloudUser) && cloudEnabled();
  const items = useNav().filter((i) => social || !i.social);
  return (
    <div className={cx("hidden h-full shrink-0 p-3 pr-0 transition-[width] duration-300 motion-reduce:transition-none lg:block", collapsed ? "w-[92px]" : "w-[268px]")}>
    <nav aria-label="Main" data-no-tilt className="grad-sage flex h-full flex-col overflow-hidden rounded-[28px] shadow-[0_20px_50px_-30px_rgb(63_97_80/0.7)]">
      <div className="flex h-20 items-center gap-3 px-4">
        <img src="/brand/icon-192.png" alt="" width={44} height={44} className="h-11 w-11 shrink-0 rounded-[14px] shadow-[0_10px_24px_-10px_rgb(139_92_246/0.8)]" />
        {!collapsed && (
          <span className="min-w-0 leading-tight">
            <span className="block text-lg font-bold tracking-tight text-espresso">{APP_NAME}</span>
            <span className="block truncate text-xs text-sage-deep/80">Connect · Share · Belong</span>
          </span>
        )}
      </div>
      {!collapsed && <div className="px-5 pb-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-sage-deep/70">Connect</div>}
      <ul className="flex-1 space-y-1 overflow-y-auto px-3">
        {items.map((i) => (
          <li key={i.label}>
            <NavLink
              to={i.to}
              end={i.to === "/"}
              title={collapsed ? i.label : undefined}
              className={({ isActive }) => cx("group relative flex h-11 items-center gap-3 rounded-2xl px-3 text-sm font-medium", isActive ? "bg-[#fff8ef] text-espresso shadow-[0_8px_18px_-10px_rgb(58_42_32/0.45)]" : "text-sage-deep hover:translate-x-0.5 hover:bg-white/40")}
            >
              <i.icon className="h-5 w-5 shrink-0 transition-transform group-hover:scale-110" />
              {!collapsed && <span className="flex-1">{i.label}</span>}
              {collapsed ? !!i.badge && <span className="absolute right-2 top-2 h-2.5 w-2.5 rounded-full bg-danger" aria-label={`${i.badge} unread`} /> : <Badge n={i.badge} />}
            </NavLink>
          </li>
        ))}
      </ul>
      {!collapsed && <NetModeSwitch className="mx-3 mt-2" />}
      <div className="flex items-center gap-2 p-3">
        {!collapsed && <NetPill />}
        {!collapsed && <ThemeToggle className="text-sage-deep hover:bg-white/50" />}
        <button aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={() => (setCollapsed(!collapsed), localStorage.setItem("nav:collapsed", collapsed ? "0" : "1"))} className="ml-auto flex h-9 w-9 items-center justify-center rounded-xl text-sage-deep hover:bg-white/50">
          {collapsed ? <ChevronsRight className="h-4 w-4" /> : <ChevronsLeft className="h-4 w-4" />}
        </button>
      </div>
    </nav>
    </div>
  );
}

/** Quick light/dark switch (Settings → Appearance also offers "System"). */
function ThemeToggle({ className }: { className?: string }) {
  const dark = useTheme((t) => t.resolved === "dark");
  const toggle = useTheme((t) => t.toggle);
  return (
    <button aria-label={dark ? "Switch to light theme" : "Switch to dark theme"} title={dark ? "Light theme" : "Dark theme"} onClick={toggle}
      className={cx("flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted hover:bg-elevated", className)}>
      {dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
    </button>
  );
}

function MobileTopBar({ onMenu }: { onMenu: () => void }) {
  const unread = useSocialLive((s) => s.unread);
  const social = !!useSession((s) => s.cloudUser) && cloudEnabled();
  const nav = useNavigate();
  return (
    <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line bg-surface px-2 lg:hidden">
      <button aria-label="Open menu" onClick={onMenu} className="flex h-11 w-11 items-center justify-center rounded-xl text-muted hover:bg-elevated"><Menu className="h-5 w-5" /></button>
      <img src="/brand/icon-192.png" alt="" width={28} height={28} className="mr-1.5 h-7 w-7 rounded-lg" />
      <span className="text-base font-bold tracking-tight">{APP_NAME}</span>
      <NetPill className="ml-2" />
      <div className="ml-auto flex items-center">
        <ThemeToggle />
        {social && (
          <>
            <button aria-label="Create post" onClick={() => nav("/", { state: { compose: Date.now() } })} className="flex h-11 w-11 items-center justify-center rounded-xl text-muted hover:bg-elevated"><Plus className="h-5 w-5" /></button>
            <Link to="/notifications" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`} className="relative flex h-11 w-11 items-center justify-center rounded-xl text-muted hover:bg-elevated">
              <Bell className="h-5 w-5" />
              {unread > 0 && <span className="absolute right-1.5 top-1.5 min-w-4 rounded-full bg-danger px-1 text-center text-[10px] font-bold leading-4 text-white">{unread > 9 ? "9+" : unread}</span>}
            </Link>
          </>
        )}
      </div>
    </header>
  );
}

function BottomBar() {
  const social = !!useSession((s) => s.cloudUser) && cloudEnabled();
  const items = useNav();
  const pick = (labels: string[]) => labels.map((l) => items.find((i) => i.label === l)!).filter((i) => social || !i.social);
  const bar = pick(["Home", "Videos", "Messages", "Communities", "Profile"]);
  return (
    <nav aria-label="Primary" className="safe-bottom flex shrink-0 border-t border-line bg-surface pt-1 lg:hidden">
      {(bar.length ? bar : pick(["Messages", "Settings"])).map((i) => (
        <NavLink key={i.label} to={i.to} end={i.to === "/"} className={({ isActive }) => cx("relative flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 text-[11px]", isActive ? "text-primary" : "text-muted")}>
          <i.icon className="h-5 w-5" />
          {i.label}
          {!!i.badge && <span className="absolute right-[calc(50%-18px)] top-1 h-2.5 w-2.5 rounded-full bg-danger" aria-label={`${i.badge} unread`} />}
        </NavLink>
      ))}
    </nav>
  );
}

function Drawer({ onClose }: { onClose: () => void }) {
  const social = !!useSession((s) => s.cloudUser) && cloudEnabled();
  const items = useNav().filter((i) => social || !i.social);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 bg-black/60 lg:hidden" onClick={onClose}>
      <nav aria-label="Menu" className="h-full w-72 max-w-[85vw] overflow-y-auto border-r border-line bg-surface p-2" onClick={(e) => e.stopPropagation()}>
        <div className="flex h-12 items-center px-2">
          <img src="/brand/icon-192.png" alt="" width={28} height={28} className="mr-2 h-7 w-7 rounded-lg" />
          <span className="flex-1 font-bold">{APP_NAME}</span>
          <ThemeToggle />
          <button aria-label="Close menu" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-xl hover:bg-elevated"><X className="h-5 w-5" /></button>
        </div>
        <NetModeSwitch className="mx-1 mb-2" />
        {items.map((i) => (
          <NavLink key={i.label} to={i.to} end={i.to === "/"} onClick={onClose} className={({ isActive }) => cx("flex h-12 items-center gap-3 rounded-xl px-3 text-sm", isActive ? "bg-elevated" : "hover:bg-elevated/60")}>
            <i.icon className="h-5 w-5" /> {i.label}
            <Badge n={i.badge} />
          </NavLink>
        ))}
      </nav>
    </div>
  );
}

/** Social pages scroll inside this container (the body itself doesn't scroll). */
export function ScrollPage({ children, rail = true }: { children: ReactNode; rail?: boolean }) {
  return (
    <div className="flex h-full min-w-0">
      <div id="main-scroll" className="h-full min-w-0 flex-1 overflow-y-auto">
        <Suspense fallback={<Spinner label="Loading…" />}>{children}</Suspense>
      </div>
      {rail && (
        <Suspense fallback={null}>
          <RightRail />
        </Suspense>
      )}
    </div>
  );
}

export function MainLayout() {
  const [drawer, setDrawer] = useState(false);
  const loc = useLocation();
  const social = !!useSession((s) => s.cloudUser) && cloudEnabled();
  useEffect(() => setDrawer(false), [loc.pathname]);
  useEffect(() => {
    void startChat();
    return () => {
      stopChat();
      useChat.getState().reset();
    };
  }, []);
  useEffect(() => {
    if (!social) return;
    startSocialLive();
    return () => stopSocialLive();
  }, [social]);

  return (
    <div className="flex h-full overflow-hidden">
      <Sidebar />
      <div className="flex h-full min-w-0 flex-1 flex-col">
        <MobileTopBar onMenu={() => setDrawer(true)} />
        <main className="min-h-0 flex-1">
          <Outlet />
        </main>
        <BottomBar />
        <LiveCenter />
      </div>
      {drawer && <Drawer onClose={() => setDrawer(false)} />}
      <Toaster />
    </div>
  );
}
