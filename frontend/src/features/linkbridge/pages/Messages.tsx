import { useCallback, useEffect, useRef, useState } from "react";
import { Paperclip, Send } from "lucide-react";
import { Button, cx } from "@/components/ui";
import { lbApi } from "../services/api";
import { useLb } from "../stores/connections";
import type { LbConversation, LbMessage } from "../types";

/** LinkBridge Messages — device-to-device over the TLS links; stored only on these computers. */
export default function Messages() {
  const { peers, status } = useLb();
  const me = status?.device.id;
  const trusted = peers.filter((p) => p.trusted);
  const name = (id: string) => (id === me ? "You" : peers.find((p) => p.device_id === id)?.name || id.slice(0, 8));
  const [convs, setConvs] = useState<LbConversation[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<LbMessage[]>([]);
  const [text, setText] = useState("");
  const [picking, setPicking] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<LbMessage[] | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const loadConvs = useCallback(() => void lbApi.conversations().then(setConvs), []);
  const loadMsgs = useCallback(() => void (active && lbApi.messages(active).then(setMsgs)), [active]);
  useEffect(loadConvs, [loadConvs, peers]);
  useEffect(() => {
    loadMsgs();
    const t = setInterval(loadMsgs, 2000);
    return () => clearInterval(t);
  }, [loadMsgs]);
  useEffect(() => endRef.current?.scrollIntoView({ block: "end" }), [msgs.length]);

  const create = async () => {
    const r = await lbApi.createConversation(sel, sel.length > 1 ? title || undefined : undefined);
    if (r.ok && r.conversation) {
      setActive(r.conversation.id);
      setPicking(false);
      setSel([]);
      loadConvs();
    }
  };
  const send = async (files?: FileList | null) => {
    if (!active || (!text.trim() && !files?.length)) return;
    setBusy(true);
    try {
      const staged = files?.length ? await lbApi.stage([...files].map((f) => ({ file: f, path: f.name }))) : undefined;
      await lbApi.send(active, text, staged);
      setText("");
      loadMsgs();
      loadConvs();
    } finally {
      setBusy(false);
    }
  };
  const conv = convs.find((c) => c.id === active);

  return (
    <div className="flex h-[calc(100vh-9rem)] min-h-96 overflow-hidden rounded-2xl border border-line" data-testid="lb-messages">
      <aside className={cx("w-full shrink-0 flex-col border-r border-line md:flex md:w-64", active ? "hidden" : "flex")}>
        <div className="space-y-2 border-b border-line p-2">
          <input aria-label="Search messages" placeholder="Search messages" value={q}
            onChange={(e) => (setQ(e.target.value), e.target.value.trim() ? void lbApi.search(e.target.value).then(setHits) : setHits(null))}
            className="h-9 w-full rounded-lg border border-line bg-elevated px-3 text-sm" />
          <Button className="h-9 w-full" variant="subtle" onClick={() => setPicking(!picking)} disabled={!trusted.length}>New conversation</Button>
          {!trusted.length && <p className="text-xs text-muted">Pair a device first (Devices).</p>}
        </div>
        {picking && (
          <div className="space-y-1 border-b border-line p-2 text-sm">
            {trusted.map((p) => (
              <label key={p.device_id} className="flex items-center gap-2">
                <input type="checkbox" checked={sel.includes(p.device_id)} onChange={(e) => setSel(e.target.checked ? [...sel, p.device_id] : sel.filter((x) => x !== p.device_id))} />
                {p.name}
              </label>
            ))}
            {sel.length > 1 && <input aria-label="Group name" placeholder="Group name" value={title} onChange={(e) => setTitle(e.target.value)} className="h-8 w-full rounded-lg bg-elevated px-2" />}
            <Button className="h-9 w-full" disabled={!sel.length} onClick={create}>Start</Button>
          </div>
        )}
        <ul className="flex-1 overflow-y-auto">
          {(hits ?? null) !== null
            ? hits!.map((h) => (
                <li key={h.id}><button className="w-full px-3 py-2 text-left text-sm hover:bg-elevated" onClick={() => (setActive(h.conversation_id), setHits(null), setQ(""))}>{h.body}</button></li>
              ))
            : convs.map((c) => (
                <li key={c.id}>
                  <button onClick={() => setActive(c.id)} className={cx("w-full px-3 py-2 text-left hover:bg-elevated", active === c.id && "bg-elevated")}>
                    <div className="truncate text-sm font-medium">{c.title || c.members.filter((m) => m !== me).map(name).join(", ")}</div>
                    <div className="truncate text-xs text-muted">{c.last_body || "No messages yet"}</div>
                  </button>
                </li>
              ))}
        </ul>
      </aside>
      <section className={cx("min-w-0 flex-1 flex-col", active ? "flex" : "hidden md:flex")}>
        {!conv ? (
          <div className="m-auto p-6 text-center text-sm text-muted">Pick a conversation. LinkBridge messages go straight to the other computers over encrypted TLS — no internet or cloud needed.</div>
        ) : (
          <>
            <header className="flex items-center gap-2 border-b border-line px-3 py-2">
              <button className="text-sm text-muted md:hidden" onClick={() => setActive(null)}>←</button>
              <b className="truncate text-sm">{conv.title || conv.members.filter((m) => m !== me).map(name).join(", ")}</b>
              <span className="text-xs text-muted">{conv.members.length - 1} device(s)</span>
            </header>
            <div className="flex-1 space-y-2 overflow-y-auto p-3">
              {msgs.map((m) => {
                const mine = m.sender_id === me;
                return (
                  <div key={m.id} className={cx("max-w-[80%] rounded-2xl px-3 py-2 text-sm", mine ? "ml-auto bg-primary/20" : "bg-elevated")}>
                    {!mine && <div className="text-[11px] font-semibold text-secondary">{name(m.sender_id)}</div>}
                    {m.body && <div className="whitespace-pre-wrap break-words">{m.body}</div>}
                    {m.attachment && <div className="mt-1 text-xs text-muted">📎 {m.attachment.names.join(", ")} {mine ? "(offered — see File Transfer)" : "(accept it in File Transfer)"}</div>}
                    {mine && m.deliveries && (
                      <div className="mt-1 flex flex-wrap gap-1 text-[10px]">
                        {m.deliveries.map((d) => (
                          <span key={d.peer_id} className={cx("rounded px-1", d.status === "delivered" ? "bg-secondary/20 text-secondary" : d.status === "failed" ? "bg-danger/20 text-danger" : "bg-elevated text-muted")}>
                            {name(d.peer_id)}: {d.status}
                          </span>
                        ))}
                        {m.deliveries.some((d) => d.status !== "delivered") && <button className="underline" onClick={() => void lbApi.retry(m.id).then(loadMsgs)}>retry</button>}
                      </div>
                    )}
                  </div>
                );
              })}
              <div ref={endRef} />
            </div>
            <form className="flex gap-2 border-t border-line p-2" onSubmit={(e) => (e.preventDefault(), void send())}>
              <input ref={fileRef} type="file" multiple hidden onChange={(e) => void send(e.target.files)} />
              <Button type="button" size="icon" variant="ghost" aria-label="Attach files" onClick={() => fileRef.current?.click()}><Paperclip className="h-4 w-4" /></Button>
              <input aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} placeholder="Message" className="h-11 min-w-0 flex-1 rounded-xl border border-line bg-elevated px-3 text-sm" />
              <Button type="submit" size="icon" aria-label="Send" loading={busy}><Send className="h-4 w-4" /></Button>
            </form>
          </>
        )}
      </section>
    </div>
  );
}
