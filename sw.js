// Macht die App installierbar und offline nutzbar. Netz zuerst, Cache als Reserve.
const CACHE = 'pulsedeck-1';
const FILES = ['./', 'styles.css', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  ...['app', 'engine', 'library', 'sampler', 'midi', 'spotify', 'actions', 'ui', 'analysis', 'analysis-worker', 'deck-processor'].map((f) => `js/${f}.js`)];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Fremde Adressen (Spotify) und Anmelde-Rücksprünge nie zwischenspeichern
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok && !url.search) {
        const copy = res.clone();
        e.waitUntil(caches.open(CACHE).then((c) => c.put(e.request, copy)));
      }
      return res;
    }).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || Response.error()),
  );
});
