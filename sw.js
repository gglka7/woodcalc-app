const CACHE_NAME = "woodcalc-app-v1.0.0-beta.1";
const ASSETS = [
  "./",
  "./index.html",
  "./app.css",
  "./app.js",
  "./db.js",
  "./icon.svg",
  "./manifest.webmanifest",
  "./core/index.js",
  "./core/psychrometrics.js",
  "./core/emc.js",
  "./core/economics.js",
  "./core/shrinkage.js",
  "./core/scheduler.js",
  "./core/kiln_balance.js",
  "./core/pilot.js",
  "./packs/woodcalc_usda_base_v1.json",
  "./packs/woodcalc_usda_base_v1.sig.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return fetch(event.request).then((resp) => {
        if (resp && resp.status === 200 && resp.type === "basic") {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((c) => c.put(event.request, clone));
        }
        return resp;
      });
    })
  );
});
