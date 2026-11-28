import { useEffect } from "react";
import { onLive, startLive } from "@/lib/live";
import { toast } from "@/features/social/common/toast";
import { CallOverlay, installCallHandlers } from "./calls";
import { GameOverlay, installGameHandlers } from "./games";
import { installWalkieReceiver } from "./walkie";
import { DirectFilesPanel, installDirectFileHandlers } from "./directFiles";
import { initE2E } from "@/lib/e2e";

/** Mounted once in the app shell: live channel + incoming calls, games, waves, walkie-talkie audio. */
export function LiveCenter() {
  useEffect(() => {
    startLive();
    void initE2E().catch(() => undefined);
    const offs = [
      installCallHandlers(),
      installGameHandlers(),
      installWalkieReceiver(),
      installDirectFileHandlers(),
      onLive((ev) => {
        if (ev.kind === "wave") toast(`👋 ${ev.from.display_name} waved at you${ev.via === "lan" ? " (nearby)" : ""}`);
      }),
    ];
    return () => offs.forEach((f) => f());
  }, []);
  return (
    <>
      <CallOverlay />
      <GameOverlay />
      <DirectFilesPanel />
    </>
  );
}
