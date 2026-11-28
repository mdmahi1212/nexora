import { useEffect, useRef, useState } from "react";
import { uploadVideo } from "./uploadVideo";
import { toast } from "../common/toast";
import { errorText } from "@/lib/http";
import { Film, Volume2, VolumeX } from "lucide-react";
import { EmptyState, Spinner } from "@/components/ui";
import { abs } from "@/services/social/api";
import { richApi } from "@/services/social/rich";
import { UserAvatar, useInfinite } from "../common/bits";

/**
 * Vertical snap feed. Only the current and next video get a `src` (max 2 elements); the rest show posters.
 * Views count once per viewer per day after 2 s of playback. Upload/storage needs Cloudflare R2.
 */
function UploadVideo({ onDone, className }: { onDone: () => void; className?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const pick = async (f: File) => {
    const caption = prompt("Caption (optional)") ?? "";
    setBusy(0);
    try {
      const id = await uploadVideo(f, (p) => setBusy(p));
      await richApi.createVideo(id, caption, "public");
      toast("Video posted");
      onDone();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <input ref={ref} type="file" accept="video/mp4,video/webm,video/quicktime" hidden onChange={(e) => e.target.files?.[0] && void pick(e.target.files[0])} />
      <button onClick={() => ref.current?.click()} disabled={busy !== null} className={className ?? "bg-primary h-11 rounded-xl px-4 font-semibold text-white"}>
        {busy !== null ? `Uploading ${Math.round(busy * 100)}%` : "+ Upload video (≤ 25 MB)"}
      </button>
    </>
  );
}

export default function VideosPage() {
  const [, setStorage] = useState<boolean | null>(null);
  const list = useInfinite(async (c) => {
    const r = await richApi.videoFeed(c);
    setStorage(r.storage_available);
    return r;
  }, []);
  const [current, setCurrent] = useState(0);
  const [muted, setMuted] = useState(true);
  const refs = useRef<(HTMLElement | null)[]>([]);

  useEffect(() => {
    const io = new IntersectionObserver((es) => es.forEach((e) => e.isIntersecting && setCurrent(Number((e.target as HTMLElement).dataset.i))), { threshold: 0.6 });
    refs.current.forEach((el) => el && io.observe(el));
    return () => io.disconnect();
  }, [list.items.length]);

  if (list.state === "loading") return <Spinner />;
  if (!list.items.length)
    return (
      <div className="p-6">
        <EmptyState
          icon={<Film className="h-6 w-6" />}
          title="No short videos yet"
          body="Be the first to post one."
          action={<UploadVideo onDone={() => location.reload()} />}
        />
      </div>
    );
  return (
    <div className="h-full snap-y snap-mandatory overflow-y-auto bg-black" style={{ scrollSnapType: "y mandatory" }}>
      {list.items.map((v, i) => (
        <section key={v.id} data-i={i} ref={(el) => void (refs.current[i] = el)} className="relative flex h-full snap-start items-center justify-center">
          <VideoSlide url={i === current || i === current + 1 ? abs(v.url) : null} poster={abs(v.poster_url)} active={i === current} muted={muted} onView={() => void richApi.viewVideo(v.id).catch(() => {})} />
          <div className="safe-bottom absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 p-4 text-white">
            <div className="flex items-center gap-2"><UserAvatar user={v.author} size={32} /><span className="font-semibold">{v.author.display_name}</span><span className="text-xs text-white/70">{v.view_count} views</span></div>
            <p className="mt-1 text-sm">{v.caption}</p>
          </div>
          <button aria-label={muted ? "Unmute" : "Mute"} onClick={() => setMuted(!muted)} className="absolute right-3 top-3 flex h-11 w-11 items-center justify-center rounded-full bg-black/50 text-white">{muted ? <VolumeX /> : <Volume2 />}</button>
        </section>
      ))}
      <div ref={list.sentinel} />
      <div className="fixed bottom-24 right-4 z-20 lg:bottom-6"><UploadVideo onDone={() => location.reload()} className="bg-primary h-12 rounded-full px-5 font-semibold text-white shadow-xl" /></div>
    </div>
  );
}

function VideoSlide({ url, poster, active, muted, onView }: { url: string | null; poster: string | null; active: boolean; muted: boolean; onView: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    if (active) void v.play().catch(() => {});
    else v.pause();
    if (!active) return;
    const t = setTimeout(() => !v.paused && onView(), 2000);
    return () => clearTimeout(t);
  }, [active, url, onView]);
  if (!url) return poster ? <img src={poster} alt="" className="h-full w-full object-contain" /> : <div className="h-full w-full bg-black" />;
  return <video ref={ref} src={url} poster={poster ?? undefined} muted={muted} loop playsInline className="h-full w-full object-contain" />;
}
