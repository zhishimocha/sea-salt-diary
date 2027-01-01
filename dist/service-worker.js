const CACHE_NAME = 'sea-salt-static-v32';
const APP_SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './expense.html',
  './expense.css',
  './expense.js',
  './xlsx.full.min.js',
  './manifest.webmanifest',
  './icons/sea-salt-cat-192.png',
  './icons/sea-salt-cat-512.png',
  './icons/sea-salt-cat-maskable-192.png',
  './icons/sea-salt-cat-maskable-512.png',
  './icons/favicon-48.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith('sea-salt-static-') && key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const requestUrl = new URL(event.request.url);
  if (requestUrl.origin !== self.location.origin) return;

  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.match(event.request).then(cached => cached || caches.match(requestUrl.pathname.endsWith('/expense.html') ? './expense.html' : './index.html'))));
    return;
  }

  if (/\.(?:css|js)$/.test(requestUrl.pathname)) {
    event.respondWith(fetch(event.request,{cache:'no-cache'}).then(response=>{
      if(response.ok){const copy=response.clone();caches.open(CACHE_NAME).then(cache=>cache.put(event.request,copy)).catch(()=>{});}
      return response;
    }).catch(()=>caches.match(event.request)));
    return;
  }
  event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request)));
});


