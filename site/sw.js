const CACHE_NAME = "attandance-pro-v10-1-myattendance";
const ASSETS = [
  "./", "./index.html", "./client.html", "./admin.html", "./superadmin.html",
  "./styles.css", "./config.js", "./client.js", "./qr-engine.js", "./admin.js", "./superadmin.js",
  "./manifest.json", "./webrtc-chat.js", "./vendor/html5-qrcode.min.js", "./icons/logo-64.png", "./icons/icon-192.png", "./icons/icon-512.png"
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE_NAME).then((c) => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))));
  self.clients.claim();
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  if (new URL(e.request.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      const c = res.clone();
      caches.open(CACHE_NAME).then((cache) => cache.put(e.request, c));
      return res;
    }).catch(() => caches.match(e.request))
  );
});
