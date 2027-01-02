// Bei jedem Update erhöhen, gleiche Nummer wie ?v= in index.html
const VERSION = '13';
const CACHE = 'anlagen-doku-v' + VERSION;
const SHELL = [
  './',
  './index.html',
  './config.js?v=' + VERSION,
  './app.js?v=' + VERSION,
  './wartungen.js?v=' + VERSION,
  './wartungen-logo.js?v=' + VERSION,
  './jspdf.umd.min.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];
const WARTEN = 4000; // ms, danach bei schlechtem Netz den gespeicherten Stand nehmen

// 'reload': beim Installieren nie veraltete Dateien aus dem Browser-Cache übernehmen
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// App-Dateien: zuerst aus dem Netz (immer neueste Version), offline aus dem Cache.
// Google Fonts: zuerst aus dem Cache, im Hintergrund aktualisieren.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === location.origin;
  const font = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (!same && !font) return;

  const nav = req.mode === 'navigate';
  const key = nav ? './index.html' : req;
  const cacheP = caches.open(CACHE);
  const hitP = cacheP.then(c => c.match(key, { ignoreSearch: nav }));
  const netP = (same ? fetch(req, { cache: 'no-cache' }) : fetch(req)).then(async res => {
    if (res.status >= 500) throw new Error('Server ' + res.status);
    if (res.ok || res.type === 'opaque') {
      const kopie = res.clone();
      await cacheP.then(c => c.put(key, kopie)).catch(() => {});
    }
    return res;
  });
  e.waitUntil(netP.catch(() => {}));

  e.respondWith((async () => {
    const hit = await hitP;
    if (!hit) return netP;
    if (font) return hit;
    const zuLangsam = new Promise(r => setTimeout(r, WARTEN, hit));
    return Promise.race([netP.catch(() => hit), zuLangsam]);
  })());
});
