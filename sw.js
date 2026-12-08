/* ALIQUOT service worker: cache-first, same-origin only, versioned. */
const VERSION = 'aliquot-web-1.10.0';
const ASSETS = ['./', 'index.html', 'styles.css', 'core.js', 'lab.js', 'app.js', 'manifest.webmanifest', 'bibliography.json',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png',
  'fonts/Bitter-var.woff', 'fonts/FiraSans-Regular.woff', 'fonts/FiraSans-SemiBold.woff'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Only a page navigation may fall back to the app shell. A missing script, style or data file must fail as
  // itself: answering it with index.html would hand HTML to the JavaScript or CSS parser.
  const page = e.request.mode === 'navigate';
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => (page ? caches.match('index.html') : Response.error()))));
});
