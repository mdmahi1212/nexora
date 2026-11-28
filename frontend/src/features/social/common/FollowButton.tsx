import { useState } from "react";
import { cx } from "@/components/ui";
import { errorText } from "@/lib/http";
import { socialApi } from "@/services/social/api";
import { toast } from "./toast";

/** Optimistic follow with rollback + toast. */
export function FollowButton({ userId, initial = "none", small }: { userId: string; initial?: "none" | "active" | "pending"; small?: boolean }) {
  const [state, setState] = useState(initial);
  const on = state !== "none";
  return (
    <button
      onClick={async () => {
        const prev = state;
        setState(on ? "none" : "active");
        try {
          const r = await socialApi.follow(userId, !on);
          setState(on ? "none" : r.status === "pending" ? "pending" : "active");
        } catch (e) {
          setState(prev);
          toast(errorText(e), "error");
        }
      }}
      className={cx(
        "shrink-0 rounded-full font-semibold transition-colors",
        small ? "h-8 px-3 text-xs" : "h-11 px-4 text-sm",
        on ? "bg-elevated text-text hover:bg-elevated/70" : "bg-primary text-white hover:bg-primary/90",
      )}
    >
      {state === "active" ? "Following" : state === "pending" ? "Requested" : "Follow"}
    </button>
  );
}
