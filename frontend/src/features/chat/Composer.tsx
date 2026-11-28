import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Mic, Paperclip, SendHorizontal, X, Smile } from "lucide-react";
import { cancelTransfer, sendFile, useTransfers } from "@/network/fileTransfer";
import { formatSize } from "./FileAttachment";
import { Button } from "@/components/ui";
import { notifyTyping, sendText } from "@/network/chatService";

import { EmojiPicker } from "@/components/EmojiPicker";

export function Composer({ conversationId, disabled }: { conversationId: string; disabled?: boolean }) {
  // Never disabled for connectivity: with no route the message goes to the outbox.
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setText("");
    ref.current?.focus();
  }, [conversationId]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 160) + "px";
  }, [text]);

  const [picker, setPicker] = useState(false);
  const [rec, setRec] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  async function startRec() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      const parts: Blob[] = [];
      const t0 = Date.now();
      mr.ondataavailable = (e) => e.data.size && parts.push(e.data);
      mr.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        if (Date.now() - t0 < 600) return; // accidental tap
        const type = mr.mimeType || "audio/webm";
        void sendFile(conversationId, new File(parts, `voice-note-${new Date().toISOString().slice(11, 19).replace(/:/g, "")}.${type.includes("mp4") ? "m4a" : "webm"}`, { type }));
      };
      mr.start();
      recorder.current = mr;
      setRec(true);
    } catch {
      alert("Microphone permission is needed for voice notes");
    }
  }
  function stopRec() {
    recorder.current?.stop();
    recorder.current = null;
    setRec(false);
  }
  function submit() {
    const t = text.trim();
    if (!t || disabled) return;
    setText("");
    notifyTyping(conversationId, false);
    void sendText(conversationId, t);
    ref.current?.focus();
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  return (
    <div className="border-t border-line bg-surface">
    <Transfers conversationId={conversationId} />
    <div className="safe-bottom flex items-end gap-2 px-3 pt-3">
      <input
        ref={fileRef}
        type="file"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void sendFile(conversationId, f);
          e.target.value = "";
        }}
      />
      <div className="relative">
        <Button size="icon" variant="ghost" aria-label="Emoji and stickers" onClick={() => setPicker((p) => !p)} className="rounded-full">
          <Smile className="h-5 w-5" />
        </Button>
        {picker && (
          <EmojiPicker
            className="absolute bottom-12 left-0 z-30"
            onEmoji={(e) => setText((t) => t + e)}
            onSticker={(s) => (setPicker(false), void sendText(conversationId, s, { content_type: "STICKER" }))}
          />
        )}
      </div>
      <button
        aria-label={rec ? "Recording… release to send" : "Hold to record a voice note"}
        onPointerDown={() => void startRec()}
        onPointerUp={stopRec}
        onPointerLeave={() => rec && stopRec()}
        className={"flex h-11 w-11 shrink-0 items-center justify-center rounded-full " + (rec ? "animate-pulse bg-danger text-white" : "text-muted hover:bg-elevated")}
      >
        <Mic className="h-5 w-5" />
      </button>
      <Button size="icon" variant="ghost" aria-label="Attach file" onClick={() => fileRef.current?.click()} className="rounded-full">
        <Paperclip className="h-5 w-5" />
      </Button>
      <textarea
        ref={ref}
        rows={1}
        value={text}
        disabled={disabled}
        onChange={(e) => {
          setText(e.target.value);
          notifyTyping(conversationId, e.target.value.length > 0);
        }}
        onKeyDown={onKey}
        placeholder={disabled ? "Not connected" : "Message"}
        aria-label="Message"
        maxLength={10_000}
        className="min-h-11 flex-1 resize-none rounded-2xl bg-bg px-4 py-3 text-[15px] leading-5 outline-none placeholder:text-muted/60 focus:ring-1 focus:ring-primary disabled:opacity-50"
      />
      <Button size="icon" aria-label="Send" onClick={submit} disabled={!text.trim() || disabled} className="rounded-full">
        <SendHorizontal className="h-5 w-5" />
      </Button>
    </div>
    </div>
  );
}

function Transfers({ conversationId }: { conversationId: string }) {
  const all = useTransfers((s) => s.items); // select the stable object; filtering in the selector would loop
  const items = Object.values(all).filter((t) => t.conversation_id === conversationId);
  if (!items.length) return null;
  return (
    <div className="space-y-1.5 px-3 pt-3">
      {items.map((t) => {
        const pct = t.phase === "hashing" ? (t.done / Math.max(1, t.total)) * 100 : (t.done / Math.max(1, t.total)) * 100;
        return (
          <div key={t.key} className="rounded-xl bg-bg px-3 py-2 text-xs" data-testid="transfer">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-medium">{t.name}</span>
              <span className="text-muted">{formatSize(t.size)}</span>
              <span className={t.phase === "error" ? "text-danger" : t.phase === "done" ? "text-secondary" : "text-muted"}>
                {t.phase === "hashing" && "hashing SHA-256…"}
                {t.phase === "sending" && `${t.route === "LOCAL" ? "TCP" : "cloud"} ${Math.round(pct)}%${t.resumedFrom ? ` (resumed at chunk ${t.resumedFrom})` : ""}`}
                {t.phase === "verifying" && "verifying SHA-256…"}
                {t.phase === "done" && "sent ✓ SHA-256 verified"}
                {t.phase === "waiting" && "paused — reconnecting"}
                {t.phase === "cancelled" && "cancelled"}
                {t.phase === "error" && "failed"}
              </span>
              {!["done", "cancelled", "error"].includes(t.phase) && (
                <button aria-label="Cancel transfer" onClick={() => cancelTransfer(t.key)} className="flex h-6 w-6 items-center justify-center rounded-full hover:bg-elevated">
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {["hashing", "sending", "verifying", "waiting"].includes(t.phase) && (
              <div className="mt-1.5 h-1 overflow-hidden rounded bg-elevated">
                <div className={t.phase === "hashing" ? "h-full bg-muted" : "h-full bg-secondary"} style={{ width: `${pct}%` }} />
              </div>
            )}
            {t.error && <div className="mt-1 text-danger">{t.error}</div>}
          </div>
        );
      })}
    </div>
  );
}
