// Offline: keep the app's own files, so the page opens without a network. The last scorecard is saved
// by the page itself (see useMatch.js). API calls are never cached here, so a stale score can't look live.
const CACHE = 'krik-v1';
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.add('/'))); self.skipWaiting(); });
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api')) return;
  const key = e.request.mode === 'navigate' ? '/' : e.request;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const saved = await cache.match(key);
    if (saved && url.pathname.startsWith('/assets/')) return saved; // names contain a hash, so never stale
    try {
      const fresh = await fetch(e.request);
      if (fresh.ok) cache.put(key, fresh.clone());
      return fresh;
    } catch (error) {
      if (saved) return saved;
      throw error;
    }
  })());
});
self.addEventListener('push', (e) => {
  const { title, body } = e.data.json();
  e.waitUntil(self.registration.showNotification(title, { body, icon: '/icon-192.png', tag: 'wicket', renotify: true }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window' }).then((open) => (open[0] ? open[0].focus() : self.clients.openWindow('/'))));
});
