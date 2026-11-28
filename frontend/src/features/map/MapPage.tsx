import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Map as MapIcon, MapPin, Wifi } from "lucide-react";
import { Button } from "@/components/ui";
import { errorText } from "@/lib/http";
import { lanLive, liveSend, onLive } from "@/lib/live";
import { socialApi } from "@/services/social/api";
import { useSession } from "@/stores/session";
import { toast } from "@/features/social/common/toast";

type Pin = { id: string; name: string; lat: number; lng: number; via: "cloud" | "lan"; at: number };

/**
 * Friends map. Cloud: friends who share their area (rounded ~1 km, 30 min). LAN: people nearby who share their GPS
 * over the live channel — works with no internet (the map tiles need internet; offline you still get the list + compass).
 */
export default function MapPage() {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const [pins, setPins] = useState<Pin[]>([]);
  const [me, setMe] = useState<{ lat: number; lng: number } | null>(null);
  const [sharingLan, setSharingLan] = useState(false);
  const cloudUser = useSession((s) => s.cloudUser);

  useEffect(() => {
    if (!el.current || map.current) return;
    map.current = L.map(el.current, { zoomControl: true }).setView([20, 0], 2);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }).addTo(map.current);
    layer.current = L.layerGroup().addTo(map.current);
    return () => void (map.current?.remove(), (map.current = null));
  }, []);

  useEffect(() => {
    const load = async () => {
      if (!cloudUser) return;
      try {
        const r = await socialApi.friendsMap();
        if (r.me) setMe(r.me);
        setPins((p) => [...p.filter((x) => x.via === "lan"), ...r.friends.map((f) => ({ id: f.user.id, name: f.user.display_name, lat: f.lat, lng: f.lng, via: "cloud" as const, at: f.updated_at }))]);
      } catch {
        /* offline */
      }
    };
    void load();
    const t = setInterval(load, 30_000);
    const off = onLive((ev) => {
      if (ev.kind === "loc" && typeof ev.data?.lat === "number")
        setPins((p) => [...p.filter((x) => !(x.via === "lan" && x.id === ev.from.id)), { id: ev.from.id, name: ev.from.display_name, lat: ev.data.lat, lng: ev.data.lng, via: "lan", at: Date.now() }]);
    });
    return () => (clearInterval(t), off());
  }, [cloudUser]);

  useEffect(() => {
    if (!sharingLan) return;
    const id = navigator.geolocation.watchPosition(
      (pos) => {
        setMe({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        void liveSend("*", "loc", { lat: pos.coords.latitude, lng: pos.coords.longitude }, "lan").catch(() => undefined);
      },
      () => toast("Couldn't get your location", "error"),
      { enableHighAccuracy: true, maximumAge: 10_000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [sharingLan]);

  useEffect(() => {
    const g = layer.current;
    if (!g || !map.current) return;
    g.clearLayers();
    const icon = (txt: string, color: string) => L.divIcon({ className: "", html: `<div style="background:${color};color:#fff;border:2px solid #fff;border-radius:9999px;width:34px;height:34px;display:flex;align-items:center;justify-content:center;font-weight:800;box-shadow:0 6px 16px rgba(0,0,0,.3)">${txt}</div>`, iconSize: [34, 34], iconAnchor: [17, 17] });
    const pts: L.LatLngExpression[] = [];
    if (me) (L.marker([me.lat, me.lng], { icon: icon("You", "#d0683a") }).addTo(g), pts.push([me.lat, me.lng]));
    for (const p of pins) {
      L.marker([p.lat, p.lng], { icon: icon(p.name.slice(0, 1).toUpperCase(), p.via === "lan" ? "#4f8062" : "#b9532a") }).bindPopup(`${p.name} · ${p.via === "lan" ? "nearby (LAN)" : "friend (cloud, ~1 km)"}`).addTo(g);
      pts.push([p.lat, p.lng]);
    }
    if (pts.length) map.current.fitBounds(L.latLngBounds(pts).pad(0.3), { maxZoom: 15 });
  }, [pins, me]);

  const shareCloud = () =>
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          await socialApi.nearbyShare(pos.coords.latitude, pos.coords.longitude, "friends");
          setMe({ lat: pos.coords.latitude, lng: pos.coords.longitude });
          toast("Sharing your area with friends for 30 minutes");
        } catch (e) {
          toast(errorText(e), "error");
        }
      },
      () => toast("Location permission was denied", "error"),
    );

  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6" data-testid="map-page">
      <h1 className="mb-1 flex items-center gap-2 text-4xl font-bold tracking-tight"><MapIcon className="h-8 w-8 text-primary" /> Friends map</h1>
      <p className="mb-4 text-sm text-muted">Friends who share their area (online), and people nearby who share their location over your Wi-Fi / hotspot (no internet).</p>
      <div className="mb-3 flex flex-wrap gap-2">
        {cloudUser && <Button className="h-10" onClick={shareCloud}><MapPin className="h-4 w-4" /> Share my area with friends</Button>}
        {lanLive() && (
          <Button variant={sharingLan ? "danger" : "subtle"} className="h-10" onClick={() => setSharingLan(!sharingLan)}>
            <Wifi className="h-4 w-4" /> {sharingLan ? "Stop sharing with people nearby" : "Share live location with people nearby"}
          </Button>
        )}
      </div>
      <div ref={el} className="h-[60vh] w-full overflow-hidden rounded-3xl border border-line" data-no-tilt />
      <ul className="mt-3 grid gap-2 sm:grid-cols-2">
        {pins.map((p) => (
          <li key={p.via + p.id} className="rounded-2xl border border-line bg-surface p-3 text-sm">
            <b>{p.name}</b> <span className="text-xs text-muted">· {p.via === "lan" ? "nearby (LAN)" : "friend (cloud)"} · {new Date(p.at).toLocaleTimeString()}</span>
          </li>
        ))}
        {!pins.length && <li className="text-sm text-muted">Nobody is sharing yet.</li>}
      </ul>
    </div>
  );
}
