/* SubTracker service worker: сеть в приоритете, при её отсутствии — кэш.
   Данные API (/api/) никогда не кэшируются. */
const CACHE = 'subtracker-v8';

self.addEventListener('install', (e) => { self.skipWaiting(); });

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys()
            .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', (e) => {
    const req = e.request;
    const url = new URL(req.url);
    if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
    e.respondWith(
        fetch(req).then((resp) => {
            if (resp && resp.ok && !resp.redirected) {
                const copy = resp.clone();
                caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return resp;
        }).catch(() => caches.match(req))
    );
});

self.addEventListener('notificationclick', (e) => {
    e.notification.close();
    const target = (e.notification.data && e.notification.data.url) || '/subscriptions';
    e.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
            for (const w of wins) { if ('focus' in w) { w.navigate(target); return w.focus(); } }
            return self.clients.openWindow(target);
        })
    );
});
