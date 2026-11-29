/**
 * Notifications + permissions that work everywhere:
 * - Android app: window.NexoraAndroid (Java bridge) → real system notifications, call screen when locked;
 * - Windows app / browser: the web Notification API.
 */
declare global {
  interface Window {
    NexoraAndroid?: { notify(kind: string, title: string, body: string, tag: string): void; cancel(tag: string): void; isForeground(): boolean; requestAll(): void };
  }
}

export const isAndroidApp = () => !!window.NexoraAndroid;
export const appInBackground = () => (window.NexoraAndroid ? !window.NexoraAndroid.isForeground() : document.visibilityState !== "visible");

export function notifyUser(kind: "message" | "call" | "other", title: string, body: string, tag: string) {
  try {
    if (window.NexoraAndroid) return window.NexoraAndroid.notify(kind, title, body, tag);
    if (kind !== "call" && !appInBackground()) return;
    if ("Notification" in window && Notification.permission === "granted") new Notification(title, { body, tag, icon: "/brand/icon-192.png", requireInteraction: kind === "call" });
  } catch {
    /* notifications are best effort */
  }
}

export function cancelNotice(tag: string) {
  try {
    window.NexoraAndroid?.cancel(tag);
  } catch {
    /* ignore */
  }
}

export type PermName = "microphone" | "camera" | "geolocation" | "notifications";
export async function permissionState(p: PermName): Promise<"granted" | "denied" | "prompt" | "unsupported"> {
  if (p === "notifications") {
    if (window.NexoraAndroid) return "granted"; // the Android app asks for it natively at start
    return "Notification" in window ? (Notification.permission === "default" ? "prompt" : Notification.permission) : "unsupported";
  }
  try {
    const r = await navigator.permissions.query({ name: p as PermissionName });
    return r.state;
  } catch {
    return "prompt";
  }
}

export async function requestPermission(p: PermName): Promise<boolean> {
  try {
    if (p === "notifications") {
      if (window.NexoraAndroid) return (window.NexoraAndroid.requestAll(), true);
      return (await Notification.requestPermission()) === "granted";
    }
    if (p === "geolocation")
      return await new Promise((res) => navigator.geolocation.getCurrentPosition(() => res(true), () => res(false), { timeout: 15000 }));
    const s = await navigator.mediaDevices.getUserMedia(p === "microphone" ? { audio: true } : { video: true });
    s.getTracks().forEach((t) => t.stop());
    return true;
  } catch {
    return false;
  }
}
