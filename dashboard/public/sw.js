// Static-only service worker: caches the app shell and hashed assets, never
// API responses.
//
// Cache name v2: the previous version (propertyAI-cache-v1) used a
// cache-first strategy for EVERY GET, including authenticated /api/*
// calls. That served stale JSON forever after the first load, which is
// how an uploaded document could exist in the backend while the
// dashboard kept showing an empty table.
const CACHE_NAME = 'propertyai-static-v2';
const PRECACHE_URLS = ['/', '/manifest.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .catch(() => undefined)
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => name !== CACHE_NAME)
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

const isCacheableAsset = (request, url) =>
  url.origin === self.location.origin &&
  request.method === 'GET' &&
  !url.pathname.startsWith('/api/') &&
  !url.pathname.startsWith('/uploads/') &&
  !url.pathname.startsWith('/socket.io/') &&
  (url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/static/') ||
    ['script', 'style', 'font', 'image'].includes(request.destination));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Never intercept API or upload traffic: authenticated responses must not
  // be cached, and browser default handling is correct for them.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/')) {
    return;
  }

  if (request.mode === 'navigate') {
    // Network-first for documents so a redeploy is picked up immediately,
    // with the precached shell as the offline fallback.
    event.respondWith(
      fetch(request).catch(async () => (await caches.match('/')) || Response.error())
    );
    return;
  }

  if (!isCacheableAsset(request, url)) {
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) {
        return cached;
      }
      return fetch(request).then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => undefined);
        }
        return response;
      });
    })
  );
});
