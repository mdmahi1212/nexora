import { Globe2, Lock, Star, UserCheck, Users } from "lucide-react";
import { AUDIENCE_LABEL, type PostAudience } from "@/services/social/types";

const OPTIONS: { v: PostAudience; icon: typeof Globe2; hint: string }[] = [
  { v: "public", icon: Globe2, hint: "Anyone on Nexora" },
  { v: "followers", icon: UserCheck, hint: "People who follow you" },
  { v: "friends", icon: Users, hint: "Your friends" },
  { v: "close_friends", icon: Star, hint: "Your close-friends list" },
  { v: "only_me", icon: Lock, hint: "Only you" },
];

/** Native <select> — accessible on every device and keyboard. Custom lists arrive with Session D. */
export function AudienceSelector({ value, onChange, allowCustom = false }: { value: PostAudience; onChange: (a: PostAudience) => void; allowCustom?: boolean }) {
  const Icon = OPTIONS.find((o) => o.v === value)?.icon ?? Globe2;
  return (
    <label className="relative inline-flex h-9 items-center gap-1.5 rounded-full bg-elevated pl-3 pr-2 text-xs font-medium">
      <Icon className="h-3.5 w-3.5 text-secondary" />
      <span className="sr-only">Audience</span>
      <select value={value} onChange={(e) => onChange(e.target.value as PostAudience)} className="cursor-pointer appearance-none bg-transparent pr-1 outline-none" aria-label="Who can see this">
        {OPTIONS.filter((o) => allowCustom || o.v !== "custom").map((o) => (
          <option key={o.v} value={o.v} className="bg-surface">
            {AUDIENCE_LABEL[o.v]} — {o.hint}
          </option>
        ))}
      </select>
    </label>
  );
}
