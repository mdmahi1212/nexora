import { useState } from "react";
import { cx } from "./ui";

const CATS: Record<string, string> = {
  "😀": "😀😃😄😁😆😅🤣😂🙂🙃😉😊😇🥰😍🤩😘😗😚😋😛😜🤪😝🤑🤗🤭🤫🤔🤐🤨😐😑😶😏😒🙄😬😮‍💨🤥😌😔😪🤤😴😷🤒🤕🤢🤮🥵🥶🥴😵🤯🤠🥳🥸😎🤓🧐😕😟🙁😮😯😲😳🥺😦😧😨😰😥😢😭😱😖😣😞😓😩😫🥱😤😡😠🤬😈👿💀💩🤡👻👽🤖",
  "👍": "👋🤚🖐️✋🖖👌🤌🤏✌️🤞🤟🤘🤙👈👉👆👇☝️👍👎✊👊🤛🤜👏🙌👐🤲🤝🙏💪🦾👀🧠🫶",
  "❤️": "❤️🧡💛💚💙💜🤎🖤🤍💔❣️💕💞💓💗💖💘💝💯💢💥💫💦💨🔥✨⭐🌟🎉🎊",
  "🐶": "🐶🐱🐭🐹🐰🦊🐻🐼🐨🐯🦁🐮🐷🐸🐵🐔🐧🐦🦄🐝🦋🐢🐍🐙🐬🐳🌸🌻🌹🌈☀️🌙⛄",
  "🍕": "🍎🍉🍓🍒🍑🥭🍍🥥🥑🍔🍟🍕🌭🥪🌮🍜🍣🍩🍪🎂🍰🍫🍿☕🍵🧋🥤🍺",
  "⚽": "⚽🏀🏈⚾🎾🏐🏓🏸🥊🎮🕹️🎲♟️🎯🎳🎸🎧🎤🎬🏆🥇🚗✈️🚀🏖️🏕️🎡📱💻📷💡📚✏️📌🔒🎁",
};
/** Big "stickers": sent as STICKER messages and shown large with a bounce. */
export const STICKER_PACK = ["🥳", "😂", "😍", "🔥", "👍", "🙏", "💯", "🎉", "😭", "😎", "🤯", "🥺", "❤️", "👋", "🤝", "🚀", "🍕", "☕", "🐶", "🌈"];

export function EmojiPicker({ onEmoji, onSticker, className }: { onEmoji: (e: string) => void; onSticker?: (s: string) => void; className?: string }) {
  const [tab, setTab] = useState(Object.keys(CATS)[0]);
  const showStickers = tab === "stickers";
  return (
    <div className={cx("w-72 rounded-2xl border border-line bg-[#fff8ef] p-2 shadow-2xl", className)} role="dialog" aria-label="Emoji and stickers">
      <div className="mb-1 flex gap-0.5 overflow-x-auto">
        {Object.keys(CATS).map((k) => (
          <button key={k} onClick={() => setTab(k)} className={cx("h-8 w-8 shrink-0 rounded-lg text-lg", tab === k && "bg-elevated")}>{k}</button>
        ))}
        {onSticker && <button onClick={() => setTab("stickers")} className={cx("h-8 shrink-0 rounded-lg px-2 text-xs font-semibold", showStickers && "bg-elevated")}>Stickers</button>}
      </div>
      <div className="grid max-h-52 grid-cols-8 gap-0.5 overflow-y-auto">
        {showStickers
          ? STICKER_PACK.map((s) => <button key={s} aria-label={`Send sticker ${s}`} onClick={() => onSticker?.(s)} className="col-span-2 flex h-14 items-center justify-center rounded-xl text-4xl hover:scale-110 hover:bg-elevated">{s}</button>)
          : Array.from(CATS[tab]).filter((c) => c.trim() && c !== "‍" && c !== "️").map((e, i) => (
              <button key={e + i} onClick={() => onEmoji(e)} className="flex h-8 w-8 items-center justify-center rounded-lg text-xl hover:bg-elevated">{e}</button>
            ))}
      </div>
    </div>
  );
}
