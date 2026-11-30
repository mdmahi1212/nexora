export const APP_NAME = import.meta.env.VITE_APP_NAME || "Nexora";

/** Cloud Worker base URL (Cloudflare). Empty → cloud mode unavailable in this build. */
export const CLOUD_API = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/$/, "");
export const CLOUD_WS = CLOUD_API.replace(/^http/, "ws");

/** Explicit gateway URL for dev (Vite on :5173). When the gateway serves the app, same origin is used. */
export const DEV_GATEWAY = (import.meta.env.VITE_GATEWAY_URL || "").replace(/\/$/, "") || "http://localhost:8765";
