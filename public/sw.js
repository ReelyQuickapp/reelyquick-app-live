/* ReelyQuick service worker: app-shell cache + offline page.
   - Bump CACHE_VERSION whenever shell files change in a way that must evict old copies.
   - Pages (index.html, navigations) are network-first, so updates show up right away.
   - Static assets are stale-while-revalidate.
   - Netlify Functions, cross-origin requests (Stripe, fal.ai, Formspree) and non-GET
     requests are never cached or intercepted. */
const CACHE_VERSION = "rq-shell-v4";
const OFFLINE_URL = "/offline.html";
const SHELL = [
  "/",
  "/index.html",
  OFFLINE_URL,
  "/privacy",
  "/delete-data",
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon-180.png",
  "/sounds/bass.mp3",
  "/sounds/boom.mp3",
  "/sounds/glitch.mp3",
  "/sounds/luxury.mp3",
  "/sounds/nailtaps.mp3",
  "/sounds/riser.mp3",
  "/sounds/snap.mp3",
  "/sounds/squeak.mp3",
  "/sounds/swoosh.mp3",
  "/sounds/whoosh.mp3",
  "/sounds/zap.mp3"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) =>
      Promise.all(SHELL.map((url) => cache.add(new Request(url, { cache: "reload" })).catch(() => {})))
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("rq-shell-") && k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isPage(request, url) {
  if (request.mode === "navigate") return true;
  return url.pathname === "/" || url.pathname === "/index.html";
}

async function networkFirstPage(request, url) {
  const cache = await caches.open(CACHE_VERSION);
  try {
    const response = await fetch(request);
    if (response && response.ok && response.type === "basic") {
      const key = request.mode === "navigate" ? url.pathname : request;
      cache.put(key === "/" ? "/" : key, response.clone()).catch(() => {});
      if (url.pathname === "/" || url.pathname === "/index.html") {
        cache.put("/", response.clone()).catch(() => {});
        cache.put("/index.html", response.clone()).catch(() => {});
      }
    }
    return response;
  } catch (err) {
    const cached = (await cache.match(request, { ignoreSearch: true })) ||
      (await cache.match(url.pathname)) ||
      ((url.pathname === "/" || url.pathname === "/index.html") ? await cache.match("/") : null);
    if (cached) return cached;
    const offline = await cache.match(OFFLINE_URL);
    if (offline) return offline;
    return new Response("You're offline.", { status: 503, headers: { "Content-Type": "text/plain" } });
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_VERSION);
  const cached = await cache.match(request);
  const network = fetch(request).then((response) => {
    if (response && response.ok && response.type === "basic") cache.put(request, response.clone()).catch(() => {});
    return response;
  }).catch(() => null);
  if (cached) {
    network.catch(() => {});
    return cached;
  }
  const response = await network;
  return response || new Response("", { status: 504 });
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  let url;
  try { url = new URL(request.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/.netlify/")) return;
  if (url.pathname.startsWith("/.well-known/")) return;
  if (url.pathname === "/google99dde99961c4ed3e.html") return;
  if (request.headers.has("range")) return;

  if (isPage(request, url)) {
    event.respondWith(networkFirstPage(request, url));
    return;
  }
  event.respondWith(staleWhileRevalidate(request));
});
