// FarmNotes Service Worker — Network-First with Offline Cache Fallback
const CACHE_NAME = 'farmnotes-cache-v2.14.48';
const STATIC_ASSETS = [
  './',
  './index.html',
  'css/reset.css?v=2.14.48',
  'css/theme.css?v=2.14.48',
  'css/library.css?v=2.14.48',
  'css/editor.css?v=2.14.48',
  'css/calendar.css?v=2.14.48',
  'js/tools.js?v=2.14.48',
  'js/storage.js?v=2.14.48',
  'js/canvas.js?v=2.14.48',
  'js/pdf.js?v=2.14.48',
  'js/classroom.js?v=2.14.48',
  'js/calendar.js?v=2.14.48',
  'js/library.js?v=2.14.48',
  'js/editor.js?v=2.14.48',
  'js/app.js?v=2.14.48',
  'icon-192.png',
  'icon-512.png',
  'manifest.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn('Some assets could not be precached:', err);
      });
    })
  );
  self.skipWaiting();
});

const SHARE_CACHE = 'farmnotes-share-cache';

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME && key !== SHARE_CACHE) {
            return caches.delete(key);
          }
        })
      );
    })
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const reqUrl = new URL(event.request.url);
  if (event.request.method === 'POST' && reqUrl.pathname.endsWith('/share-target')) {
    event.respondWith((async () => {
      try {
        const formData = await event.request.formData();
        const files = formData.getAll('file').filter(f => f && typeof f.arrayBuffer === 'function');
        const cache = await caches.open(SHARE_CACHE);
        let idx = 0;
        for (const f of files) {
          const key = new Request(`${reqUrl.origin}${reqUrl.pathname}/item-${Date.now()}-${idx++}`);
          await cache.put(key, new Response(f, {
            headers: {
              'Content-Type': f.type || 'application/octet-stream',
              'X-File-Name': encodeURIComponent(f.name || `shared-${Date.now()}`)
            }
          }));
        }
      } catch (err) {
        console.warn('Share target handling error:', err);
      }
      return Response.redirect('./index.html?shared=1', 303);
    })());
    return;
  }

  // Only intercept GET requests on http/https
  if (event.request.method !== 'GET' || !event.request.url.startsWith('http')) {
    return;
  }

  // Network-first for application files so updates reflect immediately
  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200) {
          const resClone = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => {
            cache.put(event.request, resClone);
          });
        }
        return networkResponse;
      })
      .catch(() => {
        // Fallback to cache when offline
        return caches.match(event.request).then((cachedResponse) => {
          if (cachedResponse) {
            return cachedResponse;
          }
          if (event.request.mode === 'navigate') {
            return caches.match('./index.html');
          }
        });
      })
  );
});
