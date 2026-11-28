import type { ReactNode } from "react";
import { cx } from "@/components/ui";
import { pillFor } from "../stores/connections";

export function StatePill({ state, relayed }: { state?: string; relayed?: boolean }) {
  const [label, tone] = pillFor(state, relayed);
  return <span className={cx("inline-flex h-6 items-center whitespace-nowrap rounded-full px-2 text-[11px] font-semibold", tone)} data-testid="lb-state">{label}</span>;
}

export function Card({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-surface p-4">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        <div className="ml-auto">{action}</div>
      </div>
      {children}
    </section>
  );
}

export const Fp = ({ fp }: { fp: string }) => <code className="break-all font-mono text-[11px] text-muted">{fp}</code>;

export function ago(ms?: number | null) {
  if (!ms) return "never";
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`;
}
