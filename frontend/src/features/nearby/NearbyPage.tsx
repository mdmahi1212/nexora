import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { FileUp, Gamepad2, Globe2, Hand, MapPin, MessageCircle, Mic, Phone, Radar, Video, Wifi } from "lucide-react";
import { startCall } from "@/features/live/calls";
import { inviteGame } from "@/features/live/games";
import { startTalking, stopTalking } from "@/features/live/walkie";
import { liveSend } from "@/lib/live";
import { Button, cx } from "@/components/ui";
import { gatewayApi } from "@/lib/gatewayApi";
import { errorText } from "@/lib/http";
import { startDirect } from "@/network/chatService";
import { socialApi } from "@/services/social/api";
import type { UserBrief } from "@/services/social/types";
import { useSession } from "@/stores/session";
import { InstallPrompt } from "@/features/download/InstallPrompt";
import { FollowButton } from "@/features/social/common/FollowButton";
import { UserAvatar } from "@/features/social/common/bits";
import { toast } from "@/features/social/common/toast";
import type { User } from "@/types";

type LanPerson = Awaited<ReturnType<typeof gatewayApi.nearby>>["people"][number];

/** stable angle per person so dots don't jump around between polls */
const angleOf = (id: string) => ([...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7) % 360) * (Math.PI / 180);
/** faster link → closer to the centre (RTT is the only "distance" a LAN knows) */
const radiusOf = (rtt: number | null) => (rtt == null ? 0.55 : Math.min(0.9, 0.25 + Math.log10(1 + rtt) * 0.3));

function RadarView({ people, label, onPick }: { people: { id: string; name: string; r: number; isNew?: boolean }[]; label: string; onPick: (id: string) => void }) {
  return (
    <div className="relative mx-auto aspect-square w-full max-w-[420px]" data-no-tilt>
      <div className="absolute inset-0 rounded-full bg-[radial-gradient(circle,rgb(255_248_239/0.9)_0%,rgb(242_220_196/0.7)_60%,rgb(201_215_195/0.45)_100%)] shadow-[inset_0_0_60px_rgb(185_83_42/0.15),0_30px_60px_-30px_rgb(185_83_42/0.5)]" />
      {[0.33, 0.66, 1].map((s) => (
        <div key={s} className="absolute rounded-full border border-primary/20" style={{ inset: `${(1 - s) * 50}%` }} />
      ))}
      {/* rotating sweep */}
      <div className="absolute inset-0 animate-[spin_4s_linear_infinite] rounded-full" style={{ background: "conic-gradient(from 0deg, rgb(208 104 58 / 0.35), transparent 22%)" }} />
      {/* you */}
      <div className="absolute left-1/2 top-1/2 h-14 w-14 -translate-x-1/2 -translate-y-1/2">
        <div className="orb absolute inset-0" />
        <div className="absolute inset-0 flex items-center justify-center text-xs font-bold text-white">You</div>
        <div className="absolute -inset-4 animate-ping rounded-full border-2 border-primary/30" />
      </div>
      {people.map((p) => {
        const a = angleOf(p.id);
        const x = 50 + Math.cos(a) * p.r * 50, y = 50 + Math.sin(a) * p.r * 50;
        return (
          <button key={p.id} onClick={() => onPick(p.id)} className="group absolute -translate-x-1/2 -translate-y-1/2 animate-[pop_0.6s_cubic-bezier(.2,1.4,.4,1)_both]" style={{ left: `${x}%`, top: `${y}%` }} aria-label={`${p.name} is nearby`}>
            <span className="absolute -inset-2 animate-ping rounded-full bg-secondary/25" />
            <span className="brand-mark relative flex h-11 w-11 items-center justify-center rounded-full border-2 border-white text-sm font-bold text-white">{p.name.slice(0, 1).toUpperCase()}</span>
            <span className="absolute left-1/2 top-12 -translate-x-1/2 whitespace-nowrap rounded-full bg-white/80 px-2 py-0.5 text-[11px] font-semibold shadow">{p.name}</span>
          </button>
        );
      })}
      <div className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded-full bg-white/70 px-3 py-1 text-xs text-muted">{label}</div>
    </div>
  );
}

function LanTab() {
  const gateway = useSession((s) => s.gateway);
  const localUser = useSession((s) => s.localUser);
  const nav = useNavigate();
  const [data, setData] = useState<Awaited<ReturnType<typeof gatewayApi.nearby>> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const seen = useRef(new Set<string>());
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (!gateway || !localUser) return;
    let alive = true;
    const load = async () => {
      try {
        const r = await gatewayApi.nearby();
        if (!alive) return;
        for (const p of r.people) if (!seen.current.has(p.user.id)) {
          if (seen.current.size || data) toast(`${p.user.display_name} is nearby 👋`);
          seen.current.add(p.user.id);
        }
        setData(r);
        setErr(null);
      } catch (e) {
        if (alive) setErr(errorText(e));
      }
    };
    void load();
    const t = setInterval(load, 3000);
    return () => ((alive = false), clearInterval(t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gateway, localUser]);
  if (!gateway) return <InstallPrompt feature="People near you on Wi-Fi / hotspot" />;
  if (!localUser) return <p className="text-sm text-muted">Starting your nearby profile…</p>;
  const people = data?.people ?? [];
  const chat = async (p: LanPerson) => {
    try {
      const id = await startDirect(p.user as User, "LOCAL");
      nav(`/c/${id}`);
    } catch (e) {
      toast(errorText(e), "error");
    }
  };
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[1fr_1fr]">
      <RadarView
        people={people.map((p) => ({ id: p.user.id, name: p.user.display_name, r: radiusOf(p.rtt_ms) }))}
        label={people.length ? `${people.length} nearby · scanning` : "Scanning your Wi-Fi / hotspot…"}
        onPick={setFocus}
      />
      <div className="space-y-3">
        <div className="rounded-2xl border border-line bg-surface p-4 text-sm">
          <div className="flex items-center gap-2 font-semibold"><Wifi className="h-4 w-4 text-secondary" /> On this network — no internet needed</div>
          <p className="mt-1 text-muted">Devices find each other with UDP broadcasts and talk over direct TCP links. Closer to the centre = faster link.</p>
          {err && <p className="mt-1 text-danger">{err}</p>}
        </div>
        {people.length === 0 && <p className="text-sm text-muted">Nobody yet. Ask a friend to open Nexora on the same Wi-Fi or your hotspot — they'll pop up here.</p>}
        <ul className="space-y-2">
          {people.map((p) => (
            <li key={p.user.id} className={cx("rounded-2xl border border-line bg-surface p-3", focus === p.user.id && "ring-2 ring-primary/50")}>
              <div className="flex items-center gap-3">
                <span className="brand-mark flex h-10 w-10 items-center justify-center rounded-full font-bold text-white">{p.user.display_name.slice(0, 1).toUpperCase()}</span>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold">{p.user.display_name}</div>
                  <div className="text-xs text-muted">{p.device} · {p.rtt_ms != null ? `${p.rtt_ms} ms link` : p.via === "this-gateway" ? "on this gateway" : "linking…"}</div>
                </div>
                <Button className="h-9" onClick={() => void chat(p)}><MessageCircle className="h-4 w-4" /> Chat</Button>
                <Button variant="subtle" className="h-9" title="Send a file in the chat (direct, at Wi-Fi speed)" onClick={() => void chat(p)}><FileUp className="h-4 w-4" /></Button>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5 pl-[52px]">
                <Button variant="subtle" className="h-8 text-xs" onClick={() => void startCall({ id: p.user.id, display_name: p.user.display_name }, false, "lan")}><Phone className="h-3.5 w-3.5" /> Call</Button>
                <Button variant="subtle" className="h-8 text-xs" onClick={() => void startCall({ id: p.user.id, display_name: p.user.display_name }, true, "lan")}><Video className="h-3.5 w-3.5" /> Video</Button>
                <Button variant="subtle" className="h-8 text-xs" onClick={() => void inviteGame({ id: p.user.id, display_name: p.user.display_name }, "ttt", "lan")}><Gamepad2 className="h-3.5 w-3.5" /> Tic-Tac-Toe</Button>
                <Button variant="subtle" className="h-8 text-xs" onClick={() => void inviteGame({ id: p.user.id, display_name: p.user.display_name }, "c4", "lan")}><Gamepad2 className="h-3.5 w-3.5" /> Connect 4</Button>
                <Button variant="subtle" className="h-8 text-xs" onClick={() => void liveSend(p.user.id, "wave", {}, "lan").then(() => toast("👋 Waved"))}><Hand className="h-3.5 w-3.5" /> Wave</Button>
              </div>
            </li>
          ))}
        </ul>
        {people.length > 0 && <Walkie />}
      </div>
    </div>
  );
}

function Walkie() {
  const [on, setOn] = useState(false);
  const down = async () => {
    try {
      await startTalking("*");
      setOn(true);
    } catch {
      toast("Microphone permission is needed", "error");
    }
  };
  const up = () => (stopTalking(), setOn(false));
  return (
    <div className="rounded-2xl border border-line bg-surface p-4 text-center">
      <div className="mb-2 text-sm font-semibold">Walkie-talkie — everyone nearby</div>
      <button
        onPointerDown={() => void down()} onPointerUp={up} onPointerLeave={() => on && up()}
        className={cx("mx-auto flex h-20 w-20 items-center justify-center rounded-full text-white shadow-lg transition-transform", on ? "scale-110 bg-[#cf4b45]" : "brand-mark")}
        aria-label="Hold to talk"
      ><Mic className="h-8 w-8" /></button>
      <p className="mt-2 text-xs text-muted">{on ? "Talking… (UDP, 8 kHz µ-law, 64 ms frames)" : "Hold to talk. Voice goes device-to-device over UDP — no internet."}</p>
    </div>
  );
}

function CloudTab() {
  const cloudUser = useSession((s) => s.cloudUser);
  const nav = useNavigate();
  const [state, setState] = useState<Awaited<ReturnType<typeof socialApi.nearby>> | null>(null);
  const [vis, setVis] = useState<"everyone" | "friends">("everyone");
  const [busy, setBusy] = useState(false);
  const load = () => void socialApi.nearby().then(setState).catch((e) => toast(errorText(e), "error"));
  useEffect(() => {
    if (!cloudUser) return;
    load();
    const t = setInterval(load, 30_000);
    return () => clearInterval(t);
  }, [cloudUser]);
  if (!cloudUser) return <p className="text-sm text-muted">Sign in with an online account to find people around you.</p>;
  const share = () => {
    if (!navigator.geolocation) return toast("This device can't share its location", "error");
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          await socialApi.nearbyShare(pos.coords.latitude, pos.coords.longitude, vis);
          load();
        } catch (e) {
          toast(errorText(e), "error");
        } finally {
          setBusy(false);
        }
      },
      (e) => (setBusy(false), toast(e.code === 1 ? "Location permission was denied" : "Couldn't get your location", "error")),
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 },
    );
  };
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[1fr_1fr]">
      <RadarView
        people={(state?.people ?? []).map((p) => ({ id: p.user.id, name: p.user.display_name, r: { "under 1 km": 0.3, "under 5 km": 0.5, "under 25 km": 0.7 }[p.distance] ?? 0.88 }))}
        label={state?.sharing ? `${state.people.length} around you` : "Share your area to see people around you"}
        onPick={(id) => nav(`/u/${state?.people.find((p) => p.user.id === id)?.user.username ?? ""}`)}
      />
      <div className="space-y-3">
        <div className="rounded-2xl border border-line bg-surface p-4 text-sm">
          <div className="flex items-center gap-2 font-semibold"><Globe2 className="h-4 w-4 text-primary" /> Around me — over the internet</div>
          <p className="mt-1 text-muted">Your location is rounded to about 1 km, shown only as a distance, and hidden after 30 minutes. You see others only while you share.</p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <select aria-label="Who can find me" value={vis} onChange={(e) => setVis(e.target.value as "everyone" | "friends")} className="h-10 rounded-xl border border-line bg-elevated px-2">
              <option value="everyone">Anyone nearby can see me</option>
              <option value="friends">Only friends</option>
            </select>
            {state?.sharing ? (
              <>
                <Button className="h-10" loading={busy} onClick={share}><MapPin className="h-4 w-4" /> Update</Button>
                <Button variant="subtle" className="h-10" onClick={() => void socialApi.nearbyStop().then(load)}>Stop sharing</Button>
              </>
            ) : (
              <Button className="h-10" loading={busy} onClick={share}><MapPin className="h-4 w-4" /> Show me to people nearby</Button>
            )}
          </div>
        </div>
        <ul className="space-y-2">
          {(state?.people ?? []).map((p) => (
            <li key={p.user.id} className="flex items-center gap-3 rounded-2xl border border-line bg-surface p-3">
              <UserAvatar user={p.user as UserBrief} size={40} />
              <Link to={`/u/${p.user.username}`} className="min-w-0 flex-1">
                <div className="truncate font-semibold">{p.user.display_name}</div>
                <div className="text-xs text-muted">{p.distance}</div>
              </Link>
              <FollowButton userId={p.user.id} small />
              <Button variant="subtle" className="h-9" aria-label="Call" onClick={() => void startCall({ id: p.user.id, display_name: p.user.display_name }, false, "cloud")}><Phone className="h-4 w-4" /></Button>
              <Button variant="subtle" className="h-9" aria-label="Play a game" onClick={() => void inviteGame({ id: p.user.id, display_name: p.user.display_name }, "ttt", "cloud")}><Gamepad2 className="h-4 w-4" /></Button>
              <Button variant="subtle" className="h-9" onClick={() => void startDirect(p.user as unknown as User, "CLOUD").then((id) => nav(`/c/${id}`)).catch((e) => toast(errorText(e), "error"))}>
                <MessageCircle className="h-4 w-4" />
              </Button>
            </li>
          ))}
        </ul>
        {state?.sharing && !state.people.length && <p className="text-sm text-muted">Nobody around is sharing right now. Check back later.</p>}
      </div>
    </div>
  );
}

export default function NearbyPage() {
  const gateway = useSession((s) => s.gateway);
  const [tab, setTab] = useState<"lan" | "cloud">(gateway ? "lan" : "cloud");
  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6" data-testid="nearby-page">
      <header className="mb-5">
        <h1 className="flex items-center gap-2 text-4xl font-bold tracking-tight"><Radar className="h-8 w-8 text-primary" /> People Near Me</h1>
        <p className="mt-1 text-sm text-muted">Find people around you — on your Wi-Fi / hotspot with no internet, or in your area over the internet.</p>
      </header>
      <div className="mb-5 inline-flex rounded-2xl bg-white/50 p-1 text-sm font-semibold">
        <button onClick={() => setTab("lan")} className={cx("rounded-xl px-4 py-2", tab === "lan" ? "chip-active" : "text-muted")}><Wifi className="mr-1 inline h-4 w-4" /> On this network</button>
        <button onClick={() => setTab("cloud")} className={cx("rounded-xl px-4 py-2", tab === "cloud" ? "chip-active" : "text-muted")}><Globe2 className="mr-1 inline h-4 w-4" /> Around me</button>
      </div>
      {tab === "lan" ? <LanTab /> : <CloudTab />}
    </div>
  );
}
