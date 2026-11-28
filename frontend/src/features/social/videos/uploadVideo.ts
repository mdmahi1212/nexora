import { uploadMedia } from "@/services/social/api";

export const VIDEO_MAX = 25 * 1024 * 1024;

/** Upload an MP4/WebM (≤ 25 MB, stored free in D1 chunks) with a poster frame grabbed in the browser. */
export async function uploadVideo(file: File, onProgress: (f: number) => void = () => {}): Promise<string> {
  if (file.size > VIDEO_MAX) throw new Error("Videos can be up to 25 MB");
  const meta = await new Promise<{ w: number; h: number; ms: number; poster: Blob | null }>((resolve) => {
    const v = document.createElement("video");
    v.preload = "metadata";
    v.muted = true;
    v.src = URL.createObjectURL(file);
    v.onloadeddata = () => (v.currentTime = Math.min(1, v.duration / 2 || 0));
    v.onseeked = () => {
      const c = document.createElement("canvas");
      const scale = Math.min(1, 320 / Math.max(v.videoWidth, v.videoHeight));
      c.width = Math.round(v.videoWidth * scale);
      c.height = Math.round(v.videoHeight * scale);
      c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
      c.toBlob((b) => resolve({ w: v.videoWidth, h: v.videoHeight, ms: Math.round(v.duration * 1000), poster: b }), "image/jpeg", 0.8);
    };
    v.onerror = () => resolve({ w: 0, h: 0, ms: 0, poster: null });
  });
  const fd = new FormData();
  fd.append("kind", "video");
  fd.append("file", file);
  if (meta.poster) fd.append("thumb", new File([meta.poster], "poster.jpg", { type: "image/jpeg" }));
  if (meta.w) (fd.append("width", String(meta.w)), fd.append("height", String(meta.h)), fd.append("duration_ms", String(meta.ms)));
  return (await uploadMedia(fd, onProgress).promise).media.id;
}
