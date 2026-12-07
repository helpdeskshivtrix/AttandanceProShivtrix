/* Attandance Pro service worker (v10.2)
 *  - app shell (HTML/JS/CSS/manifest): network-first with a 3.5 s timeout, cache fallback -> fast + always fresh
 *  - vendor library, icons: cache-first (they never change between releases)
 *  - Google Apps Script API and any cross-origin request: never touched, never cached
 *  - only known app files are cached, so the cache can never grow without limit
 */
const VERSION = "attandance-pro-v11-cf";
const SHELL = [
  "./", "./index.html", "./client.html", "./admin.html", "./superadmin.html",
  "./styles.css", "./config.js", "./sync-manager.js", "./client.js", "./qr-engine.js", "./admin.js", "./superadmin.js",
  "./manifest.json", "./webrtc-chat.js"
];
const STATIC = ["./vendor/html5-qrcode.min.js", "./icons/logo-64.png", "./icons/icon-192.png", "./icons/icon-512.png"];
const KNOWN = new Set([...SHELL, ...STATIC].map((p) => new URL(p, self.location).pathname));

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    // add() one by one: a single missing file must not abort the whole install (addAll is all-or-nothing)
    await Promise.all([...SHELL, ...STATIC].map((u) => cache.add(new Request(u, { cache: "reload" })).catch(() => {})));
  })());
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", (e) => { if (e.data === "SKIP_WAITING") self.skipWaiting(); });

function networkFirst(req, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const fallback = async () => {
      const hit = await caches.match(req, { ignoreSearch: true });
      return hit || null;
    };
    const timer = setTimeout(async () => {
      const hit = await fallback();
      if (hit && !settled) { settled = true; resolve(hit); }
    }, timeoutMs);
    fetch(req).then(async (res) => {
      clearTimeout(timer);
      if (res && res.ok && KNOWN.has(new URL(req.url).pathname)) {
        const copy = res.clone();
        caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
      }
      if (!settled) { settled = true; resolve(res); }
    }).catch(async () => {
      clearTimeout(timer);
      const hit = await fallback();
      if (!settled) { settled = true; resolve(hit || new Response("Offline", { status: 503, statusText: "Offline" })); }
    });
  });
}

async function cacheFirst(req) {
  const hit = await caches.match(req, { ignoreSearch: true });
  if (hit) return hit;
  const res = await fetch(req);
  if (res && res.ok && KNOWN.has(new URL(req.url).pathname)) {
    const copy = res.clone();
    caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
  }
  return res;
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;            // Apps Script API etc.: untouched
  if (req.headers.has("range")) return;                       // media/range requests: let the browser handle
  const path = url.pathname;
  if (/\/(vendor|icons)\//.test(path)) { e.respondWith(cacheFirst(req)); return; }
  if (req.mode === "navigate" || KNOWN.has(path)) { e.respondWith(networkFirst(req, 3500)); return; }
});
