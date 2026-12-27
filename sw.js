const CACHE = 'ofp-v6.76-shell';
const SHELL = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './apple-touch-icon.png',
  './favicon-32.png'
];
self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL).catch(() => {})));
});
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.location.origin)) return;
  const isDoc = req.mode === 'navigate' || /\/(index\.html)?(\?.*)?$/.test(new URL(req.url).pathname);
  if (!isDoc) {
    // Stale-while-revalidate for icons, manifest, and static assets
    e.respondWith(
      caches.open(CACHE).then(c => c.match(req).then(cached => {
        const net = fetch(req).then(res => {
          if (res && res.ok) c.put(req, res.clone()).catch(() => {});
          return res;
        }).catch(() => cached);
        return cached || net;
      }))
    );
    return;
  }
  // Network-first with 2.5s timeout fallback to cache for instant load on slow mobile networks
  e.respondWith(new Promise(resolve => {
    let settled = false;
    const tmr = setTimeout(() => {
      caches.match(req).then(hit => { if (!settled && hit) { settled = true; resolve(hit); } });
    }, 2500);
    fetch(req).then(res => {
      clearTimeout(tmr);
      if (res && res.ok) {
        const cp = res.clone();
        caches.open(CACHE).then(c => c.put(req, cp)).catch(() => {});
      }
      if (!settled) { settled = true; resolve(res); }
    }).catch(() => {
      clearTimeout(tmr);
      caches.match(req).then(hit => { if (!settled) { settled = true; resolve(hit || Response.error()); } });
    });
  }));
});
