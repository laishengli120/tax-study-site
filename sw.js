const version = 'tax-study-shell-02';
const assets = ['./','./reader.css','./reader.js','./library.js','./icons.js','./ink.js',
  './manifest.webmanifest','./icon-180.png','./icon-192.png','./icon-512.png','./pdf-lib.min.js'];
self.addEventListener('install', event=>{
  event.waitUntil(caches.open(version).then(cache=>cache.addAll(assets.map(path=>new Request(path,{cache:'reload'})))));
});
self.addEventListener('activate', event=>{
  event.waitUntil((async()=>{
    for (const key of await caches.keys()) {
      if (key.startsWith('tax-study-shell-') && key!==version) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event=>{
  const request = event.request;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  const path = request.url.slice(self.registration.scope.length).split(/[?#]/)[0];
  const asset = './'+(path==='index.html'?'':path);
  if (assets.includes(asset)) event.respondWith(caches.open(version).then(cache=>cache.match(asset)).then(res=>res || fetch(request)));
});
