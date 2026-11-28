import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { cx } from "@/components/ui";
import { abs } from "@/services/social/api";
import type { MediaItem } from "@/services/social/types";

/** 1 / 2 / 3 / 4+ layouts; grids use the 320 px thumbnail, the lightbox loads full size. */
export function MediaGrid({ media }: { media: MediaItem[] }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!media.length) return null;
  const shown = media.slice(0, 4);
  const extra = media.length - shown.length;
  const n = shown.length;
  return (
    <>
      <div className={cx("mt-3 grid gap-1 overflow-hidden rounded-xl", n === 1 ? "grid-cols-1" : "grid-cols-2", n === 3 && "grid-rows-2")}>
        {shown.map((m, i) => (
          <button
            key={m.id}
            onClick={() => setOpen(i)}
            aria-label={`Open image ${i + 1} of ${media.length}`}
            className={cx("relative block overflow-hidden bg-elevated", n === 1 ? "max-h-[520px]" : "aspect-square", n === 3 && i === 0 && "row-span-2 aspect-auto")}
          >
            <img
              src={abs(n === 1 ? m.url : m.thumb_url) ?? undefined}
              srcSet={m.thumb_url && m.url ? `${abs(m.thumb_url)} 320w, ${abs(m.url)} 1080w` : undefined}
              sizes={n === 1 ? "(max-width: 680px) 100vw, 680px" : "340px"}
              width={m.width ?? undefined}
              height={m.height ?? undefined}
              loading="lazy"
              alt=""
              className={cx("h-full w-full", n === 1 ? "object-contain" : "object-cover")}
            />
            {i === 3 && extra > 0 && <span className="absolute inset-0 flex items-center justify-center bg-black/55 text-2xl font-bold text-white">+{extra}</span>}
          </button>
        ))}
      </div>
      {open !== null && <Lightbox media={media} index={open} onClose={() => setOpen(null)} />}
    </>
  );
}

export function Lightbox({ media, index, onClose }: { media: MediaItem[]; index: number; onClose: () => void }) {
  const [i, setI] = useState(index);
  const ref = useRef<HTMLDivElement>(null);
  const prevFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    prevFocus.current = document.activeElement as HTMLElement;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") setI((x) => Math.min(media.length - 1, x + 1));
      if (e.key === "ArrowLeft") setI((x) => Math.max(0, x - 1));
      if (e.key === "Tab") {
        // focus trap
        const els = ref.current?.querySelectorAll<HTMLElement>("button");
        if (!els?.length) return;
        const first = els[0], last = els[els.length - 1];
        if (e.shiftKey && document.activeElement === first) (e.preventDefault(), last.focus());
        else if (!e.shiftKey && document.activeElement === last) (e.preventDefault(), first.focus());
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prevFocus.current?.focus();
    };
  }, [media.length, onClose]);

  const m = media[i];
  return (
    <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Image viewer" className="fixed inset-0 z-[70] flex items-center justify-center bg-black/90 outline-none" onClick={onClose}>
      <img src={abs(m.url) ?? undefined} alt="" className="max-h-[92vh] max-w-[96vw] object-contain" onClick={(e) => e.stopPropagation()} />
      <button aria-label="Close" onClick={onClose} className="absolute right-3 top-3 flex h-11 w-11 items-center justify-center rounded-full bg-black/50 text-white">
        <X className="h-6 w-6" />
      </button>
      {i > 0 && (
        <button aria-label="Previous image" onClick={(e) => (e.stopPropagation(), setI(i - 1))} className="absolute left-3 flex h-11 w-11 items-center justify-center rounded-full bg-black/50 text-white">
          <ChevronLeft className="h-6 w-6" />
        </button>
      )}
      {i < media.length - 1 && (
        <button aria-label="Next image" onClick={(e) => (e.stopPropagation(), setI(i + 1))} className="absolute right-3 flex h-11 w-11 items-center justify-center rounded-full bg-black/50 text-white">
          <ChevronRight className="h-6 w-6" />
        </button>
      )}
      <span className="absolute bottom-4 text-sm text-white/80">{i + 1} / {media.length}</span>
    </div>
  );
}
