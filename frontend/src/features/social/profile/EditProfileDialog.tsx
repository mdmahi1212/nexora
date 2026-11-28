import { useRef, useState } from "react";
import { Camera, ImagePlus, X } from "lucide-react";
import { Button, Input } from "@/components/ui";
import { cloudApi } from "@/lib/cloudApi";
import { errorText } from "@/lib/http";
import { prepareImage } from "@/lib/image";
import { abs, socialApi, uploadMedia } from "@/services/social/api";
import type { Profile } from "@/services/social/types";
import { toast } from "../common/toast";

async function uploadImage(file: File, onProgress: (f: number) => void): Promise<string> {
  const img = await prepareImage(file);
  await cloudApi.me();
  const f = new FormData();
  const ext = img.mime === "image/webp" ? "webp" : "jpg";
  f.append("file", new File([img.full], `image.${ext}`, { type: img.mime }));
  f.append("thumb", new File([img.thumb], `thumb.${ext}`, { type: img.mime }));
  f.append("kind", "image");
  f.append("width", String(img.width));
  f.append("height", String(img.height));
  return (await uploadMedia(f, onProgress).promise).media.id;
}

export function EditProfileDialog({ profile, onClose, onSaved }: { profile: Profile; onClose: () => void; onSaved: () => void }) {
  const u = profile.user;
  const [name, setName] = useState(u.display_name);
  const [bio, setBio] = useState(u.bio);
  const [website, setWebsite] = useState(u.website ?? "");
  const [interests, setInterests] = useState(u.interests.join(", "));
  const [avatar, setAvatar] = useState<{ id: string; preview: string } | null>(null);
  const [cover, setCover] = useState<{ id: string; preview: string } | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const avatarRef = useRef<HTMLInputElement>(null);
  const coverRef = useRef<HTMLInputElement>(null);

  async function pick(file: File | undefined, set: (v: { id: string; preview: string }) => void) {
    if (!file) return;
    try {
      setProgress(0);
      const id = await uploadImage(file, setProgress);
      set({ id, preview: URL.createObjectURL(file) });
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setProgress(null);
    }
  }

  async function save() {
    const tags = interests.split(/[,\s]+/).map((t) => t.replace(/^#/, "").trim().toLowerCase()).filter(Boolean).slice(0, 10);
    if (website && !website.startsWith("https://")) return toast("Website must start with https://", "error");
    setBusy(true);
    try {
      await socialApi.updateMe({
        display_name: name.trim(),
        bio,
        website: website.trim() || null,
        interests: tags,
        ...(avatar ? { avatar_media_id: avatar.id } : {}),
        ...(cover ? { cover_media_id: cover.id } : {}),
      });
      toast("Profile updated");
      onSaved();
      onClose();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Edit profile" className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-surface sm:max-w-lg sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center border-b border-line p-3">
          <h2 className="flex-1 font-semibold">Edit profile</h2>
          <button aria-label="Close" onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-elevated"><X className="h-5 w-5" /></button>
        </div>
        <div className="space-y-3 overflow-y-auto p-4">
          <div className="relative h-28 overflow-hidden rounded-xl bg-gradient-to-br from-primary/40 to-secondary/30">
            {(cover?.preview || u.cover_url) && <img src={cover?.preview ?? abs(u.cover_url)!} alt="" className="h-full w-full object-cover" />}
            <button aria-label="Change cover" onClick={() => coverRef.current?.click()} className="absolute right-2 top-2 flex h-11 w-11 items-center justify-center rounded-full bg-black/50 text-white"><ImagePlus className="h-5 w-5" /></button>
            <input ref={coverRef} type="file" accept="image/*" hidden onChange={(e) => void pick(e.target.files?.[0], setCover)} />
          </div>
          <div className="flex items-center gap-3">
            <button aria-label="Change avatar" onClick={() => avatarRef.current?.click()} className="relative h-20 w-20 overflow-hidden rounded-full bg-elevated">
              {(avatar?.preview || u.avatar_full_url) && <img src={avatar?.preview ?? abs(u.avatar_full_url)!} alt="" className="h-full w-full object-cover" />}
              <span className="absolute inset-0 flex items-center justify-center bg-black/40 text-white"><Camera className="h-5 w-5" /></span>
            </button>
            <input ref={avatarRef} type="file" accept="image/*" hidden onChange={(e) => void pick(e.target.files?.[0], setAvatar)} />
            {progress !== null && <span className="text-sm text-muted">Uploading {Math.round(progress * 100)}%…</span>}
          </div>
          <Input label="Display name" name="display_name" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} />
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-muted">Bio ({300 - bio.length} left)</span>
            <textarea value={bio} onChange={(e) => setBio(e.target.value)} maxLength={300} rows={3} className="w-full resize-none rounded-xl border border-line bg-bg p-3 text-sm outline-none focus:border-primary" />
          </label>
          <Input label="Website (https://…)" name="website" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" maxLength={200} />
          <Input label="Interests (up to 10, comma separated)" name="interests" value={interests} onChange={(e) => setInterests(e.target.value)} placeholder="music, coding, seoul" />
        </div>
        <div className="safe-bottom border-t border-line p-3">
          <Button className="w-full" onClick={() => void save()} loading={busy} disabled={progress !== null}>Save</Button>
        </div>
      </div>
    </div>
  );
}
