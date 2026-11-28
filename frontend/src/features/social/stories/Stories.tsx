import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ChevronLeft, ChevronRight, Eye, Pause, Play, Plus, Send, Trash2, X } from "lucide-react";
import { Button, cx } from "@/components/ui";
import { cloudApi } from "@/lib/cloudApi";
import { errorText } from "@/lib/http";
import { prepareImage } from "@/lib/image";
import { abs, uploadMedia } from "@/services/social/api";
import { richApi, type Story, type StoryTrayItem } from "@/services/social/rich";
import type { UserBrief } from "@/services/social/types";
import { useSession } from "@/stores/session";
import { UserAvatar, relTime } from "../common/bits";
import { toast } from "../common/toast";
import { uploadVideo } from "../videos/uploadVideo";

const BG: Record<string, string> = {
  violet: "from-[#D0683A] to-[#3b2fd1]",
  teal: "from-[#37C6B0] to-[#127a6c]",
  sunset: "from-[#ff8a5c] to-[#d6336c]",
  night: "from-[#222833] to-[#101216]",
  rose: "from-[#f472b6] to-[#9d174d]",
  lime: "from-[#a3e635] to-[#3f6212]",
};
const STICKERS = ["🔥", "😍", "🎉", "💜", "😂", "✨", "👀", "🌸"];
const DURATION = 5000;

/** Story tray: own story first, then unseen, then most recent. */
export function StoryTray() {
  const [items, setItems] = useState<StoryTrayItem[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [compose, setCompose] = useState(false);
  const me = useSession((s) => s.cloudUser);
  const load = useCallback(() => void richApi.tray().then((r) => setItems(r.items)).catch(() => setItems([])), []);
  useEffect(load, [load]);
  const hasMine = items?.some((i) => i.mine);
  return (
    <section aria-label="Stories" className="flex gap-3 overflow-x-auto rounded-2xl border border-line bg-surface p-3">
      {!hasMine && (
        <button onClick={() => setCompose(true)} className="flex w-16 shrink-0 flex-col items-center gap-1 text-xs" aria-label="Add a story">
          <span className="flex h-14 w-14 items-center justify-center rounded-full border-2 border-dashed border-primary text-primary"><Plus className="h-6 w-6" /></span>
          Your story
        </button>
      )}
      {items?.map((t, i) => (
        <button key={t.author.id} onClick={() => setOpen(i)} className="flex w-16 shrink-0 flex-col items-center gap-1 text-xs" aria-label={`${t.author.display_name}'s story${t.unseen ? ", unseen" : ""}`}>
          <span className={cx("rounded-full p-[2px]", t.unseen ? "bg-gradient-to-tr from-primary to-secondary" : "bg-line")}>
            <span className="block rounded-full bg-surface p-[2px]"><UserAvatar user={t.author} size={52} /></span>
          </span>
          <span className="w-full truncate">{t.mine ? "You" : t.author.display_name}</span>
        </button>
      ))}
      {hasMine && (
        <button onClick={() => setCompose(true)} className="flex w-16 shrink-0 flex-col items-center gap-1 text-xs text-muted" aria-label="Add another story">
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-elevated"><Plus className="h-5 w-5" /></span>
          Add
        </button>
      )}
      {items && !items.length && hasMine === false && <p className="self-center text-xs text-muted">No stories from people you follow yet.</p>}
      {open !== null && items && <StoryViewer tray={items} start={open} meId={me?.id ?? ""} onClose={() => (setOpen(null), load())} />}
      {compose && <StoryComposer onClose={() => setCompose(false)} onDone={() => (setCompose(false), load())} />}
    </section>
  );
}

function StoryViewer({ tray, start, meId, onClose }: { tray: StoryTrayItem[]; start: number; meId: string; onClose: () => void }) {
  const nav = useNavigate();
  const [u, setU] = useState(start);
  const [items, setItems] = useState<Story[] | null>(null);
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const [reply, setReply] = useState("");
  const [viewers, setViewers] = useState<{ user: UserBrief; viewed_at: number }[] | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const author = tray[u]?.author;
  const mine = author?.id === meId;

  useEffect(() => {
    setItems(null);
    setI(0);
    void richApi.userStories(tray[u].author.id).then((r) => {
      const first = r.items.findIndex((s) => !s.seen);
      setItems(r.items);
      setI(first > 0 ? first : 0);
    });
  }, [u, tray]);

  const next = useCallback(() => {
    if (items && i < items.length - 1) setI(i + 1);
    else if (u < tray.length - 1) setU(u + 1);
    else onClose();
  }, [items, i, u, tray.length, onClose]);
  const prev = () => (i > 0 ? setI(i - 1) : u > 0 ? setU(u - 1) : null);

  const story = items?.[i];
  useEffect(() => {
    if (!story) return;
    setProgress(0);
    setViewers(null);
    if (!mine) void richApi.viewStory(story.id).catch(() => {});
    // preload only the next item
    const nxt = items?.[i + 1];
    if (nxt?.media_url) new Image().src = abs(nxt.media_url)!;
  }, [story, mine, items, i]);

  useEffect(() => {
    if (!story || paused) return;
    const t0 = Date.now() - progress * DURATION;
    const id = setInterval(() => {
      const p = (Date.now() - t0) / DURATION;
      if (p >= 1) next();
      else setProgress(p);
    }, 50);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [story, paused, next]);

  useEffect(() => {
    ref.current?.focus();
    const k = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") next();
      if (e.key === "ArrowLeft") prev();
      if (e.key === " ") (e.preventDefault(), setPaused((p) => !p));
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  });

  return (
    <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Story viewer" className="fixed inset-0 z-[70] flex items-center justify-center bg-black outline-none">
      <div className="relative flex h-full max-h-[900px] w-full max-w-[480px] flex-col overflow-hidden sm:rounded-2xl">
        <div className="absolute inset-x-2 top-2 z-10 flex gap-1">
          {items?.map((s, k) => (
            <div key={s.id} className="h-1 flex-1 overflow-hidden rounded bg-white/30">
              <div className="h-full bg-white" style={{ width: `${k < i ? 100 : k === i ? progress * 100 : 0}%` }} />
            </div>
          ))}
        </div>
        <div className="absolute inset-x-2 top-5 z-10 flex items-center gap-2 text-white">
          {author && <UserAvatar user={author} size={34} />}
          <button onClick={() => author && (onClose(), nav(`/u/${author.username}`))} className="text-sm font-semibold">{author?.display_name}</button>
          {story && <span className="text-xs text-white/70">{relTime(story.created_at)}</span>}
          <button aria-label={paused ? "Play" : "Pause"} onClick={() => setPaused(!paused)} className="ml-auto flex h-11 w-11 items-center justify-center">{paused ? <Play className="h-5 w-5" /> : <Pause className="h-5 w-5" />}</button>
          <button aria-label="Close" onClick={onClose} className="flex h-11 w-11 items-center justify-center"><X className="h-6 w-6" /></button>
        </div>

        <div
          className="relative flex-1 select-none"
          onPointerDown={() => setPaused(true)}
          onPointerUp={(e) => {
            setPaused(false);
            const x = e.clientX - (e.currentTarget.getBoundingClientRect().left);
            if (x < e.currentTarget.clientWidth / 3) prev();
            else next();
          }}
        >
          {!story ? (
            <div className="flex h-full items-center justify-center text-white/60">Loading…</div>
          ) : story.kind === "text" ? (
            <div className={cx("flex h-full items-center justify-center bg-gradient-to-br p-8 text-center font-bold text-white", BG[story.bg] ?? BG.violet)} style={{ fontSize: story.font_size }}>{story.text}</div>
          ) : (
            story.kind === "video" ? <video src={abs(story.media_url) ?? undefined} autoPlay playsInline className="h-full w-full object-contain" /> : <img src={abs(story.media_url) ?? undefined} alt="" className="h-full w-full object-contain" draggable={false} />
          )}
          {story?.overlays.map((o, k) => (
            <span key={k} className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 text-5xl" style={{ left: `${o.x * 100}%`, top: `${o.y * 100}%`, transform: `translate(-50%,-50%) scale(${o.scale ?? 1})` }}>{o.emoji}</span>
          ))}
          {story && story.kind !== "text" && story.text && <p className="absolute inset-x-4 bottom-4 rounded-xl bg-black/50 p-2 text-center text-white">{story.text}</p>}
        </div>
        <button aria-label="Previous" onClick={prev} className="absolute left-1 top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white sm:flex"><ChevronLeft /></button>
        <button aria-label="Next" onClick={next} className="absolute right-1 top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white sm:flex"><ChevronRight /></button>

        <div className="safe-bottom flex items-center gap-2 bg-black/60 p-3">
          {mine && story ? (
            <>
              <button
                onClick={async () => {
                  setPaused(true);
                  setViewers((await richApi.storyViewers(story.id)).items);
                }}
                className="flex h-11 items-center gap-2 rounded-xl bg-white/10 px-3 text-sm text-white"
              >
                <Eye className="h-4 w-4" /> {story.view_count ?? 0} viewers
              </button>
              <button
                aria-label="Delete story"
                onClick={async () => {
                  if (!confirm("Delete this story?")) return;
                  await richApi.deleteStory(story.id);
                  onClose();
                }}
                className="ml-auto flex h-11 w-11 items-center justify-center rounded-xl bg-white/10 text-white"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </>
          ) : (
            story && (
              <form
                className="flex flex-1 gap-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!reply.trim()) return;
                  try {
                    await richApi.replyStory(story.id, reply.trim());
                    setReply("");
                    toast("Reply sent as a message");
                  } catch (x) {
                    toast(errorText(x), "error");
                  }
                }}
              >
                <input value={reply} onChange={(e) => setReply(e.target.value)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)} placeholder={`Reply to ${author?.display_name}…`} aria-label="Reply" className="h-11 flex-1 rounded-full bg-white/10 px-4 text-sm text-white outline-none placeholder:text-white/50" />
                {["❤️", "😂", "😮"].map((em) => (
                  <button key={em} type="button" aria-label={`React ${em}`} onClick={() => void richApi.replyStory(story.id, em).then(() => toast("Sent")).catch((x) => toast(errorText(x), "error"))} className="flex h-11 w-9 items-center justify-center text-xl">{em}</button>
                ))}
                <button type="submit" aria-label="Send reply" className="flex h-11 w-11 items-center justify-center rounded-full bg-primary text-white"><Send className="h-4 w-4" /></button>
              </form>
            )
          )}
        </div>
        {viewers && (
          <div className="absolute inset-x-0 bottom-0 z-20 max-h-[50%] overflow-y-auto rounded-t-2xl bg-surface p-3">
            <div className="mb-2 flex items-center"><h3 className="flex-1 font-semibold">Viewed by</h3><button aria-label="Close viewers" onClick={() => (setViewers(null), setPaused(false))} className="flex h-11 w-11 items-center justify-center"><X className="h-5 w-5" /></button></div>
            {!viewers.length && <p className="text-sm text-muted">No views yet.</p>}
            {viewers.map((v) => (
              <div key={v.user.id} className="flex min-h-12 items-center gap-3"><UserAvatar user={v.user} size={32} /><span className="flex-1 text-sm">{v.user.display_name}</span><span className="text-xs text-muted">{relTime(v.viewed_at)}</span></div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StoryComposer({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [mode, setMode] = useState<"text" | "image" | "video">("text");
  const [text, setText] = useState("");
  const [bg, setBg] = useState("violet");
  const [size, setSize] = useState(32);
  const [file, setFile] = useState<{ f: File; url: string } | null>(null);
  const [overlays, setOverlays] = useState<{ emoji: string; x: number; y: number }[]>([]);
  const [audience, setAudience] = useState("followers");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function publish() {
    setBusy(true);
    try {
      let media_id: string | undefined;
      if (mode === "video") {
        if (!file) return;
        media_id = await uploadVideo(file.f);
      } else if (mode === "image") {
        if (!file) return;
        const img = await prepareImage(file.f);
        await cloudApi.me();
        const fd = new FormData();
        const ext = img.mime === "image/webp" ? "webp" : "jpg";
        fd.append("file", new File([img.full], `s.${ext}`, { type: img.mime }));
        fd.append("thumb", new File([img.thumb], `t.${ext}`, { type: img.mime }));
        fd.append("kind", "image");
        fd.append("width", String(img.width));
        fd.append("height", String(img.height));
        media_id = (await uploadMedia(fd, () => {}).promise).media.id;
      }
      await richApi.createStory({ kind: mode, media_id, text: text || undefined, bg, font_size: size, overlays, audience });
      toast("Story shared for 24 h");
      onDone();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Create story" onClick={(e) => e.stopPropagation()} className="w-full max-w-sm rounded-2xl border border-line bg-surface p-3">
        <div className="mb-2 flex items-center gap-2">
          {(["text", "image", "video"] as const).map((m) => <button key={m} onClick={() => setMode(m)} className={cx("h-9 rounded-full px-4 text-sm capitalize", mode === m ? "bg-primary text-white" : "bg-elevated")}>{m}</button>)}
          <span className="ml-auto text-xs text-muted">{mode === "video" ? "≤ 25 MB" : ""}</span>
          <button aria-label="Close" onClick={onClose} className="flex h-11 w-11 items-center justify-center"><X className="h-5 w-5" /></button>
        </div>
        <div
          className={cx("relative aspect-[9/16] max-h-[55vh] w-full overflow-hidden rounded-xl", mode === "text" && `bg-gradient-to-br ${BG[bg]}`)}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const pending = (e.currentTarget as HTMLElement).dataset.sticker;
            if (pending) {
              setOverlays((o) => [...o, { emoji: pending, x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }].slice(0, 10));
              delete (e.currentTarget as HTMLElement).dataset.sticker;
            }
          }}
          id="story-canvas"
        >
          {mode !== "text" && (file ? (mode === "video" ? <video src={file.url} autoPlay muted loop playsInline className="h-full w-full object-cover" /> : <img src={file.url} alt="" className="h-full w-full object-cover" />) : <button onClick={() => fileRef.current?.click()} className="flex h-full w-full items-center justify-center bg-elevated text-sm text-muted">{mode === "video" ? "Pick a video" : "Pick a photo"}</button>)}
          {mode === "text" && <div className="flex h-full items-center justify-center p-6 text-center font-bold text-white" style={{ fontSize: size }}>{text || "Type something"}</div>}
          {overlays.map((o, k) => <span key={k} className="absolute -translate-x-1/2 -translate-y-1/2 text-4xl" style={{ left: `${o.x * 100}%`, top: `${o.y * 100}%` }}>{o.emoji}</span>)}
        </div>
        <input ref={fileRef} type="file" accept={mode === "video" ? "video/mp4,video/webm,video/quicktime" : "image/*"} hidden onChange={(e) => e.target.files?.[0] && setFile({ f: e.target.files[0], url: URL.createObjectURL(e.target.files[0]) })} />
        <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={500} rows={2} placeholder={mode === "text" ? "Your text" : "Caption (optional)"} aria-label="Story text" className="mt-2 w-full resize-none rounded-xl bg-bg p-2 text-sm outline-none" />
        {mode === "text" && (
          <div className="mt-1 flex items-center gap-1">
            {Object.keys(BG).map((b) => <button key={b} aria-label={`Background ${b}`} onClick={() => setBg(b)} className={cx("h-7 w-7 rounded-full bg-gradient-to-br", BG[b], bg === b && "ring-2 ring-white")} />)}
            <input type="range" min={18} max={56} value={size} onChange={(e) => setSize(Number(e.target.value))} aria-label="Font size" className="ml-2 flex-1" />
          </div>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-1">
          {STICKERS.map((s) => (
            <button key={s} aria-label={`Add sticker ${s} (then tap the story)`} onClick={() => ((document.getElementById("story-canvas") as HTMLElement).dataset.sticker = s, toast("Tap the story to place it"))} className="flex h-9 w-9 items-center justify-center rounded-lg text-xl hover:bg-elevated">{s}</button>
          ))}
        </div>
        <div className="mt-2 flex items-center gap-2">
          <select value={audience} onChange={(e) => setAudience(e.target.value)} aria-label="Who can see this story" className="h-11 rounded-xl border border-line bg-bg px-2 text-sm">
            <option value="public">Public</option><option value="followers">Followers</option><option value="friends">Friends</option><option value="close_friends">Close friends</option>
          </select>
          <Button className="flex-1" loading={busy} disabled={mode !== "text" ? !file : !text.trim()} onClick={() => void publish()}>Share 24 h</Button>
        </div>
      </div>
    </div>
  );
}
