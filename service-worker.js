const CACHE_NAME = 'personiomg-shell-v27';
const SHELL = new URL('./index.html', self.location.href).href;
const ASSETS = ['./index.html', './styles.css?v=27', './storage.js?v=27', './app.js?v=27', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png', './apple-touch-icon.png'].map((path) => new URL(path, self.location.href).href);

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((key) => key.startsWith('personiomg-shell-') && key !== CACHE_NAME).map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        return response;
      } catch {
        return await (await caches.open(CACHE_NAME)).match(SHELL) || Response.error();
      }
    })());
    return;
  }
  if (ASSETS.includes(url.href)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      return await cache.match(request) || fetch(request);
    })());
  }
});

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'CHECK_OFFLINE_CACHE' || !event.ports[0]) return;
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const present = await Promise.all(ASSETS.map((url) => cache.match(url)));
    event.ports[0].postMessage({ ready: present.every(Boolean), version: CACHE_NAME });
  })());
});

self.addEventListener('notificationclick', (event) => {
  const notification = event.notification;
  const itemId = notification.data?.itemId;
  notification.close();
  if (!itemId) return;
  event.waitUntil((async () => {
    const target = new URL('./index.html', self.location.href);
    target.searchParams.set('focus', itemId);
    target.searchParams.set('action', event.action === 'start' ? 'start' : 'open');
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of clients) {
      if (new URL(client.url).origin === target.origin && 'focus' in client) {
        client.postMessage({ type: 'OPEN_COMMITMENT', id: itemId, action: event.action === 'start' ? 'start' : 'open' });
        return client.focus();
      }
    }
    return self.clients.openWindow(target.href);
  })());
});

self.addEventListener('push', (event) => {
  let id;
  try { id = event.data?.json()?.id; } catch { return; }
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) return;
  event.waitUntil(self.registration.showNotification('PersonioOMG check-in', {
    body: 'A commitment is ready for your attention. Open PersonioOMG to review it.',
    icon: './icon-192.png', tag: 'personiomg-' + id, data: { itemId: id },
    actions: [{ action: 'open', title: 'Open commitment' }]
  }));
});
