// 인터넷이 없을 때도 앱이 열리게 한다. 연결돼 있으면 항상 최신 화면을 쓴다.
// 회원의 글과 사진은 여기에 저장하지 않는다.
const CACHE = 'geulgam-dev';
const SHELL = ['./', 'style.css', 'app.js', 'api.js', 'article.js', 'config.js', 'manifest.webmanifest', 'icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((name) => name.startsWith('geulgam-') && name !== CACHE).map((name) => caches.delete(name))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  const path = url.pathname.slice(new URL(self.registration.scope).pathname.length);
  const isShell = url.origin === location.origin && event.request.method === 'GET' && SHELL.includes(path || './');
  if (!isShell) return;
  event.respondWith(fetch(event.request).then((res) => {
    if (res.ok) { const saved = res.clone(); event.waitUntil(caches.open(CACHE).then((cache) => cache.put(event.request, saved))); }
    return res;
  }).catch(() => caches.match(event.request, { ignoreSearch: true })));
});
