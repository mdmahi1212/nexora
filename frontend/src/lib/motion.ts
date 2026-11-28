/**
 * App-wide 3D tilt + pointer light for cards, without touching every component:
 * any rounded card with a border (Tailwind `rounded-2xl|3xl border`, or `.tilt-3d` / `[data-tilt]`) gets a subtle
 * perspective tilt and a highlight that follows the pointer. Off for touch / reduced-motion users.
 */
const SELECTOR = "[data-tilt], .tilt-3d, .rounded-2xl.border, .rounded-3xl.border";
const MAX_DEG = 4;

export function installMotion(): void {
  if (typeof window === "undefined") return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const finePointer = window.matchMedia("(pointer: fine)");
  let active: HTMLElement | null = null;
  let frame = 0;

  const reset = (el: HTMLElement) => {
    el.classList.remove("is-tilting");
    el.style.setProperty("--rx", "0deg");
    el.style.setProperty("--ry", "0deg");
    el.style.setProperty("--lift", "0px");
  };

  window.addEventListener(
    "pointermove",
    (e) => {
      if (reduced.matches || !finePointer.matches) return;
      const target = (e.target as Element | null)?.closest?.(SELECTOR) as HTMLElement | null;
      // big containers (chat panes, layouts) shouldn't tilt — only card-sized things
      // never tilt a card that hosts an open overlay/dialog: a transform would trap the position:fixed overlay inside the card
      const hostsOverlay = !!target?.querySelector(".fixed, [role=dialog]");
      const el = target && !hostsOverlay && target.offsetWidth * target.offsetHeight < 700 * 520 && !target.closest("[data-no-tilt]") ? target : null;
      if (active && active !== el) reset(active);
      active = el;
      if (!el) return;
      if (!el.classList.contains("tilt-3d")) {
        el.classList.add("tilt-3d");
        if (getComputedStyle(el).position === "static") el.style.position = "relative";
      }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        const px = (e.clientX - r.left) / r.width;
        const py = (e.clientY - r.top) / r.height;
        el.classList.add("is-tilting");
        el.style.setProperty("--ry", `${((px - 0.5) * 2 * MAX_DEG).toFixed(2)}deg`);
        el.style.setProperty("--rx", `${((0.5 - py) * 2 * MAX_DEG).toFixed(2)}deg`);
        el.style.setProperty("--lift", "-2px");
        el.style.setProperty("--mx", `${(px * 100).toFixed(1)}%`);
        el.style.setProperty("--my", `${(py * 100).toFixed(1)}%`);
      });
    },
    { passive: true },
  );
  document.addEventListener("pointerleave", () => active && reset(active));
  // a click may open a dialog inside the tilted card: flatten it immediately
  document.addEventListener("click", () => active && (reset(active), (active = null)), true);
  window.addEventListener("blur", () => active && reset(active));
}
