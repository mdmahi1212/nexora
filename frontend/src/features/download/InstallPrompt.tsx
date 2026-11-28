import { Link } from "react-router-dom";
import { ArrowRight, Download, WifiOff } from "lucide-react";
import { cx } from "@/components/ui";

/**
 * Shown on the website wherever an offline / LAN / local feature would need the NEXORA app
 * (browsers can't open raw TCP/UDP sockets, so the website can only use the internet).
 */
export function InstallPrompt({ feature = "Offline & LAN features", compact, className }: { feature?: string; compact?: boolean; className?: string }) {
  if (compact)
    return (
      <Link to="/download" className={cx("inline-flex items-center gap-1.5 rounded-full bg-primary/12 px-2.5 py-1 text-xs font-semibold text-primary hover:bg-primary/20", className)}>
        <Download className="h-3.5 w-3.5" /> {feature}: get the app <ArrowRight className="h-3 w-3" />
      </Link>
    );
  return (
    <section className={cx("relative overflow-hidden rounded-2xl border border-line bg-surface p-4 sm:p-5", className)} data-testid="install-prompt">
      <div className="pointer-events-none absolute -right-10 -top-10 h-36 w-36 rounded-full bg-peach/40 blur-2xl" />
      <div className="relative flex flex-wrap items-center gap-4">
        <div className="flex h-12 w-12 shrink-0 animate-float items-center justify-center rounded-2xl bg-gradient-to-br from-[#fff8ef] to-[#f2dcc4] text-primary shadow-[0_14px_24px_-14px_rgb(185_83_42/0.7)]">
          <WifiOff className="h-6 w-6" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="font-semibold">{feature} need the NEXORA app</div>
          <p className="text-sm text-muted">
            The website works over the internet. Install the app on your PC or phone to chat with people nearby with no internet, use your Wi-Fi or
            hotspot, and connect your computers with LinkBridge.
          </p>
        </div>
        <Link to="/download" className="bg-primary inline-flex h-11 items-center gap-2 rounded-xl px-4 text-sm font-semibold text-white">
          <Download className="h-4 w-4" /> Get the app
        </Link>
      </div>
    </section>
  );
}
