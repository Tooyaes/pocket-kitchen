// Pocket Kitchen Service Worker (v1.3.0)
// Safe & lightweight design:
// - Never intercepts or caches non-GET requests, cross-origin requests, /api/*, WebSocket upgrades, or /sw.js
// - Uses Network-First for HTML navigations so Cloudflare updates always apply immediately
// - Uses skipWaiting + clients.claim + old cache cleanup on activate

const CACHE_NAME = 'pocket-kitchen-v1.3.0';
const APP_SHELL_URLS = [
  '/',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/apple-touch-icon.png',
];

function shouldBypassCache(request, selfOrigin) {
  if (!request || request.method !== 'GET') {
    return true;
  }

  const upgradeHeader =
    request.headers && typeof request.headers.get === 'function'
      ? request.headers.get('upgrade')
      : null;
  if (upgradeHeader && upgradeHeader.toLowerCase() === 'websocket') {
    return true;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return true;
  }

  if (url.origin !== selfOrigin) {
    return true;
  }

  if (url.pathname.startsWith('/api/')) {
    return true;
  }

  if (url.pathname === '/sw.js') {
    return true;
  }

  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_URLS))
      .catch(() => {
        // Keep SW installation resilient even if offline or an optional asset fails
      })
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (shouldBypassCache(request, self.location.origin)) {
    return;
  }

  const isNavigation =
    request.mode === 'navigate' || request.destination === 'document';

  if (isNavigation) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            void caches.open(CACHE_NAME).then((cache) => cache.put('/', copy));
          }
          return response;
        })
        .catch(async () => {
          const cached = (await caches.match(request)) || (await caches.match('/'));
          if (cached) return cached;
          return new Response('オフラインです。通信環境を確認してください。', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }),
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const copy = response.clone();
          void caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        return new Response('Offline', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }),
  );
});
