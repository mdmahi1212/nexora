import { useEffect, useRef, useState } from "react";
import { ThumbsUp } from "lucide-react";
import { cx } from "@/components/ui";
import { REACTIONS, type ReactionKind } from "@/services/social/types";

const emojiOf = (k: ReactionKind) => REACTIONS.find((r) => r.kind === k)!.emoji;
const labelOf = (k: ReactionKind) => REACTIONS.find((r) => r.kind === k)!.label;

/** React button: click = like/unlike; hover (desktop) or long-press (mobile) opens the 6-reaction picker.
 *  Keyboard: Enter/Space toggles like, ArrowUp opens the picker, arrows move, Esc closes. */
export function ReactionButton({ value, onChange }: { value: ReactionKind | null; onChange: (k: ReactionKind | null) => void }) {
  const [open, setOpen] = useState(false);
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hover = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | TouchEvent) => !wrap.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("touchstart", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("touchstart", close);
    };
  }, [open]);

  return (
    <div
      ref={wrap}
      className="relative flex-1"
      onMouseEnter={() => (hover.current = setTimeout(() => setOpen(true), 450))}
      onMouseLeave={() => {
        if (hover.current) clearTimeout(hover.current);
        hover.current = setTimeout(() => setOpen(false), 300);
      }}
    >
      {open && (
        <div role="menu" aria-label="Reactions" className="absolute bottom-12 left-0 z-20 flex gap-1 rounded-full border border-line bg-surface p-1.5 shadow-xl">
          {REACTIONS.map((r) => (
            <button
              key={r.kind}
              role="menuitemradio"
              aria-checked={value === r.kind}
              aria-label={r.label}
              title={r.label}
              onClick={() => {
                onChange(value === r.kind ? null : r.kind);
                setOpen(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") setOpen(false);
                if (e.key === "ArrowRight") (e.currentTarget.nextElementSibling as HTMLElement | null)?.focus();
                if (e.key === "ArrowLeft") (e.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
              }}
              className={cx(
                "flex h-10 w-10 items-center justify-center rounded-full text-2xl transition-transform duration-150 hover:scale-125 focus:scale-125 motion-reduce:transition-none",
                value === r.kind && "bg-primary/20",
              )}
            >
              {r.emoji}
            </button>
          ))}
        </div>
      )}
      <button
        aria-label={value ? `Reacted ${labelOf(value)}. Change reaction` : "Like"}
        aria-haspopup="menu"
        className={cx("flex h-11 w-full items-center justify-center gap-2 rounded-xl text-sm font-medium transition-colors hover:bg-elevated", value ? "text-primary" : "text-muted")}
        onClick={() => {
          if (longPressed.current) {
            longPressed.current = false;
            return;
          }
          onChange(value ? null : "like");
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") {
            e.preventDefault();
            setOpen(true);
            setTimeout(() => (wrap.current?.querySelector('[role="menuitemradio"]') as HTMLElement | null)?.focus(), 0);
          }
        }}
        onTouchStart={() => (press.current = setTimeout(() => ((longPressed.current = true), setOpen(true)), 450))}
        onTouchEnd={() => press.current && clearTimeout(press.current)}
        onContextMenu={(e) => e.preventDefault()}
      >
        {value ? <span className="text-lg leading-none">{emojiOf(value)}</span> : <ThumbsUp className="h-5 w-5" />}
        {value ? labelOf(value) : "Like"}
      </button>
    </div>
  );
}

export function ReactionSummary({ summary, total }: { summary: { kind: ReactionKind; count: number }[]; total: number }) {
  if (!total) return null;
  return (
    <span className="inline-flex items-center gap-1 text-sm text-muted" aria-label={`${total} reactions`}>
      <span className="flex -space-x-1">
        {summary.slice(0, 3).map((s) => (
          <span key={s.kind} className="flex h-5 w-5 items-center justify-center rounded-full bg-elevated text-xs ring-2 ring-surface" title={`${labelOf(s.kind)} ${s.count}`}>
            {emojiOf(s.kind)}
          </span>
        ))}
      </span>
      {total}
    </span>
  );
}
