// NEXORA app-shell service worker. Caches only the static shell; API, WebSocket,
// diagnostics and file downloads always go to the network (never served stale).
const CACHE = "nexora-shell-v2"; // bump on redesigns: old cached shell files are deleted on activate
const SHELL = ["/", "/index.html", "/manifest.webmanifest", "/icon.svg"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  if (/^\/(api|ws|diagnostics|pair)\b/.test(url.pathname)) return;
  if (url.pathname.startsWith("/assets/")) {
    // hashed, immutable build assets: cache-first
    e.respondWith(
      caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })),
    );
    return;
  }
  if (e.request.mode === "navigate") {
    // network-first so new deploys show up; fall back to the cached shell when offline
    e.respondWith(fetch(e.request).catch(() => caches.match("/index.html")));
  }
});
