/**
 * Client-side image pipeline (no paid server processing): resize to ≤1080 px + a 320 px thumbnail.
 * WebP when the browser can encode it (Chrome/Edge/Firefox), JPEG otherwise (Safari).
 * Both variants use the same format, which the Worker checks against the real bytes.
 */
export interface Prepared {
  full: Blob;
  thumb: Blob;
  width: number;
  height: number;
  mime: string;
}

const MAX_IN = 10 * 1024 * 1024; // spec: images ≤ 10 MB in
const MAX_OUT = 1_500_000; // ≤ 1.5 MB after resize (also D1's fallback storage limit)

async function encode(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob> {
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("could not encode image"))), mime, quality));
}

function draw(bmp: ImageBitmap, maxPx: number) {
  const scale = Math.min(1, maxPx / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d")!.drawImage(bmp, 0, 0, w, h);
  return c;
}

export async function prepareImage(file: File): Promise<Prepared> {
  if (!file.type.startsWith("image/")) throw new Error("Not an image.");
  if (file.size > MAX_IN) throw new Error("Image is larger than 10 MB.");
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    throw new Error("This image format can't be read by your browser.");
  }
  const fullC = draw(bmp, 1080);
  const thumbC = draw(bmp, 320);
  bmp.close();
  let mime = "image/webp";
  let full = await encode(fullC, mime, 0.82);
  if (full.type !== "image/webp") {
    mime = "image/jpeg"; // browser can't encode WebP → JPEG for both variants
    full = await encode(fullC, mime, 0.82);
  }
  for (let q = 0.72; full.size > MAX_OUT && q > 0.3; q -= 0.1) full = await encode(fullC, mime, q);
  if (full.size > MAX_OUT) throw new Error("Image is still too large after compression.");
  const thumb = await encode(thumbC, mime, 0.7);
  return { full, thumb, width: fullC.width, height: fullC.height, mime };
}
