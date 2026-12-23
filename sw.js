/* page: network-first (updates show up at once; cached copy when offline).
   other shell files: cache-first; bump CACHE when they change. */
const CACHE = "roundstep-v2";
const SHELL = ["./", "index.html", "manifest.json", "apple-touch-icon.png"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(SHELL.map(url => new Request(url, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith("roundstep-") && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function page(req) {
  const url = new URL(req.url);
  const key = url.origin + url.pathname;
  const cache = await caches.open(CACHE);
  const cached = async () => (await cache.match(key)) || cache.match("index.html");
  try {
    const res = await fetch(req, { cache: "no-cache" });
    if (res.ok) await cache.put(key, res.clone()).catch(() => {});
    else if (res.status >= 500) return (await cached()) || res;
    return res;
  } catch (e) {
    const hit = await cached();
    if (hit) return hit;
    throw e;
  }
}

self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  const path = new URL(req.url).pathname;
  if (req.mode === "navigate" || path.endsWith("/index.html")) event.respondWith(page(req));
  else event.respondWith(caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req)));
});
