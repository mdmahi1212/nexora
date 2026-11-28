import { useEffect, useRef, useState } from "react";
import { BarChart3, Eye, ImagePlus, Loader2, MapPin, RotateCw, Smile, X } from "lucide-react";
import { PollEditor, type PollDraft } from "../polls/PollCard";
import { Button, cx } from "@/components/ui";
import { cloudApi } from "@/lib/cloudApi";
import { kvDel, kvGet, kvSet } from "@/lib/db";
import { errorText } from "@/lib/http";
import { prepareImage } from "@/lib/image";
import { socialApi, uploadMedia } from "@/services/social/api";
import type { Post, PostAudience, UserBrief } from "@/services/social/types";
import { useSession } from "@/stores/session";
import { RichText, UserAvatar } from "../common/bits";
import { toast } from "../common/toast";
import { AudienceSelector } from "./AudienceSelector";

const EMOJI = "😀 😂 🥹 😍 🥰 😎 🤔 😮 😢 😡 👍 👏 🙏 🔥 🎉 ❤️ 💜 ✨ 🌸 🍜 ☕ 📚 🎮 🎵".split(" ");
const MAX_IMAGES = 10;

interface Upload {
  key: string;
  file: File;
  preview: string;
  progress: number;
  status: "preparing" | "uploading" | "done" | "error";
  mediaId?: string;
  error?: string;
  abort?: () => void;
}

export function PostComposer({ onPosted, communityId, postType, placeholder }: { onPosted: (p: Post) => void; communityId?: string; postType?: string; placeholder?: string }) {
  const me = useSession((s) => s.cloudUser);
  const draftKey = `draft:post:${communityId ?? "home"}`;
  const [text, setText] = useState("");
  const [audience, setAudience] = useState<PostAudience>("public");
  const [location, setLocation] = useState("");
  const [showLoc, setShowLoc] = useState(false);
  const [emoji, setEmoji] = useState(false);
  const [preview, setPreview] = useState(false);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [busy, setBusy] = useState(false);
  const [poll, setPoll] = useState<PollDraft | null>(null);
  const [focused, setFocused] = useState(false);
  const [mention, setMention] = useState<{ q: string; users: UserBrief[] } | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // drafts persist in IndexedDB
  useEffect(() => {
    void kvGet<{ text: string; audience: PostAudience; location: string }>(draftKey).then((d) => {
      if (d) {
        setText(d.text);
        setAudience(d.audience);
        setLocation(d.location);
        setShowLoc(!!d.location);
      } else if (!communityId) void socialApi.privacy().then((r) => setAudience(r.privacy.default_post_audience)).catch(() => {});
    });
  }, [draftKey, communityId]);
  useEffect(() => {
    const t = setTimeout(() => void (text || location ? kvSet(draftKey, { text, audience, location }) : kvDel(draftKey)), 400);
    return () => clearTimeout(t);
  }, [text, audience, location, draftKey]);

  useEffect(() => {
    const el = ta.current;
    if (el) (el.style.height = "auto"), (el.style.height = Math.min(el.scrollHeight, 320) + "px");
  }, [text, focused]);

  // @mention autocomplete (debounced people search)
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    const before = text.slice(0, el.selectionStart ?? text.length);
    const m = before.match(/(?:^|\s)@([a-zA-Z0-9_.]{1,32})$/);
    if (!m) return setMention(null);
    const q = m[1];
    const t = setTimeout(async () => {
      try {
        const r = await socialApi.searchUsers(q);
        setMention({ q, users: r.users.slice(0, 5) });
      } catch {
        setMention(null);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [text]);

  function insertMention(u: UserBrief) {
    const el = ta.current!;
    const pos = el.selectionStart ?? text.length;
    const before = text.slice(0, pos).replace(/@([a-zA-Z0-9_.]{1,32})$/, `@${u.username} `);
    setText(before + text.slice(pos));
    setMention(null);
    requestAnimationFrame(() => (el.focus(), el.setSelectionRange(before.length, before.length)));
  }

  const patch = (key: string, p: Partial<Upload>) => setUploads((us) => us.map((u) => (u.key === key ? { ...u, ...p } : u)));

  async function startUpload(u: Upload) {
    patch(u.key, { status: "preparing", error: undefined, progress: 0 });
    try {
      const img = await prepareImage(u.file);
      await cloudApi.me(); // make sure the access token is fresh before XHR
      const form = new FormData();
      const ext = img.mime === "image/webp" ? "webp" : "jpg";
      form.append("file", new File([img.full], `image.${ext}`, { type: img.mime }));
      form.append("thumb", new File([img.thumb], `thumb.${ext}`, { type: img.mime }));
      form.append("kind", "image");
      form.append("width", String(img.width));
      form.append("height", String(img.height));
      const job = uploadMedia(form, (f) => patch(u.key, { progress: f }));
      patch(u.key, { status: "uploading", abort: job.abort });
      const r = await job.promise;
      patch(u.key, { status: "done", progress: 1, mediaId: r.media.id, abort: undefined });
    } catch (e) {
      patch(u.key, { status: "error", error: errorText(e), abort: undefined });
    }
  }

  function addFiles(files: FileList | null) {
    if (!files) return;
    const room = MAX_IMAGES - uploads.length;
    const list = [...files].filter((f) => f.type.startsWith("image/")).slice(0, room);
    if (files.length > room) toast(`Up to ${MAX_IMAGES} images per post.`, "error");
    const added = list.map((file) => ({ key: crypto.getRandomValues(new Uint32Array(2)).join("-"), file, preview: URL.createObjectURL(file), progress: 0, status: "preparing" as const }));
    setUploads((us) => [...us, ...added]);
    added.forEach((u) => void startUpload(u));
  }

  function removeUpload(u: Upload) {
    u.abort?.();
    URL.revokeObjectURL(u.preview);
    if (u.mediaId) void socialApi.deleteMedia(u.mediaId).catch(() => {}); // free the orphaned upload right away
    setUploads((us) => us.filter((x) => x.key !== u.key));
  }

  const uploading = uploads.some((u) => u.status === "preparing" || u.status === "uploading");
  const failed = uploads.some((u) => u.status === "error");
  const pollOk = !poll || (poll.question.trim() && poll.options.filter((o) => o.trim()).length >= 2);
  const canPost = (text.trim() || uploads.length || poll) && pollOk && !uploading && !failed && !busy;

  async function publish() {
    setBusy(true);
    try {
      const r = await socialApi.createPost({
        body: text.trim(),
        audience,
        media_ids: uploads.map((u) => u.mediaId!).filter(Boolean),
        location_text: location.trim() || null,
        community_id: communityId ?? null,
        post_type: postType ?? null,
        poll: poll ? { question: poll.question.trim(), options: poll.options.map((o) => o.trim()).filter(Boolean), multi: poll.multi, anonymous: poll.anonymous, closes_at: poll.closesInHours ? Date.now() + poll.closesInHours * 3600_000 : null } : undefined,
      });
      setPoll(null);
      onPosted(r.post);
      uploads.forEach((u) => URL.revokeObjectURL(u.preview));
      setText("");
      setUploads([]);
      setLocation("");
      setShowLoc(false);
      setPreview(false);
      await kvDel(draftKey);
      toast("Posted");
    } catch (e) {
      toast(`Couldn't post: ${errorText(e)}`, "error");
    } finally {
      setBusy(false);
    }
  }

  const expanded = focused || text || uploads.length;
  return (
    <section className="rounded-2xl border border-line bg-surface p-4" aria-label="Create a post">
      <div className="flex gap-3">
        <UserAvatar user={me ? { ...me, avatar_url: null, verified: false, username: me.username ?? "" } : null} size={40} />
        <div className="relative min-w-0 flex-1">
          {preview ? (
            <div className="min-h-[44px] rounded-xl bg-bg p-3 text-[15px]">{text ? <RichText text={text} /> : <span className="text-muted">Nothing to preview</span>}</div>
          ) : (
            <textarea
              ref={ta}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onFocus={() => setFocused(true)}
              maxLength={5000}
              rows={expanded ? 3 : 1}
              placeholder={placeholder ?? "What's happening? Use #hashtags and @mentions"}
              aria-label="Post text"
              className="min-h-11 w-full resize-none rounded-xl bg-bg px-3 py-2.5 text-[15px] outline-none placeholder:text-muted/60 focus:ring-1 focus:ring-primary"
            />
          )}
          {mention && mention.users.length > 0 && (
            <ul role="listbox" aria-label="Mention suggestions" className="absolute left-0 right-0 top-full z-20 mt-1 overflow-hidden rounded-xl border border-line bg-surface shadow-xl">
              {mention.users.map((u) => (
                <li key={u.id}>
                  <button type="button" role="option" aria-selected="false" onMouseDown={(e) => (e.preventDefault(), insertMention(u))} className="flex min-h-11 w-full items-center gap-2 px-3 text-left text-sm hover:bg-elevated">
                    <UserAvatar user={u} size={28} />
                    <span className="font-medium">{u.display_name}</span>
                    <span className="text-muted">@{u.username}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {text.length > 4500 && <p className="mt-1 text-right text-xs text-warn">{5000 - text.length} characters left</p>}
        </div>
      </div>

      {uploads.length > 0 && (
        <ul className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4" aria-label="Attached images">
          {uploads.map((u) => (
            <li key={u.key} className="relative aspect-square overflow-hidden rounded-xl bg-elevated">
              <img src={u.preview} alt="" className={cx("h-full w-full object-cover", u.status !== "done" && "opacity-60")} />
              {(u.status === "preparing" || u.status === "uploading") && (
                <div className="absolute inset-x-1 bottom-1 h-1.5 overflow-hidden rounded bg-black/50" role="progressbar" aria-valuenow={Math.round(u.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                  <div className="h-full bg-secondary transition-[width]" style={{ width: `${Math.max(5, u.progress * 100)}%` }} />
                </div>
              )}
              {u.status === "preparing" && <Loader2 className="absolute left-1/2 top-1/2 h-5 w-5 -translate-x-1/2 -translate-y-1/2 animate-spin" />}
              {u.status === "error" && (
                <button type="button" onClick={() => void startUpload(u)} title={u.error} className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/60 p-1 text-center text-[11px] text-white">
                  <RotateCw className="h-4 w-4" /> Retry
                  <span className="line-clamp-2 text-[10px] text-white/70">{u.error}</span>
                </button>
              )}
              <button type="button" aria-label={u.status === "uploading" ? "Cancel upload" : "Remove image"} onClick={() => removeUpload(u)} className="absolute right-1 top-1 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-white">
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {poll && <PollEditor value={poll} onChange={setPoll} />}

      {showLoc && (
        <label className="mt-3 flex items-center gap-2 rounded-xl bg-bg px-3">
          <MapPin className="h-4 w-4 text-muted" />
          <input value={location} onChange={(e) => setLocation(e.target.value)} maxLength={100} placeholder="Add a place (typed, no GPS)" aria-label="Location" className="h-10 flex-1 bg-transparent text-sm outline-none" />
        </label>
      )}

      {expanded ? (
        <div className="mt-3 flex flex-wrap items-center gap-1">
          <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => (addFiles(e.target.files), (e.target.value = ""))} />
          <button type="button" aria-label="Add images" onClick={() => fileRef.current?.click()} disabled={uploads.length >= MAX_IMAGES} className="flex h-11 w-11 items-center justify-center rounded-full text-secondary hover:bg-elevated disabled:opacity-40">
            <ImagePlus className="h-5 w-5" />
          </button>
          <div className="relative">
            <button type="button" aria-label="Add emoji" aria-expanded={emoji} onClick={() => setEmoji((x) => !x)} className="flex h-11 w-11 items-center justify-center rounded-full text-warn hover:bg-elevated">
              <Smile className="h-5 w-5" />
            </button>
            {emoji && (
              <div className="absolute bottom-12 left-0 z-20 grid w-64 grid-cols-8 gap-0.5 rounded-xl border border-line bg-surface p-2 shadow-xl">
                {EMOJI.map((e) => (
                  <button key={e} type="button" aria-label={`Insert ${e}`} onClick={() => (setText((t) => t + e), setEmoji(false), ta.current?.focus())} className="flex h-8 w-8 items-center justify-center rounded text-lg hover:bg-elevated">
                    {e}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button type="button" aria-label="Add location" aria-pressed={showLoc} onClick={() => setShowLoc((x) => !x)} className="flex h-11 w-11 items-center justify-center rounded-full text-danger hover:bg-elevated">
            <MapPin className="h-5 w-5" />
          </button>
          <button type="button" aria-label="Add poll" aria-pressed={!!poll} onClick={() => setPoll(poll ? null : { question: "", options: ["", ""], multi: false, anonymous: false, closesInHours: null })} className="flex h-11 w-11 items-center justify-center rounded-full text-primary hover:bg-elevated">
            <BarChart3 className="h-5 w-5" />
          </button>
          <button type="button" aria-label="Preview" aria-pressed={preview} onClick={() => setPreview((x) => !x)} className={cx("flex h-11 w-11 items-center justify-center rounded-full hover:bg-elevated", preview ? "text-primary" : "text-muted")}>
            <Eye className="h-5 w-5" />
          </button>
          <div className="ml-auto flex items-center gap-2">
            {!communityId && <AudienceSelector value={audience} onChange={setAudience} />}
            <Button onClick={() => void publish()} disabled={!canPost} loading={busy || uploading}>
              {uploading ? "Uploading…" : "Post"}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
