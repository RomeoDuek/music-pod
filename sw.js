// Pod service worker: app shell offline + cached cover art.
const SHELL_CACHE = 'pod-shell-v7';
const IMG_CACHE = 'pod-img-v1';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];
const IMG_LIMIT = 4000;

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL_CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(k => k !== SHELL_CACHE && k !== IMG_CACHE).map(k => caches.delete(k))
  )).then(() => self.clients.claim()));
});

async function trimImages() {
  const c = await caches.open(IMG_CACHE);
  const keys = await c.keys();
  for (let i = 0; i < keys.length - IMG_LIMIT; i++) await c.delete(keys[i]);
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // App shell: serve from cache, refresh in the background.
  if (url.origin === location.origin) {
    e.respondWith(caches.open(SHELL_CACHE).then(async c => {
      const hit = await c.match(req, { ignoreSearch: true });
      const net = fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; }).catch(() => null);
      return hit || (await net) || c.match('index.html');
    }));
    return;
  }

  // Cover art: cache-first. Try a CORS fetch so the cached copy isn't an oversized opaque entry.
  if (req.destination === 'image' || /googleusercontent\.com|ytimg\.com|ggpht\.com/.test(url.hostname)) {
    e.respondWith((async () => {
      const c = await caches.open(IMG_CACHE);
      const hit = await c.match(req.url);
      if (hit) return hit;
      try {
        const r = await fetch(req.url, { mode: 'cors', credentials: 'omit' });
        if (r.ok) { c.put(req.url, r.clone()).then(() => Math.random() < 0.02 && trimImages()); }
        return r;
      } catch {
        try { return await fetch(req); } catch { return new Response('', { status: 504 }); }
      }
    })());
  }
  // Everything else (YouTube API) goes straight to the network.
});
