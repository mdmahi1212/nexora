import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import "./styles.css";
import { installMotion } from "./lib/motion";
import { installTheme } from "./lib/theme";

installTheme();
installMotion();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Service workers only run in secure contexts (HTTPS or localhost). On plain-HTTP LAN origins
// (http://192.168.x.x:8765) the browser refuses them, so the app simply runs without offline shell.
if ("serviceWorker" in navigator && window.isSecureContext && import.meta.env.PROD) {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => {}));
}
