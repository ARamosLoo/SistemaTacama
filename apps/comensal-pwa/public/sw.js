// Primero la red; si no hay, la última copia de la aplicación. Nunca guarda respuestas de la API (datos de salud).
const CACHE = 'tacama-app-v1';
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io')) return;
  e.respondWith(
    fetch(e.request)
      .then((r) => {
        if (r.ok) { const copia = r.clone(); void caches.open(CACHE).then((c) => c.put(e.request, copia)); }
        return r;
      })
      .catch(async () => (await caches.match(e.request)) ?? (e.request.mode === 'navigate' ? await caches.match('/', { ignoreSearch: true }) : undefined) ?? Response.error()),
  );
});
