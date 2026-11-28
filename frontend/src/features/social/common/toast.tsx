import { create } from "zustand";
import { AlertTriangle, CheckCircle2, X } from "lucide-react";
import { cx } from "@/components/ui";

interface Toast {
  id: number;
  kind: "error" | "ok";
  text: string;
}
let seq = 0;
export const useToasts = create<{ items: Toast[] }>(() => ({ items: [] }));

export function toast(text: string, kind: Toast["kind"] = "ok") {
  const id = ++seq;
  useToasts.setState((s) => ({ items: [...s.items.slice(-2), { id, kind, text }] }));
  setTimeout(() => useToasts.setState((s) => ({ items: s.items.filter((t) => t.id !== id) })), 4000);
}

export function Toaster() {
  const items = useToasts((s) => s.items);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-20 z-[60] flex flex-col items-center gap-2 px-4 md:bottom-6" aria-live="polite">
      {items.map((t) => (
        <div
          key={t.id}
          role={t.kind === "error" ? "alert" : "status"}
          className={cx(
            "pointer-events-auto flex max-w-md items-center gap-2 rounded-xl border px-3 py-2 text-sm shadow-lg",
            t.kind === "error" ? "border-danger/40 bg-surface text-text" : "border-line bg-elevated text-text",
          )}
        >
          {t.kind === "error" ? <AlertTriangle className="h-4 w-4 shrink-0 text-danger" /> : <CheckCircle2 className="h-4 w-4 shrink-0 text-secondary" />}
          <span className="flex-1">{t.text}</span>
          <button aria-label="Dismiss" onClick={() => useToasts.setState((s) => ({ items: s.items.filter((x) => x.id !== t.id) }))}>
            <X className="h-4 w-4 text-muted" />
          </button>
        </div>
      ))}
    </div>
  );
}
