import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { AlertTriangle, Loader2, RotateCw } from "lucide-react";
import { hueFor, initials } from "@/lib/format";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
export { cx };

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ghost" | "subtle" | "danger";
  loading?: boolean;
  size?: "md" | "icon";
};

export const Button = forwardRef<HTMLButtonElement, BtnProps>(function Button(
  { variant = "primary", loading, size = "md", className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cx(
        "inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed select-none",
        size === "md" ? "h-11 px-4 text-sm" : "h-11 w-11 shrink-0",
        variant === "primary" && "bg-primary text-white hover:bg-primary/90 active:bg-primary/80",
        variant === "ghost" && "text-muted hover:text-text hover:bg-elevated",
        variant === "subtle" && "bg-elevated text-text hover:bg-elevated/70",
        variant === "danger" && "bg-danger/15 text-danger hover:bg-danger/25",
        className,
      )}
      {...rest}
    >
      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
});

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { label?: string }>(function Input(
  { label, className, id, ...rest },
  ref,
) {
  const inputId = id ?? rest.name;
  return (
    <label className="block" htmlFor={inputId}>
      {label && <span className="mb-1.5 block text-xs font-medium text-muted">{label}</span>}
      <input
        ref={ref}
        id={inputId}
        className={cx(
          "h-11 w-full rounded-xl border border-line bg-bg px-3.5 text-sm text-text placeholder:text-muted/60 outline-none transition-colors focus:border-primary",
          className,
        )}
        {...rest}
      />
    </label>
  );
});

export function Avatar({ id, name, size = 40, online, src }: { id: string; name: string; size?: number; online?: boolean; src?: string | null }) {
  const hue = hueFor(id);
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      {src ? (
        <img src={src} alt="" loading="lazy" className="h-full w-full rounded-full bg-elevated object-cover" />
      ) : (
      <div
        className="flex h-full w-full items-center justify-center rounded-full font-semibold text-white"
        style={{ background: `linear-gradient(135deg, hsl(${hue} 65% 55%), hsl(${(hue + 40) % 360} 60% 45%))`, fontSize: size * 0.38 }}
        aria-hidden
      >
        {initials(name)}
      </div>
      )}
      {online !== undefined && (
        <span
          className={cx("absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-surface", online ? "bg-secondary" : "bg-muted/40")}
          aria-label={online ? "online" : "offline"}
        />
      )}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 p-6 text-sm text-muted" role="status">
      <span className="relative flex h-10 w-10 items-center justify-center">
        <span className="orb absolute inset-1 opacity-90" />
        <Loader2 className="relative h-5 w-5 animate-spin text-white" />
      </span>
      {label}
    </div>
  );
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
      <div className="relative mb-1 h-20 w-20">
        <div className="absolute inset-2 rounded-full bg-peach/40 blur-xl" />
        <div className="relative flex h-full w-full animate-float items-center justify-center rounded-[26px] bg-gradient-to-br from-[#fff8ef] to-[#f2dcc4] text-primary shadow-[inset_0_-6px_14px_rgb(185_83_42/0.18),0_18px_30px_-16px_rgb(185_83_42/0.6)] [&_svg]:h-8 [&_svg]:w-8">
          {icon}
        </div>
      </div>
      <div className="text-lg font-semibold">{title}</div>
      {body && <p className="max-w-xs text-sm text-muted">{body}</p>}
      {action}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="m-3 flex items-start gap-3 rounded-xl border border-danger/30 bg-danger/10 p-3 text-sm" role="alert">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
      <div className="flex-1 text-text/90">{message}</div>
      {onRetry && (
        <button onClick={onRetry} className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
          <RotateCw className="h-3.5 w-3.5" /> Retry
        </button>
      )}
    </div>
  );
}
