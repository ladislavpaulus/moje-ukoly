// Service worker: offline chod aplikace a příjem push upozornění.
importScripts('config.js');

const CACHE = 'domaci-ukoly-v10';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'store.js', 'logic.js', 'icons.js', 'config.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).catch(() => {}));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Nejdřív síť (aby se úpravy projevily hned), bez sítě z mezipaměti.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((res) => {
    const copy = res.clone();
    caches.open(CACHE).then(c => c.put(e.request, copy)).catch(() => {});
    return res;
  }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html'))));
});

const C = self.APP_CONFIG;
if (C && C.firebase && C.firebase.apiKey) {
  importScripts(
    'https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js',
    'https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js'
  );
  firebase.initializeApp(C.firebase);
  firebase.messaging(); // upozornění s titulkem a textem zobrazí knihovna sama
}

self.addEventListener('notificationclick', (e) => {
  if (e.notification.data && e.notification.data.FCM_MSG) return; // obslouží Firebase
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((ws) => {
    for (const w of ws) if ('focus' in w) return w.focus();
    return self.clients.openWindow('./');
  }));
});
