import { Cloud, CloudOff, Loader2, Network } from "lucide-react";
import { cx } from "@/components/ui";
import { previewRoute, useNet } from "@/network/chatService";
import { useChat } from "@/stores/chat";
import type { Conversation } from "@/types";

/** Always-visible route indicator — what NetworkManager would pick for the next message right now. */
export function RouteBadge({ conversation }: { conversation: Conversation }) {
  useNet((s) => s.version); // re-render on every NetworkManager change
  useChat((s) => s.online);
  const queued = useNet((s) => s.outbox[conversation.id] ?? 0);
  const state = useNet((s) => s.state);
  const route = previewRoute(conversation.id);

  let label: string;
  let tone: "local" | "cloud" | "wait" | "off";
  let icon = <Network className="h-3.5 w-3.5" />;
  if (state === "INITIALIZING" || route === null) [label, tone, icon] = ["CHECKING…", "wait", <Loader2 className="h-3.5 w-3.5 animate-spin" />];
  else if (route === "LOCAL") [label, tone] = ["LOCAL · TCP", "local"];
  else if (route === "CLOUD") [label, tone, icon] = ["CLOUD", "cloud", <Cloud className="h-3.5 w-3.5" />];
  else [label, tone, icon] = [`OFFLINE${queued ? ` · ${queued} queued` : ""}`, "off", <CloudOff className="h-3.5 w-3.5" />];
  if (route !== "QUEUE" && queued) label += ` · ${queued} queued`;

  return (
    <span
      className={cx(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold tracking-wide",
        tone === "local" && "bg-secondary/15 text-secondary",
        tone === "cloud" && "bg-primary/15 text-primary",
        tone === "wait" && "bg-elevated text-muted",
        tone === "off" && "bg-danger/15 text-danger",
      )}
      title={`Next message goes: ${label}`}
      data-testid="route-badge"
    >
      {icon}
      {label}
    </span>
  );
}
