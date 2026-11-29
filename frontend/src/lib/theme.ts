import { create } from "zustand";

/**
 * Light / dark / system theme. The choice is kept per device (localStorage); index.html applies it before the first
 * paint so there's no flash. Dark mode uses the Nexora brand palette (deep navy, violet → magenta, cyan glow).
 */
export type ThemePref = "light" | "dark" | "system";
const KEY = "nexora.theme";
const mq = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function read(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" || v === "system" ? v : "system";
  } catch {
    return "system";
  }
}

const resolve = (p: ThemePref): "light" | "dark" => (p === "system" ? (mq?.matches ? "dark" : "light") : p);

function apply(p: ThemePref) {
  const t = resolve(p);
  const root = document.documentElement;
  root.classList.toggle("dark", t === "dark");
  root.dataset.theme = t;
  root.style.colorScheme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t === "dark" ? "#07061a" : "#f6eadb");
}

export const useTheme = create<{ pref: ThemePref; resolved: "light" | "dark"; set: (p: ThemePref) => void; toggle: () => void }>((set, get) => ({
  pref: read(),
  resolved: resolve(read()),
  set: (p) => {
    try {
      localStorage.setItem(KEY, p);
    } catch {
      /* private mode: still switches for this visit */
    }
    apply(p);
    set({ pref: p, resolved: resolve(p) });
  },
  toggle: () => get().set(get().resolved === "dark" ? "light" : "dark"),
}));

export function installTheme() {
  apply(useTheme.getState().pref);
  mq?.addEventListener("change", () => {
    const { pref } = useTheme.getState();
    if (pref === "system") {
      apply(pref);
      useTheme.setState({ resolved: resolve(pref) });
    }
  });
}
