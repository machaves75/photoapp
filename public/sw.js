/* Service Worker — cacheia shell e assets estáticos */
const CACHE = 'photoapp-v3';
const PRECACHE = [
  '/',
  '/index.html',
  '/viewer.html',
  '/style.css',
  '/app.js',
  '/viewer.js',
  '/db.js',
  '/manifest.webmanifest',
  'https://cdn.jsdelivr.net/npm/sortablejs@1.15.2/Sortable.min.js',
];

self.addEventListener('install', (evt) => {
  evt.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (evt) => {
  evt.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (evt) => {
  const req = evt.request;
  if (req.method !== 'GET') return;

  // Não cacheia APIs
  if (req.url.includes('/api/')) return;

  // Network-first para navegação (HTML), cache-first para assets
  if (req.mode === 'navigate') {
    evt.respondWith(
      fetch(req).catch(() => caches.match('/index.html'))
    );
    return;
  }

  evt.respondWith(
    caches.match(req).then((cached) =>
      cached || fetch(req).then((res) => {
        // cacheia assets dinâmicos com sucesso
        if (res.ok && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE).then(c => c.put(req, clone));
        }
        return res;
      }).catch(() => cached)
    )
  );
});