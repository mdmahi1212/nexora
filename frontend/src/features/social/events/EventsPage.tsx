import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { CalendarDays, CalendarPlus, Download, ExternalLink, Globe2, MapPin, Plus, Users, Video, X } from "lucide-react";
import { Button, EmptyState, ErrorState, Input, Spinner, cx } from "@/components/ui";
import { errorText } from "@/lib/http";
import { CLOUD_API } from "@/lib/config";
import { formatInZone, localZone, zonedToUtc } from "@/lib/tz";
import { richApi, type EventItem } from "@/services/social/rich";
import { useSession } from "@/stores/session";
import { ListFooter, UserAvatar, useInfinite } from "../common/bits";
import { toast } from "../common/toast";

const LISTS = [["upcoming", "Upcoming"], ["popular", "Popular"], ["mine", "My events"], ["communities", "Communities"]] as const;

function When({ e }: { e: EventItem }) {
  const me = localZone();
  return (
    <span>
      {formatInZone(e.starts_at, me)} – {formatInZone(e.ends_at, me, { hour: "2-digit", minute: "2-digit" })} <span className="text-muted">({me})</span>
      {me !== e.timezone && <span className="block text-xs text-muted">Organizer time: {formatInZone(e.starts_at, e.timezone)} {e.timezone}</span>}
    </span>
  );
}

export default function EventsPage() {
  const [list, setList] = useState<string>("upcoming");
  const [create, setCreate] = useState(false);
  const data = useInfinite((c) => richApi.events(list, c), [list]);
  return (
    <div className="mx-auto w-full max-w-[680px] px-3 py-4 sm:px-4">
      <div className="mb-3 flex items-center"><h1 className="flex-1 text-xl font-bold">Events</h1><Button onClick={() => setCreate(true)}><Plus className="h-4 w-4" /> Create</Button></div>
      <div className="mb-3 flex gap-1 overflow-x-auto">
        {LISTS.map(([k, l]) => <button key={k} onClick={() => setList(k)} className={cx("h-9 shrink-0 rounded-full px-4 text-sm", list === k ? "bg-primary text-white" : "bg-elevated text-muted")}>{l}</button>)}
      </div>
      {data.state === "loading" && <Spinner />}
      {data.state !== "loading" && !data.items.length && data.state !== "error" && <EmptyState icon={<CalendarDays className="h-6 w-6" />} title="No events here yet" />}
      <div className="space-y-2">
        {data.items.map((e) => (
          <Link key={e.id} to={`/events/${e.id}`} className="block rounded-2xl border border-line bg-surface p-4 hover:border-primary">
            <div className="font-semibold">{e.title}</div>
            <div className="mt-1 text-sm"><When e={e} /></div>
            <div className="mt-1 flex gap-3 text-xs text-muted">
              <span className="inline-flex items-center gap-1">{e.format === "online" ? <Video className="h-3 w-3" /> : <MapPin className="h-3 w-3" />}{e.format.replace("_", " ")}</span>
              <span>{e.counts.going} going{e.capacity ? ` / ${e.capacity}` : ""}</span>
              {e.my_status && <span className="text-secondary">You: {e.my_status.replace("_", " ")}</span>}
            </div>
          </Link>
        ))}
      </div>
      <div ref={data.sentinel} />
      <ListFooter state={data.state} error={data.error} onRetry={data.retry} empty={!data.items.length} />
      {create && <CreateEvent onClose={() => setCreate(false)} />}
    </div>
  );
}

function CreateEvent({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const tz = localZone();
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    setBusy(true);
    try {
      const r = await richApi.createEvent({
        title: f.title,
        description: f.description,
        starts_at: zonedToUtc(f.start, f.tz),
        ends_at: zonedToUtc(f.end, f.tz),
        timezone: f.tz,
        format: f.format,
        venue: f.venue || null,
        meeting_url: f.meeting_url || null,
        visibility: f.visibility,
        capacity: f.capacity ? Number(f.capacity) : null,
      });
      nav(`/events/${r.event.id}`);
    } catch (x) {
      toast(errorText(x), "error");
    } finally {
      setBusy(false);
    }
  }
  const sel = "h-11 w-full rounded-xl border border-line bg-bg px-2 text-sm";
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center" onClick={onClose}>
      <form role="dialog" aria-modal="true" aria-label="Create event" onSubmit={submit} onClick={(e) => e.stopPropagation()} className="max-h-[92vh] w-full space-y-3 overflow-y-auto rounded-t-2xl border border-line bg-surface p-4 sm:max-w-md sm:rounded-2xl">
        <div className="flex items-center"><h2 className="flex-1 font-semibold">New event</h2><button type="button" aria-label="Close" onClick={onClose} className="flex h-11 w-11 items-center justify-center"><X className="h-5 w-5" /></button></div>
        <Input label="Title" name="title" required minLength={3} maxLength={120} />
        <label className="block text-sm"><span className="mb-1 block text-xs text-muted">Description</span><textarea name="description" rows={3} maxLength={5000} className="w-full resize-none rounded-xl border border-line bg-bg p-3" /></label>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-sm"><span className="mb-1 block text-xs text-muted">Starts</span><input name="start" type="datetime-local" required className={sel} onChange={(e) => {
            // convenience: fill/shift the end to start + 2 h when it is empty or not after the start
            const end = e.currentTarget.form?.elements.namedItem("end") as HTMLInputElement | null;
            if (!end || !e.currentTarget.value) return;
            if (!end.value || end.value <= e.currentTarget.value) {
              const d = new Date(e.currentTarget.value);
              d.setHours(d.getHours() + 2);
              const pad = (n: number) => String(n).padStart(2, "0");
              end.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
            }
          }} /></label>
          <label className="text-sm"><span className="mb-1 block text-xs text-muted">Ends</span><input name="end" type="datetime-local" required className={sel} /></label>
        </div>
        <label className="block text-sm"><span className="mb-1 block text-xs text-muted">Time zone (IANA)</span><input name="tz" defaultValue={tz} required className={sel} /></label>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-sm"><span className="mb-1 block text-xs text-muted">Format</span><select name="format" className={sel}><option value="in_person">In person</option><option value="online">Online</option><option value="hybrid">Hybrid</option></select></label>
          <label className="text-sm"><span className="mb-1 block text-xs text-muted">Visibility</span><select name="visibility" className={sel}><option value="public">Public</option><option value="followers">Followers</option><option value="friends">Friends</option><option value="private">Private (invite)</option></select></label>
        </div>
        <Input label="Venue" name="venue" maxLength={200} />
        <Input label="Meeting URL (https://)" name="meeting_url" type="url" pattern="https://.*" />
        <Input label="Capacity (optional)" name="capacity" type="number" min={1} />
        <Button type="submit" className="w-full" loading={busy}>Create event</Button>
      </form>
    </div>
  );
}

export function EventPage() {
  const { id = "" } = useParams();
  const [e, setE] = useState<EventItem | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [going, setGoing] = useState<{ id: string; display_name: string; username: string; avatar_url: string | null; verified: boolean }[]>([]);
  const access = useSession((s) => s.access);
  const load = () => {
    void richApi.event(id).then((r) => setE(r.event)).catch((x) => setErr(errorText(x)));
    void richApi.attendees(id, "going").then((r) => setGoing(r.items)).catch(() => {});
  };
  useEffect(load, [id]);
  if (err) return <div className="p-4"><ErrorState message={err} /></div>;
  if (!e) return <Spinner />;
  async function rsvp(status: string) {
    const prev = e!;
    setE({ ...e!, my_status: status });
    try {
      const r = await richApi.rsvp(e!.id, status);
      setE(r.event);
      if (r.status === "waitlist") toast("Event is full — you're on the waitlist");
      void richApi.attendees(id, "going").then((x) => setGoing(x.items));
    } catch (x) {
      setE(prev);
      toast(errorText(x), "error");
    }
  }
  async function ics() {
    const res = await fetch(`${CLOUD_API}/api/events/${e!.id}/ics`, { headers: { Authorization: `Bearer ${access}` } });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await res.blob());
    a.download = `${e!.title}.ics`;
    a.click();
  }
  return (
    <div className="mx-auto w-full max-w-[680px] space-y-4 px-3 py-4 sm:px-4">
      <div className="rounded-2xl border border-line bg-surface p-4">
        <h1 className="text-xl font-bold">{e.title}</h1>
        <div className="mt-2 text-sm"><When e={e} /></div>
        <div className="mt-2 flex flex-wrap gap-3 text-sm text-muted">
          <span className="inline-flex items-center gap-1"><Globe2 className="h-4 w-4" />{e.visibility}</span>
          {e.venue && <span className="inline-flex items-center gap-1"><MapPin className="h-4 w-4" />{e.venue}</span>}
          <span className="inline-flex items-center gap-1"><Users className="h-4 w-4" />{e.counts.going} going · {e.counts.interested} interested{e.counts.waitlist ? ` · ${e.counts.waitlist} waitlisted` : ""}{e.capacity ? ` · capacity ${e.capacity}` : ""}</span>
        </div>
        {e.meeting_url ? (
          <a href={e.meeting_url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1 text-sm text-primary"><ExternalLink className="h-4 w-4" /> Join online</a>
        ) : e.meeting_url_hidden ? <p className="mt-2 text-xs text-muted">The meeting link appears after you RSVP Going or Interested.</p> : null}
        <p className="mt-3 whitespace-pre-wrap text-sm">{e.description}</p>
        <p className="mt-2 text-xs text-muted">Organized by {e.organizer?.display_name}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {(["going", "interested", "not_going"] as const).map((s) => (
            <Button key={s} variant={e.my_status === s || (s === "going" && e.my_status === "waitlist") ? "primary" : "subtle"} onClick={() => void rsvp(s)}>
              {s === "going" && e.my_status === "waitlist" ? "Waitlisted" : s.replace("_", " ")}
            </Button>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-2 text-sm">
          <button onClick={() => void ics()} className="flex h-11 items-center gap-2 rounded-xl bg-elevated px-3"><Download className="h-4 w-4" /> Add to calendar (.ics)</button>
          <a href={e.google_calendar_url} target="_blank" rel="noopener noreferrer" className="flex h-11 items-center gap-2 rounded-xl bg-elevated px-3"><CalendarPlus className="h-4 w-4" /> Google Calendar</a>
        </div>
      </div>
      <section className="rounded-2xl border border-line bg-surface p-4">
        <h2 className="mb-2 text-sm font-semibold">Going</h2>
        <div className="flex flex-wrap gap-2">{going.map((u) => <Link key={u.id} to={`/u/${u.username}`} className="flex items-center gap-2 rounded-full bg-elevated py-1 pl-1 pr-3 text-sm"><UserAvatar user={u} size={28} />{u.display_name}</Link>)}</div>
      </section>
    </div>
  );
}
