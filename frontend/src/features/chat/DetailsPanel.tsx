import { useParams } from "react-router-dom";
import { X } from "lucide-react";
import { Avatar, Button } from "@/components/ui";
import { conversationTitle, useChat } from "@/stores/chat";
import { myId, useSession } from "@/stores/session";
import { useNet } from "@/network/chatService";

export function DetailsPanel({ onClose }: { onClose: () => void }) {
  const { id = "" } = useParams();
  const conv = useChat((s) => s.conversations[id]);
  const online = useChat((s) => s.online);
  const tcpInfo = useNet((s) => s.tcpInfo);
  const gateway = useSession((s) => s.gateway);
  const me = myId();
  if (!conv) return null;

  return (
    <aside className="flex h-full flex-col overflow-y-auto" aria-label="Conversation details">
      <div className="flex min-h-16 items-center border-b border-line px-4">
        <div className="flex-1 font-semibold">Details</div>
        <Button size="icon" variant="ghost" aria-label="Close details" onClick={onClose}>
          <X className="h-5 w-5" />
        </Button>
      </div>
      <div className="flex flex-col items-center gap-2 p-6 text-center">
        <Avatar id={conv.id} name={conversationTitle(conv, me)} size={72} />
        <div className="text-lg font-semibold">{conversationTitle(conv, me)}</div>
        <div className="text-xs text-muted">{conv.kind === "GROUP" ? "Group" : "Direct message"}</div>
      </div>

      <section className="px-4 pb-4">
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Members</h3>
        <ul className="space-y-1">
          {conv.members.map((m) => (
            <li key={m.id} className="flex items-center gap-3 rounded-xl px-2 py-2">
              <Avatar id={m.id} name={m.display_name} size={32} online={online[m.id]} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm">
                  {m.display_name}
                  {m.id === me && <span className="text-muted"> (you)</span>}
                </div>
                {m.role && <div className="text-[11px] text-muted">{m.role.toLowerCase()}</div>}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="mx-4 mb-4 space-y-1.5 rounded-xl bg-bg p-3 text-xs">
        <h3 className="mb-1 font-semibold uppercase tracking-wider text-muted">Transport</h3>
        <Row k="Lives on" v={[conv.onLocal && "LAN gateway", conv.onCloud && "Cloudflare"].filter(Boolean).join(" + ")} />
        {conv.onLocal && (
          <>
            <Row k="Gateway" v={gateway?.gateway_name ?? "—"} />
            <Row k="TCP broker" v={tcpInfo?.broker ?? "—"} />
            <Row k="Adapter socket" v={tcpInfo?.tcpLocal ?? "—"} />
          </>
        )}
        <Row k="Conversation" v={conv.id.slice(0, 8) + "…"} />
      </section>
    </aside>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-3">
      <span className="text-muted">{k}</span>
      <span className="truncate text-right font-mono text-text/90">{v}</span>
    </div>
  );
}
