import { Link } from "react-router-dom";
import { Apple, ArrowLeft, Cable, Check, Cloud, Download, FolderSync, Globe, Monitor, Radio, ShieldCheck, Smartphone, Terminal, Wifi } from "lucide-react";
import { APP_NAME } from "@/lib/config";

const FILES = {
  windows: { href: "/downloads/NEXORA.exe", size: "≈ 27 MB" },
  android: { href: "/downloads/NEXORA.apk", size: "≈ 42 MB" },
  termux: { href: "/downloads/nexora-gateway.zip", size: "≈ 0.4 MB" },
};

const FEATURES = [
  { icon: Wifi, title: "Works with no internet", body: "Phones and PCs on the same Wi-Fi or hotspot find each other automatically and chat device to device." },
  { icon: Cloud, title: "Online when you are", body: "With internet, everything goes through the cloud: chats, feed, communities, events and more." },
  { icon: Radio, title: "Auto / Online / Offline", body: "Let the app choose the best route, or pick it yourself. Messages wait and send when they can." },
  { icon: Cable, title: "LinkBridge (PC ↔ PC)", body: "Pair your computers with a 6-digit code: encrypted chat, file and folder transfer with resume, across networks too." },
  { icon: FolderSync, title: "Folder sync", body: "Keep folders in sync between your computers. Conflicts keep both versions — nothing is overwritten." },
  { icon: ShieldCheck, title: "Private by design", body: "Device-to-device traffic stays on your network; LinkBridge links use TLS 1.3 and end-to-end encryption." },
];

function PlatformCard({ icon: Icon, name, desc, children, soon }: { icon: typeof Monitor; name: string; desc: string; children?: React.ReactNode; soon?: boolean }) {
  return (
    <div className="rounded-3xl border border-line bg-surface p-5" data-testid={`platform-${name.toLowerCase()}`}>
      <div className="mb-3 flex items-center gap-3">
        <span className="brand-mark flex h-12 w-12 items-center justify-center rounded-2xl text-white"><Icon className="h-6 w-6" /></span>
        <div>
          <div className="text-lg font-bold">{name}</div>
          {soon && <span className="rounded-full bg-elevated px-2 py-0.5 text-[11px] font-semibold text-muted">coming later</span>}
        </div>
      </div>
      <p className="mb-4 text-sm text-muted">{desc}</p>
      {children}
    </div>
  );
}

const DlButton = ({ href, label, size }: { href: string; label: string; size: string }) => (
  <a href={href} download className="bg-primary inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold text-white">
    <Download className="h-4 w-4" /> {label} <span className="font-normal opacity-80">{size}</span>
  </a>
);

/** Public page: what the apps do + downloads. Reachable signed in or not (/download). */
export default function DownloadPage() {
  return (
    <div className="h-full overflow-y-auto" data-testid="download-page">
      <div className="mx-auto max-w-5xl px-4 py-8 sm:py-12">
        <Link to="/" className="mb-6 inline-flex items-center gap-1 text-sm text-muted hover:text-text"><ArrowLeft className="h-4 w-4" /> Back to {APP_NAME}</Link>
        <header className="mb-10 grid items-center gap-8 md:grid-cols-[1.3fr_1fr]">
          <div>
            <h1 className="text-gradient text-4xl font-extrabold tracking-tight sm:text-5xl">Get the {APP_NAME} app</h1>
            <p className="mt-3 text-lg text-muted">
              One chat for everywhere: over the internet when you have it, and <b className="text-text">directly between nearby devices when you don't</b>. The website
              can only use the internet — the app adds offline, Wi-Fi/hotspot and computer-to-computer features. No setup, no gateway, no keys.
            </p>
            <ul className="mt-4 space-y-1 text-sm">
              {["Install, open, sign in or just type a name", "Same design and account as the website", "Free"].map((t) => (
                <li key={t} className="flex items-center gap-2"><Check className="h-4 w-4 text-secondary" /> {t}</li>
              ))}
            </ul>
          </div>
          <img
            src="/brand/banner.jpg"
            alt={`${APP_NAME} — Next-generation communication & social media`}
            width={1600}
            height={900}
            className="w-full rounded-3xl object-cover shadow-[0_28px_70px_-28px_rgb(91_33_182/0.85)] ring-1 ring-white/10"
          />
        </header>

        <section className="stagger mb-12 grid gap-4 md:grid-cols-3">
          <PlatformCard icon={Monitor} name="Windows" desc="Windows 10/11. Double-click NEXORA.exe — it opens the app window. Allow it on Private networks when Windows Firewall asks.">
            <DlButton href={FILES.windows.href} label="Download for Windows" size={FILES.windows.size} />
            <p className="mt-2 text-xs text-muted">Unsigned app: if SmartScreen warns, choose More info → Run anyway.</p>
          </PlatformCard>
          <PlatformCard icon={Smartphone} name="Android" desc="Android 7+ (64-bit). Open the APK on your phone and allow “install unknown apps”. Nearby phones and PCs connect automatically.">
            <DlButton href={FILES.android.href} label="Download APK" size={FILES.android.size} />
            <p className="mt-2 text-xs text-muted">Keep the app open or in the background so nearby messages can arrive.</p>
          </PlatformCard>
          <PlatformCard icon={Globe} name="Web" desc="Use Nexora in any browser over the internet: chats, feed, communities, events, marketplace and more.">
            <Link to="/" className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-elevated px-4 text-sm font-semibold">Open the web app</Link>
            <p className="mt-2 text-xs text-muted">Offline, LAN and LinkBridge need the app (browsers can't open device-to-device connections).</p>
          </PlatformCard>
          <PlatformCard icon={Terminal} name="Android (Termux)" desc="For power users: run a shared Nexora gateway on a phone that is the hotspot, for browsers on that hotspot.">
            <a href={FILES.termux.href} download className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-elevated px-4 text-sm font-semibold">
              <Download className="h-4 w-4" /> Termux kit <span className="font-normal text-muted">{FILES.termux.size}</span>
            </a>
          </PlatformCard>
          <PlatformCard icon={Apple} name="macOS & iPhone" soon desc="Not available yet (needs Apple developer signing). Use the web app meanwhile." />
          <PlatformCard icon={Monitor} name="Linux" soon desc="No installer yet. Developers can run the app from source: see the project README." />
        </section>

        <h2 className="mb-4 text-2xl font-bold tracking-tight">What the app adds</h2>
        <section className="stagger grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="rounded-2xl border border-line bg-surface p-4">
              <f.icon className="mb-2 h-6 w-6 text-primary" />
              <div className="font-semibold">{f.title}</div>
              <p className="text-sm text-muted">{f.body}</p>
            </div>
          ))}
        </section>
      </div>
    </div>
  );
}
